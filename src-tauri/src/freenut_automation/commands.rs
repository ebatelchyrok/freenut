//! Tauri commands for the Automation page.

use super::runner::{self, RunRequest, RunState};
use super::scenario::{self, Scenario};
use serde::Serialize;

#[tauri::command]
pub async fn automation_list_scenarios() -> Result<Vec<Scenario>, String> {
  Ok(scenario::list_scenarios())
}

#[tauri::command]
pub async fn automation_get_scenario(id: String) -> Result<Scenario, String> {
  scenario::get_scenario(&id)
}

#[tauri::command]
pub async fn automation_save_scenario(scenario: Scenario) -> Result<Scenario, String> {
  scenario::save_scenario(scenario)
}

#[tauri::command]
pub async fn automation_delete_scenario(id: String) -> Result<(), String> {
  scenario::delete_scenario(&id)
}

#[tauri::command]
pub async fn automation_duplicate_scenario(
  id: String,
  name: Option<String>,
) -> Result<Scenario, String> {
  scenario::duplicate_scenario(&id, name)
}

#[tauri::command]
pub async fn automation_import_scenarios(json: String) -> Result<Vec<Scenario>, String> {
  scenario::import_scenarios(&json)
}

#[tauri::command]
pub async fn automation_export_scenario(id: String) -> Result<String, String> {
  let scenario = scenario::get_scenario(&id)?;
  serde_json::to_string_pretty(&scenario).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn automation_start_run(request: RunRequest) -> Result<RunState, String> {
  runner::start_run(request).await
}

#[tauri::command]
pub async fn automation_cancel_run(run_id: String) -> Result<(), String> {
  runner::cancel_run(&run_id)
}

#[tauri::command]
pub async fn automation_list_runs() -> Result<Vec<RunState>, String> {
  Ok(runner::list_runs())
}

#[tauri::command]
pub async fn automation_get_run(run_id: String) -> Result<RunState, String> {
  runner::get_run(&run_id).ok_or_else(|| "Run not found".to_string())
}

#[tauri::command]
pub async fn automation_get_diagnostic(
  run_id: String,
  profile_id: String,
) -> Option<super::diagnostics::Diagnostic> {
  super::diagnostics::get(&run_id, &profile_id)
}

#[tauri::command]
pub async fn automation_clear_runs() -> Result<(), String> {
  runner::clear_runs();
  Ok(())
}

#[derive(Serialize)]
pub struct AutomationPaths {
  pub scenarios_dir: String,
  pub screenshots_dir: String,
}

#[tauri::command]
pub async fn automation_get_paths() -> Result<AutomationPaths, String> {
  let screenshots = scenario::screenshots_dir();
  let _ = std::fs::create_dir_all(&screenshots);
  Ok(AutomationPaths {
    scenarios_dir: scenario::automation_dir()
      .join("scenarios")
      .to_string_lossy()
      .to_string(),
    screenshots_dir: screenshots.to_string_lossy().to_string(),
  })
}

/// Reveal the screenshots folder in the OS file manager.
#[tauri::command]
pub async fn automation_open_screenshots() -> Result<(), String> {
  let dir = scenario::screenshots_dir();
  std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create folder: {e}"))?;
  #[cfg(target_os = "macos")]
  let tool = "open";
  #[cfg(target_os = "windows")]
  let tool = "explorer";
  #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
  let tool = "xdg-open";
  std::process::Command::new(tool)
    .arg(&dir)
    .spawn()
    .map_err(|e| format!("Failed to open folder: {e}"))?;
  Ok(())
}

/// A run screenshot as a `data:` URL for the Runs panel. Only files inside the
/// screenshots folder can be read.
#[tauri::command]
pub async fn automation_read_screenshot(path: String) -> Result<String, String> {
  use base64::Engine;
  let root = scenario::screenshots_dir()
    .canonicalize()
    .map_err(|e| format!("Screenshots folder unavailable: {e}"))?;
  let file = std::path::PathBuf::from(&path)
    .canonicalize()
    .map_err(|e| format!("Screenshot not found: {e}"))?;
  if !file.starts_with(&root) {
    return Err("Screenshot is outside the screenshots folder".to_string());
  }
  let bytes = std::fs::read(&file).map_err(|e| format!("Failed to read screenshot: {e}"))?;
  Ok(format!(
    "data:image/png;base64,{}",
    base64::engine::general_purpose::STANDARD.encode(bytes)
  ))
}

#[tauri::command]
pub async fn automation_list_schedules() -> Result<Vec<super::scheduler::Schedule>, String> {
  super::scheduler::list()
}

#[tauri::command]
pub async fn automation_save_schedule(
  schedule: super::scheduler::Schedule,
) -> Result<super::scheduler::Schedule, String> {
  super::scheduler::save(schedule)
}

#[tauri::command]
pub async fn automation_delete_schedule(id: String) -> Result<(), String> {
  super::scheduler::delete(&id)
}

#[tauri::command]
pub async fn automation_run_schedule_now(id: String) -> Result<super::scheduler::Schedule, String> {
  super::scheduler::fire(&id).await
}

#[tauri::command]
pub async fn automation_get_notify_settings() -> Result<super::notify::NotifySettings, String> {
  Ok(super::notify::load())
}

#[tauri::command]
pub async fn automation_save_notify_settings(
  settings: super::notify::NotifySettings,
) -> Result<(), String> {
  super::notify::save(&settings)
}

#[tauri::command]
pub async fn automation_test_notify(settings: super::notify::NotifySettings) -> Result<(), String> {
  super::notify::send_test(&settings).await
}

// --- Recorder ---

#[tauri::command]
pub async fn automation_recorder_start(
  app_handle: tauri::AppHandle,
  profile_id: String,
) -> Result<super::recorder::RecorderStatus, String> {
  super::recorder::start(app_handle, profile_id).await
}

#[tauri::command]
pub async fn automation_recorder_stop(
  app_handle: tauri::AppHandle,
) -> Result<super::recorder::RecorderStatus, String> {
  super::recorder::stop(app_handle).await
}

#[tauri::command]
pub async fn automation_recorder_status() -> Result<super::recorder::RecorderStatus, String> {
  Ok(super::recorder::status())
}

// --- Bulk profile actions ---

#[derive(Debug, Serialize)]
pub struct BulkOutcome {
  pub done: usize,
  pub failed: Vec<String>,
}

/// Open one URL in every selected profile: a new tab when the browser is
/// running, otherwise the browser starts with it.
#[tauri::command]
pub async fn freenut_open_url_in_profiles(
  app_handle: tauri::AppHandle,
  profile_ids: Vec<String>,
  url: String,
) -> Result<BulkOutcome, String> {
  let url = url.trim().to_string();
  if url.is_empty() {
    return Err("Enter a URL".to_string());
  }
  let url = if url.contains("://") || url.starts_with("about:") {
    url
  } else {
    format!("https://{url}")
  };
  let tasks = profile_ids.iter().map(|id| {
    let app = app_handle.clone();
    let url = url.clone();
    let id = id.clone();
    async move {
      let result = crate::browser_runner::BrowserRunner::instance()
        .open_url_with_profile(
          app,
          id.clone(),
          url,
          crate::launch_gate::FingerprintGate::Advisory,
        )
        .await;
      (id, result)
    }
  });
  let results = futures_util::future::join_all(tasks).await;
  let names: std::collections::HashMap<String, String> =
    crate::profile::manager::ProfileManager::instance()
      .list_profiles()
      .map(|all| {
        all
          .into_iter()
          .map(|p| (p.id.to_string(), p.name))
          .collect()
      })
      .unwrap_or_default();
  let mut outcome = BulkOutcome {
    done: 0,
    failed: Vec::new(),
  };
  for (id, result) in results {
    match result {
      Ok(()) => outcome.done += 1,
      Err(e) => outcome
        .failed
        .push(format!("{}: {e}", names.get(&id).cloned().unwrap_or(id))),
    }
  }
  Ok(outcome)
}

/// Tile, stack or line up the windows of the selected running profiles.
#[tauri::command]
pub async fn freenut_arrange_windows(
  app_handle: tauri::AppHandle,
  profile_ids: Vec<String>,
  layout: crate::synchronizer::WindowLayout,
) -> Result<crate::window_arrange::ArrangeResult, String> {
  let all = crate::profile::manager::ProfileManager::instance()
    .list_profiles()
    .map_err(|e| format!("Failed to list profiles: {e}"))?;
  let profiles: Vec<_> = profile_ids
    .iter()
    .filter_map(|id| all.iter().find(|p| p.id.to_string() == *id).cloned())
    .filter(|p| crate::browser_runner::browser_is_running_for(&p.id.to_string()))
    .collect();
  crate::window_arrange::arrange(
    &app_handle,
    &profiles,
    layout,
    &std::collections::HashMap::new(),
  )
  .await
}

// --- AI ---

#[tauri::command]
pub async fn automation_ai_get_settings() -> Result<super::ai::AiSettingsView, String> {
  Ok(super::ai::view())
}

#[tauri::command]
pub async fn automation_ai_save_settings(
  base_url: String,
  model: String,
  api_key: Option<String>,
) -> Result<super::ai::AiSettingsView, String> {
  super::ai::save(&base_url, &model, api_key.as_deref())
}

/// AI servers running on this computer (Ollama, LM Studio...).
#[tauri::command]
pub async fn automation_ai_detect() -> Result<Vec<super::ai::LocalAi>, String> {
  Ok(super::ai::detect_local().await)
}

/// A tiny request, so the person sees right away whether the provider works.
#[tauri::command]
pub async fn automation_ai_test() -> Result<String, String> {
  let reply = super::ai::chat(
    "You are a connection test. Answer with the single word OK.",
    "Say OK.",
    false,
    300,
  )
  .await?;
  Ok(reply.trim().chars().take(80).collect())
}

/// The full prompt for pasting into ChatGPT, Claude, DeepSeek...
#[tauri::command]
pub async fn automation_ai_prompt(task: String, current: Option<String>) -> Result<String, String> {
  Ok(super::ai::scenario_prompt(&task, current.as_deref()))
}

/// Check and read a scenario from a chat answer pasted back.
#[tauri::command]
pub async fn automation_ai_parse(text: String) -> Result<Scenario, String> {
  super::ai::parse_scenario_reply(&text)
}

#[tauri::command]
pub async fn automation_ai_generate(
  task: String,
  current: Option<String>,
) -> Result<Scenario, String> {
  super::ai::generate_scenario(&task, current.as_deref()).await
}

// --- Element picker ---

#[tauri::command]
pub async fn automation_pick_element(
  app: tauri::AppHandle,
  profile_id: String,
  banner: Option<String>,
) -> Result<Option<super::picker::PickedElement>, String> {
  super::picker::pick(app, profile_id, banner.unwrap_or_default()).await
}

/// Downloads a Google Sheets tab shared by link as CSV for the run dialog.
/// The webview cannot fetch it itself because of CORS.
#[tauri::command]
pub async fn automation_fetch_sheet_csv(url: String) -> Result<String, String> {
  const LIMIT: usize = 10 * 1024 * 1024;
  let parsed = reqwest::Url::parse(&url).map_err(|e| e.to_string())?;
  if parsed.scheme() != "https"
    || parsed.host_str() != Some("docs.google.com")
    || !parsed.path().starts_with("/spreadsheets/d/")
  {
    return Err("not a Google Sheets link".into());
  }
  let client = crate::app_proxy::client_builder()
    .timeout(std::time::Duration::from_secs(30))
    .build()
    .map_err(|e| e.to_string())?;
  let response = client.get(parsed).send().await.map_err(|e| e.to_string())?;
  let status = response.status();
  if !status.is_success() {
    return Err(format!("HTTP {status}"));
  }
  let html = response
    .headers()
    .get(reqwest::header::CONTENT_TYPE)
    .and_then(|v| v.to_str().ok())
    .is_some_and(|v| v.to_ascii_lowercase().contains("text/html"));
  if html {
    // Google answers with a sign-in page when the sheet is not shared.
    return Err("the sheet is not shared with anyone who has the link".into());
  }
  let bytes = response.bytes().await.map_err(|e| e.to_string())?;
  if bytes.len() > LIMIT {
    return Err("the sheet is larger than 10 MB".into());
  }
  Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[tauri::command]
pub async fn automation_resume_run(
  run_id: String,
  profile_id: String,
  step: bool,
) -> Result<(), String> {
  super::executor::resume_run(&run_id, &profile_id, step)
}

#[tauri::command]
pub async fn automation_get_globals() -> Result<Vec<super::globals::GlobalVar>, String> {
  Ok(super::globals::load())
}

#[tauri::command]
pub async fn automation_save_globals(
  globals: Vec<super::globals::GlobalVar>,
) -> Result<Vec<super::globals::GlobalVar>, String> {
  super::globals::save(globals)
}
