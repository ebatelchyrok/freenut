//! Runs a scenario on many profiles in parallel and keeps live run state.

use super::bidi::BidiClient;
use super::executor::{Executor, Flow, Reporter};
use super::scenario::{automation_dir, get_scenario, now_secs, Scenario, Step};
use crate::profile::BrowserProfile;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

const MAX_KEPT_RUNS: usize = 50;
const MAX_LOG_LINES: usize = 1000;
const MAX_CONCURRENCY: usize = 50;
pub const RUN_UPDATED_EVENT: &str = "automation-run-updated";

fn default_true() -> bool {
  true
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RunRequest {
  /// Saved scenario to run...
  #[serde(default)]
  pub scenario_id: Option<String>,
  /// ...or an inline scenario (not saved).
  #[serde(default)]
  pub scenario: Option<Scenario>,
  /// Profiles (ids or names) to run on.
  #[serde(default)]
  pub profile_ids: Vec<String>,
  /// How many profiles run at the same time (default 1).
  #[serde(default)]
  pub concurrency: Option<usize>,
  #[serde(default)]
  pub headless: bool,
  /// Close browsers this run started when the profile is done.
  #[serde(default = "default_true")]
  pub close_browser: bool,
  /// Explicitly collect sensitive diagnostics in memory for this run only.
  #[serde(default)]
  pub collect_diagnostics: bool,
  /// Extra variables for every profile (override scenario defaults).
  #[serde(default)]
  pub variables: HashMap<String, String>,
  /// Per-profile variables: row N goes to the N-th profile (e.g. imported
  /// from CSV: logins, passwords, search phrases...).
  #[serde(default)]
  pub data_rows: Vec<HashMap<String, String>>,
  /// Pause between starting profiles.
  #[serde(default)]
  pub stagger_ms: Option<u64>,
  /// Top-level step to start from (0-based). Earlier steps are skipped, so a
  /// scenario can be debugged or resumed from the middle.
  #[serde(default)]
  pub start_step: Option<usize>,
  /// Pause before every block.
  #[serde(default)]
  pub step_mode: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogEntry {
  /// Unix time in milliseconds.
  pub time: u64,
  pub level: String,
  pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProfileRun {
  pub profile_id: String,
  pub profile_name: String,
  /// queued, launching, running, success, failed, cancelled, stopped
  pub status: String,
  #[serde(default)]
  pub current_step: Option<String>,
  #[serde(default)]
  pub steps_done: u32,
  #[serde(default)]
  pub error: Option<String>,
  #[serde(default)]
  pub logs: Vec<LogEntry>,
  #[serde(default)]
  pub screenshots: Vec<String>,
  #[serde(default)]
  pub variables: HashMap<String, String>,
  #[serde(default)]
  pub started_at: Option<u64>,
  #[serde(default)]
  pub finished_at: Option<u64>,
  /// Ids of blocks in the order they started (bounded), for failure reports.
  #[serde(default)]
  pub visited_steps: Vec<String>,
  /// Id of the block that raised the final error, when known.
  #[serde(default)]
  pub failed_step: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunState {
  pub id: String,
  pub scenario_id: String,
  pub scenario_name: String,
  /// running, completed, failed, cancelled
  pub status: String,
  pub headless: bool,
  pub concurrency: usize,
  pub started_at: u64,
  #[serde(default)]
  pub finished_at: Option<u64>,
  pub total_steps: usize,
  pub profiles: Vec<ProfileRun>,
}

static RUNS: LazyLock<Mutex<Vec<RunState>>> = LazyLock::new(|| Mutex::new(load_saved_runs()));
static CANCELS: LazyLock<Mutex<HashMap<String, CancellationToken>>> =
  LazyLock::new(|| Mutex::new(HashMap::new()));

fn runs_dir() -> std::path::PathBuf {
  automation_dir().join("runs")
}

fn load_saved_runs() -> Vec<RunState> {
  let mut runs: Vec<RunState> = std::fs::read_dir(runs_dir())
    .map(|entries| {
      entries
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| std::fs::read_to_string(e.path()).ok())
        .filter_map(|text| serde_json::from_str::<RunState>(&text).ok())
        .map(|mut run| {
          // A run that was in progress when the app quit can't be resumed.
          if run.finished_at.is_none() {
            run.status = "cancelled".to_string();
            run.finished_at = Some(run.started_at);
            for p in &mut run.profiles {
              if p.finished_at.is_none() {
                p.status = "cancelled".to_string();
              }
            }
          }
          run
        })
        .collect()
    })
    .unwrap_or_default();
  runs.sort_by_key(|r| std::cmp::Reverse(r.started_at));
  runs.truncate(MAX_KEPT_RUNS);
  runs
}

fn now_ms() -> u64 {
  std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|d| d.as_millis() as u64)
    .unwrap_or(0)
}

fn count_steps(steps: &[Step]) -> usize {
  steps
    .iter()
    .filter(|s| s.enabled)
    .map(|s| {
      1 + s
        .action
        .children()
        .into_iter()
        .map(|c| count_steps(c))
        .sum::<usize>()
    })
    .sum()
}

fn with_run<R>(run_id: &str, f: impl FnOnce(&mut RunState) -> R) -> Option<R> {
  let mut runs = RUNS.lock().ok()?;
  let run = runs.iter_mut().find(|r| r.id == run_id)?;
  Some(f(run))
}

fn emit_run(run_id: &str) {
  if let Some(run) = get_run(run_id) {
    let _ = crate::events::emit(RUN_UPDATED_EVENT, &run);
  }
}

fn update_profile(run_id: &str, index: usize, f: impl FnOnce(&mut ProfileRun)) {
  with_run(run_id, |run| {
    if let Some(p) = run.profiles.get_mut(index) {
      f(p);
    }
  });
  emit_run(run_id);
}

fn push_log(run_id: &str, index: usize, level: &str, message: String) {
  log::info!("automation run={run_id} profile#{index} [{level}] {message}");
  update_profile(run_id, index, |p| {
    p.logs.push(LogEntry {
      time: now_ms(),
      level: level.to_string(),
      message,
    });
    if p.logs.len() > MAX_LOG_LINES {
      let excess = p.logs.len() - MAX_LOG_LINES;
      p.logs.drain(0..excess);
    }
  });
}

fn save_run(run_id: &str) {
  let Some(run) = get_run(run_id) else { return };
  let dir = runs_dir();
  if std::fs::create_dir_all(&dir).is_ok() {
    if let Ok(json) = serde_json::to_string_pretty(&run) {
      let _ = std::fs::write(dir.join(format!("{}.json", run.id)), json);
    }
  }
}

pub fn list_runs() -> Vec<RunState> {
  RUNS.lock().map(|r| r.clone()).unwrap_or_default()
}

pub fn get_run(run_id: &str) -> Option<RunState> {
  RUNS.lock().ok()?.iter().find(|r| r.id == run_id).cloned()
}

pub fn cancel_run(run_id: &str) -> Result<(), String> {
  let token = CANCELS
    .lock()
    .map_err(|e| e.to_string())?
    .get(run_id)
    .cloned();
  match token {
    Some(token) => {
      token.cancel();
      Ok(())
    }
    None => Err("Run is not active".to_string()),
  }
}

/// Forget finished runs (running ones stay).
pub fn clear_runs() {
  super::diagnostics::clear();
  if let Ok(mut runs) = RUNS.lock() {
    runs.retain(|r| {
      let active = r.finished_at.is_none();
      if !active {
        let _ = std::fs::remove_file(runs_dir().join(format!("{}.json", r.id)));
      }
      active
    });
  }
}

struct ProfileReporter {
  run_id: String,
  index: usize,
}

impl Reporter for ProfileReporter {
  fn log(&self, level: &str, message: String) {
    push_log(&self.run_id, self.index, level, message);
  }

  fn step(&self, step: &Step, depth: usize) {
    let name = step
      .label
      .clone()
      .filter(|l| !l.trim().is_empty())
      .unwrap_or_else(|| step.action.kind().to_string());
    let summary = describe_step(step);
    update_profile(&self.run_id, self.index, |p| {
      p.current_step = Some(step.id.clone());
      if p.visited_steps.len() < 5000 {
        p.visited_steps.push(step.id.clone());
      }
    });
    let indent = "  ".repeat(depth);
    push_log(
      &self.run_id,
      self.index,
      "step",
      if summary.is_empty() {
        format!("{indent}▶ {name}")
      } else {
        format!("{indent}▶ {name}: {summary}")
      },
    );
  }

  fn step_done(&self) {
    update_profile(&self.run_id, self.index, |p| p.steps_done += 1);
  }

  fn screenshot(&self, path: String) {
    update_profile(&self.run_id, self.index, |p| {
      p.screenshots.push(path.clone())
    });
    push_log(
      &self.run_id,
      self.index,
      "info",
      format!("Screenshot saved: {path}"),
    );
  }
}

fn describe_step(step: &Step) -> String {
  use super::scenario::Action::*;
  let text = match &step.action {
    Navigate { url, .. } => url.clone(),
    Click { selector, .. } | Hover { selector, .. } | WaitForElement { selector, .. } => {
      selector.clone()
    }
    Type { selector, .. } => selector.clone(),
    PressKey { key, .. } => key.clone(),
    SelectOption { selector, .. } => selector.clone(),
    Wait { ms, max_ms } => match max_ms {
      Some(max) => format!("{ms}–{max} ms"),
      None => format!("{ms} ms"),
    },
    WaitForUrl { contains, .. } => contains.clone(),
    Extract {
      selector, save_as, ..
    } => format!("{selector} → {save_as}"),
    SetVariable { name, .. } => name.clone(),
    FileRead { path, save_as } | FilePopLine { path, save_as } => format!("{path} → {save_as}"),
    FileWrite { path, append, .. } => format!("{}{path}", if *append { "+ " } else { "" }),
    HttpRequest { url, .. } => url.clone(),
    NewTab { url } => url.clone().unwrap_or_default(),
    SwitchTab { index } => format!("#{index}"),
    BrowseSite { url, .. } => url.clone().unwrap_or_default(),
    SearchWeb { engine, query, .. } => format!(
      "{}: {}",
      engine.as_deref().unwrap_or("google"),
      query.lines().next().unwrap_or("")
    ),
    CountCookies { domain, save_as } => match domain.as_deref().filter(|d| !d.is_empty()) {
      Some(domain) => format!("{domain} → {save_as}"),
      None => format!("→ {save_as}"),
    },
    SetCookies { site, .. } => site.clone().unwrap_or_default(),
    GetCookies {
      domain, save_as, ..
    } => match domain.as_deref().filter(|d| !d.is_empty()) {
      Some(domain) => format!("{domain} → {save_as}"),
      None => format!("→ {save_as}"),
    },
    DeleteCookies { domain, name } => [domain.as_deref(), name.as_deref()]
      .into_iter()
      .flatten()
      .filter(|v| !v.is_empty())
      .collect::<Vec<_>>()
      .join(" · "),
    WaitForResponse { url_contains, .. } => url_contains.clone(),
    WaitForDownload { click_selector, .. } => click_selector.clone().unwrap_or_default(),
    DragAndDrop {
      selector, target, ..
    } => format!("{selector} → {target}"),
    ClipboardPaste { selector, .. } => selector.clone().unwrap_or_default(),
    _ => String::new(),
  };
  let text: String = text.chars().take(120).collect();
  text
}

fn find_profile(profiles: &[BrowserProfile], key: &str) -> Option<BrowserProfile> {
  profiles
    .iter()
    .find(|p| p.id.to_string() == key)
    .or_else(|| profiles.iter().find(|p| p.name == key))
    .cloned()
}

pub(crate) fn free_port() -> Result<u16, String> {
  let listener = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
  let port = listener.local_addr().map_err(|e| e.to_string())?.port();
  drop(listener);
  Ok(port)
}

fn current_profile(id: &str) -> Option<BrowserProfile> {
  crate::profile::ProfileManager::instance()
    .list_profiles()
    .ok()?
    .into_iter()
    .find(|p| p.id.to_string() == id)
}

/// Start a run in the background and return its initial state.
pub async fn start_run(request: RunRequest) -> Result<RunState, String> {
  let app = super::app().ok_or("App is not ready")?;
  let scenario = match (&request.scenario, &request.scenario_id) {
    (Some(scenario), _) => scenario.clone(),
    (None, Some(id)) => get_scenario(id)?,
    (None, None) => return Err("Specify scenario_id or scenario".to_string()),
  };
  if scenario.steps.is_empty() {
    return Err("The scenario has no steps".to_string());
  }
  if request.profile_ids.is_empty() {
    return Err("Choose at least one profile".to_string());
  }
  let all_profiles = crate::profile::ProfileManager::instance()
    .list_profiles()
    .map_err(|e| e.to_string())?;
  let mut profiles = Vec::new();
  for key in &request.profile_ids {
    let profile =
      find_profile(&all_profiles, key).ok_or_else(|| format!("Profile not found: {key}"))?;
    if !super::supports_scenarios(&profile.browser) {
      return Err(format!(
        "Profile \"{}\" uses {}; scenarios run on Camoufox and Walnut profiles",
        profile.name, profile.browser
      ));
    }
    if profile.is_cross_os() {
      return Err(format!(
        "Profile \"{}\" is for another OS and can't be launched here",
        profile.name
      ));
    }
    if profiles.iter().any(|p: &BrowserProfile| p.id == profile.id) {
      if !request.data_rows.is_empty() {
        return Err("Duplicate profiles are not allowed when data rows are supplied; remove duplicates to keep row assignments unambiguous".to_string());
      }
    } else {
      profiles.push(profile);
    }
  }

  super::data_rows::validate_row_count(request.data_rows.len(), profiles.len())?;
  let run_id = uuid::Uuid::new_v4().to_string();
  let concurrency = request.concurrency.unwrap_or(1).clamp(1, MAX_CONCURRENCY);
  let run = RunState {
    id: run_id.clone(),
    scenario_id: scenario.id.clone(),
    scenario_name: scenario.name.clone(),
    status: "running".to_string(),
    headless: request.headless,
    concurrency,
    started_at: now_secs(),
    finished_at: None,
    total_steps: count_steps(&scenario.steps),
    profiles: profiles
      .iter()
      .map(|p| ProfileRun {
        profile_id: p.id.to_string(),
        profile_name: p.name.clone(),
        status: "queued".to_string(),
        current_step: None,
        steps_done: 0,
        error: None,
        logs: Vec::new(),
        screenshots: Vec::new(),
        variables: HashMap::new(),
        started_at: None,
        finished_at: None,
        visited_steps: Vec::new(),
        failed_step: None,
      })
      .collect(),
  };
  {
    let mut runs = RUNS.lock().map_err(|e| e.to_string())?;
    runs.insert(0, run.clone());
    // Drop the oldest finished runs from memory.
    while runs.len() > MAX_KEPT_RUNS {
      match runs.iter().rposition(|r| r.finished_at.is_some()) {
        Some(i) => {
          runs.remove(i);
        }
        None => break,
      }
    }
  }
  let cancel = CancellationToken::new();
  CANCELS
    .lock()
    .map_err(|e| e.to_string())?
    .insert(run_id.clone(), cancel.clone());
  emit_run(&run_id);

  let scenario = Arc::new(scenario);
  let request = Arc::new(request);
  tokio::spawn(async move {
    let semaphore = Arc::new(tokio::sync::Semaphore::new(concurrency));
    let mut tasks = Vec::new();
    for (index, profile) in profiles.into_iter().enumerate() {
      let semaphore = semaphore.clone();
      let scenario = scenario.clone();
      let request = request.clone();
      let cancel = cancel.clone();
      let run_id = run_id.clone();
      let app = app.clone();
      tasks.push((
        index,
        tokio::spawn(async move {
          let permit = tokio::select! {
            _ = cancel.cancelled() => None,
            permit = semaphore.acquire_owned() => permit.ok(),
          };
          if permit.is_none() {
            update_profile(&run_id, index, |p| {
              p.status = "cancelled".to_string();
              p.finished_at = Some(now_secs());
            });
            return;
          }
          if index > 0 {
            if let Some(stagger) = request.stagger_ms.filter(|s| *s > 0) {
              tokio::select! {
                _ = cancel.cancelled() => {}
                _ = tokio::time::sleep(Duration::from_millis(stagger)) => {}
              }
            }
          }
          let mut vars = scenario.variables.clone();
          vars.extend(request.variables.clone());
          let mut private_names: std::collections::HashSet<String> =
            request.variables.keys().cloned().collect();
          if let Some(row) = request.data_rows.get(index) {
            private_names.extend(row.keys().cloned());
            vars.extend(row.clone());
          }
          let private_names = super::privacy::private_input_names(&vars, private_names);
          run_on_profile(
            app,
            &run_id,
            index,
            &scenario,
            profile,
            vars,
            private_names,
            &request,
            cancel,
          )
          .await;
          drop(permit);
        }),
      ));
    }
    for (index, task) in tasks {
      if task.await.is_err() {
        // Never silently mark a run complete when one of its workers panicked.
        // Avoid recording the panic payload, which may contain private data.
        let was_cancelled = cancel.is_cancelled();
        update_profile(&run_id, index, |p| {
          p.status = if was_cancelled { "cancelled" } else { "failed" }.to_string();
          p.error = if was_cancelled {
            None
          } else {
            Some("Automation worker stopped unexpectedly".to_string())
          };
          p.current_step = None;
          p.finished_at = Some(now_secs());
        });
      }
    }
    let cancelled = cancel.is_cancelled();
    with_run(&run_id, |run| {
      run.finished_at = Some(now_secs());
      let failed = run.profiles.iter().filter(|p| p.status == "failed").count();
      run.status = if cancelled {
        "cancelled".to_string()
      } else if failed == run.profiles.len() {
        "failed".to_string()
      } else if failed > 0 {
        "partial".to_string()
      } else {
        "completed".to_string()
      };
    });
    if let Ok(mut cancels) = CANCELS.lock() {
      cancels.remove(&run_id);
    }
    super::executor::drop_gates(&run_id);
    save_run(&run_id);
    emit_run(&run_id);
    if let Some(finished) = get_run(&run_id) {
      super::notify::run_finished(finished);
    }
  });

  Ok(run)
}

#[allow(clippy::too_many_arguments)]
async fn run_on_profile(
  app: tauri::AppHandle,
  run_id: &str,
  index: usize,
  scenario: &Scenario,
  profile: BrowserProfile,
  vars: HashMap<String, String>,
  private_names: std::collections::HashSet<String>,
  request: &RunRequest,
  cancel: CancellationToken,
) {
  let reporter = Arc::new(ProfileReporter {
    run_id: run_id.to_string(),
    index,
  });
  update_profile(run_id, index, |p| {
    p.status = "launching".to_string();
    p.started_at = Some(now_secs());
  });

  let mut launched_here = false;
  let outcome: Result<(Flow, HashMap<String, String>), String> = async {
    if cancel.is_cancelled() {
      return Err("Cancelled".to_string());
    }
    let port = match crate::browser_tabs::local_port(&profile).await {
      Some(port) => {
        reporter.log(
          "info",
          "Browser is already open, attaching to it".to_string(),
        );
        port
      }
      None => {
        let port = free_port()?;
        reporter.log(
          "info",
          format!(
            "Starting browser{}",
            if request.headless { " (headless)" } else { "" }
          ),
        );
        crate::team_lock::acquire_team_lock_if_needed(&profile).await?;
        let launch = crate::browser_runner::launch_browser_profile_impl(
          app.clone(),
          profile.clone(),
          None,
          crate::browser_runner::LaunchOptions::automation(Some(port), request.headless),
        );
        tokio::select! {
          _ = cancel.cancelled() => return Err("Cancelled".to_string()),
          result = launch => { result?; }
        }
        launched_here = true;
        port
      }
    };
    let client = tokio::select! {
      _ = cancel.cancelled() => return Err("Cancelled".to_string()),
      client = BidiClient::connect(port, Duration::from_secs(45)) => client?,
    };
    update_profile(run_id, index, |p| p.status = "running".to_string());
    let mut executor = Executor::new(
      client,
      profile.id.to_string(),
      profile.name.clone(),
      run_id.to_string(),
      vars,
      cancel.clone(),
      reporter.clone(),
    )
    .await?;
    executor.set_private_inputs(private_names);
    executor.apply_globals();
    executor.set_step_mode(request.step_mode);
    {
      let site_hint = executor.vars.get("account_site").cloned();
      let (secrets, totp) =
        crate::accounts::run_vars(&profile.id.to_string(), site_hint.as_deref());
      executor.set_account(secrets, totp);
    }
    let first = request
      .start_step
      .unwrap_or(0)
      .min(scenario.steps.len().saturating_sub(1));
    if first > 0 {
      reporter.log("info", format!("Starting from step {}", first + 1));
    }
    let (console, console_status) = if request.collect_diagnostics {
      executor.start_diagnostics_console().await
    } else {
      (None, "not enabled".to_string())
    };
    let result = executor.run_steps(&scenario.steps[first..], 0).await;
    if request.collect_diagnostics {
      let snapshot = executor.diagnostic_dom().await;
      let url = executor.diagnostic_url().await;
      let (dom, dom_status) = match snapshot {
        Ok(html) => (Some(html), "Captured at the moment the run ended, limited to 300000 characters. Same-origin iframes and open shadow roots are inlined as <!-- freenut:frame/shadow --> sections; cross-origin frames are captured separately through their own browsing context when the engine allows it.".to_string()),
        Err(_) => (None, "Unavailable (browser closed, cancelled, or page could not be read)".to_string()),
      };
      let lines = console.as_ref().and_then(|(lines, _)| lines.lock().ok().map(|v| v.iter().cloned().collect())).unwrap_or_default();
      if let Some((_, task)) = console { task.abort(); }
      super::diagnostics::save(run_id, &profile.id.to_string(), super::diagnostics::Diagnostic { dom, dom_status, console: lines, console_status, url });
    }
    executor.finish().await;
    let vars = executor.public_vars();
    result.map(|flow| (flow, vars))
  }
  .await;

  let (status, error, variables) = match outcome {
    Ok((
      Flow::Stop {
        fail: true,
        message,
      },
      vars,
    )) => (
      "failed",
      Some(message.unwrap_or_else(|| "Stopped by the scenario".to_string())),
      vars,
    ),
    Ok((
      Flow::Stop {
        fail: false,
        message,
      },
      vars,
    )) => {
      if let Some(message) = message {
        reporter.log("info", message);
      }
      ("stopped", None, vars)
    }
    Ok((_, vars)) => ("success", None, vars),
    Err(e) if e == "Cancelled" || cancel.is_cancelled() => ("cancelled", None, HashMap::new()),
    Err(e) => ("failed", Some(e), HashMap::new()),
  };
  match &error {
    Some(e) => reporter.log("error", e.clone()),
    None => reporter.log("info", format!("Finished: {status}")),
  }

  if launched_here && request.close_browser {
    tokio::time::sleep(Duration::from_millis(300)).await;
    if let Some(latest) = current_profile(&profile.id.to_string()) {
      if let Err(e) = crate::browser_runner::kill_browser_profile(app.clone(), latest).await {
        reporter.log("warn", format!("Could not close the browser: {e}"));
      }
    }
  }

  update_profile(run_id, index, |p| {
    p.status = status.to_string();
    p.error = error;
    // The block that was running when the scenario failed, for the AI report.
    p.failed_step = if status == "failed" {
      p.current_step.clone()
    } else {
      None
    };
    p.current_step = None;
    if !variables.is_empty() {
      p.variables = variables;
    }
    p.finished_at = Some(now_secs());
  });
}

/// Run a scenario on one profile and wait for the result (used by the
/// HTTP API's synchronous `execute`).
pub async fn run_and_wait(request: RunRequest, timeout: Duration) -> Result<RunState, String> {
  let run = start_run(request).await?;
  let deadline = tokio::time::Instant::now() + timeout;
  loop {
    if let Some(state) = get_run(&run.id) {
      if state.finished_at.is_some() {
        return Ok(state);
      }
    }
    if tokio::time::Instant::now() >= deadline {
      let _ = cancel_run(&run.id);
      return Err(format!("Run {} timed out", run.id));
    }
    tokio::time::sleep(Duration::from_millis(250)).await;
  }
}
