//! Run control around single blocks: switch/case, a time limit per block,
//! breakpoints and step-by-step runs, a screenshot when a block fails and
//! global variables.

use super::{sanitize_file_part, short, Executor, Flow};
use crate::freenut_automation::scenario::{screenshots_dir, Action, Step};
use base64::Engine as _;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::sync::Notify;

/// Failure screenshots per profile run; later failures only go to the log.
const MAX_FAILURE_SHOTS: u32 = 3;
/// Upper bound for a block time limit (one day).
const MAX_STEP_TIMEOUT_MS: u64 = 24 * 60 * 60 * 1000;

#[derive(Default)]
struct Gate {
  paused: AtomicBool,
  stepping: AtomicBool,
  notify: Notify,
}

fn gates() -> &'static Mutex<HashMap<String, Arc<Gate>>> {
  static GATES: OnceLock<Mutex<HashMap<String, Arc<Gate>>>> = OnceLock::new();
  GATES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn gate(run_id: &str, profile_id: &str, create: bool) -> Option<Arc<Gate>> {
  let mut map = gates().lock().unwrap_or_else(|e| e.into_inner());
  let key = format!("{run_id}/{profile_id}");
  if create {
    Some(map.entry(key).or_default().clone())
  } else {
    map.get(&key).cloned()
  }
}

/// Let a paused profile run go on: to the next breakpoint, or (`step`) only
/// to the next block.
pub(crate) fn resume_run(run_id: &str, profile_id: &str, step: bool) -> Result<(), String> {
  let gate = gate(run_id, profile_id, false).ok_or_else(|| "This run is not paused".to_string())?;
  gate.stepping.store(step, Ordering::SeqCst);
  gate.paused.store(false, Ordering::SeqCst);
  gate.notify.notify_waiters();
  Ok(())
}

/// Forget the pause state of a finished run.
pub(crate) fn drop_gates(run_id: &str) {
  let prefix = format!("{run_id}/");
  let mut map = gates().lock().unwrap_or_else(|e| e.into_inner());
  map.retain(|key, _| !key.starts_with(&prefix));
}

/// `a|b|c` matches any of the listed values; spaces around them are ignored.
pub(super) fn case_matches(pattern: &str, value: &str) -> bool {
  let value = value.trim();
  pattern
    .split('|')
    .map(str::trim)
    .any(|option| option == value)
}

/// An empty case or `*` runs when no other case matched.
pub(super) fn is_default_case(pattern: &str) -> bool {
  let pattern = pattern.trim();
  pattern.is_empty() || pattern == "*"
}

fn step_name(step: &Step) -> String {
  step
    .label
    .clone()
    .filter(|label| !label.trim().is_empty())
    .unwrap_or_else(|| step.action.kind().to_string())
}

impl Executor {
  /// Pause before every block until the operator presses Continue.
  pub(crate) fn set_step_mode(&self, on: bool) {
    if let Some(gate) = gate(&self.run_id, &self.profile_id, on) {
      gate.stepping.store(on, Ordering::SeqCst);
    }
  }

  /// Fill variables that the run left empty from the global list. Secret
  /// globals stay out of run results and logs.
  pub(crate) fn apply_globals(&mut self) {
    for global in crate::freenut_automation::globals::load() {
      let filled = self
        .vars
        .get(&global.name)
        .is_some_and(|value| !value.trim().is_empty());
      if filled {
        continue;
      }
      if global.secret {
        self.secret_vars.insert(global.name.clone());
      }
      self.vars.insert(global.name, global.value);
    }
  }

  /// Wait here when the block has a breakpoint or the run goes step by step.
  pub(super) async fn pause_point(&self, step: &Step) -> Result<(), String> {
    let Some(gate) = gate(&self.run_id, &self.profile_id, step.breakpoint) else {
      return Ok(());
    };
    if !step.breakpoint && !gate.stepping.load(Ordering::SeqCst) {
      return Ok(());
    }
    gate.paused.store(true, Ordering::SeqCst);
    self.reporter.log(
      "pause",
      format!("Paused before \"{}\"", short(&step_name(step), 60)),
    );
    loop {
      let notified = gate.notify.notified();
      if !gate.paused.load(Ordering::SeqCst) {
        break;
      }
      tokio::select! {
        _ = notified => {}
        _ = self.cancel.cancelled() => {
          gate.paused.store(false, Ordering::SeqCst);
          return Err("Cancelled".to_string());
        }
      }
    }
    self.reporter.log("info", "Resumed".to_string());
    Ok(())
  }

  /// Run one block, failing it when it takes longer than its own time limit.
  pub(super) async fn run_action_timed(
    &mut self,
    step: &Step,
    depth: usize,
  ) -> Result<Flow, String> {
    match step.step_timeout_ms.filter(|ms| *ms > 0) {
      Some(ms) => {
        let ms = ms.min(MAX_STEP_TIMEOUT_MS);
        match tokio::time::timeout(
          Duration::from_millis(ms),
          self.run_action(&step.action, depth),
        )
        .await
        {
          Ok(result) => result,
          Err(_) => Err(format!("Took longer than {ms} ms")),
        }
      }
      None => self.run_action(&step.action, depth).await,
    }
  }

  /// Save what the page looked like when a block failed. Errors are ignored:
  /// the block error itself is what the operator needs.
  pub(super) async fn capture_failure(&mut self, step: &Step) {
    if self.failure_shots >= MAX_FAILURE_SHOTS
      || !step.action.children().is_empty()
      || matches!(step.action, Action::RunScenario { .. })
    {
      return;
    }
    let shot = self
      .bidi_timeout(
        "browsingContext.captureScreenshot",
        json!({ "context": self.context, "origin": "viewport" }),
        Duration::from_secs(15),
      )
      .await;
    let Some(bytes) = shot
      .ok()
      .and_then(|value| value.get("data").and_then(Value::as_str).map(str::to_owned))
      .and_then(|data| base64::engine::general_purpose::STANDARD.decode(data).ok())
    else {
      return;
    };
    self.failure_shots += 1;
    self.screenshot_count += 1;
    let dir = screenshots_dir().join(sanitize_file_part(&self.run_id));
    if std::fs::create_dir_all(&dir).is_err() {
      return;
    }
    let path = dir.join(format!(
      "{}-error-{}.png",
      sanitize_file_part(&self.profile_name),
      self.screenshot_count
    ));
    if std::fs::write(&path, bytes).is_err() {
      return;
    }
    self.reporter.log(
      "info",
      format!(
        "Saved a screenshot of the failed block \"{}\"",
        short(&step_name(step), 60)
      ),
    );
    self.reporter.screenshot(path.to_string_lossy().to_string());
  }

  /// Run the first matching `case` child, or the default one.
  pub(super) async fn run_switch(
    &mut self,
    value: &str,
    cases: &[Step],
    depth: usize,
  ) -> Result<Flow, String> {
    let actual = self.t(value);
    let mut chosen: Option<&Step> = None;
    let mut fallback: Option<&Step> = None;
    for case in cases.iter().filter(|case| case.enabled) {
      let Action::Case { equals, .. } = &case.action else {
        continue;
      };
      let pattern = equals.as_deref().unwrap_or("");
      if is_default_case(pattern) {
        fallback = fallback.or(Some(case));
      } else if case_matches(&self.t(pattern), &actual) {
        chosen = Some(case);
        break;
      }
    }
    let Some(case) = chosen.or(fallback) else {
      self.reporter.log(
        "info",
        format!("No case matched \"{}\"", short(&self.t_public(value), 60)),
      );
      return Ok(Flow::Next);
    };
    let Action::Case { equals, steps } = &case.action else {
      return Ok(Flow::Next);
    };
    let title = case
      .label
      .clone()
      .filter(|label| !label.trim().is_empty())
      .or_else(|| equals.clone().filter(|e| !is_default_case(e)))
      .unwrap_or_else(|| "*".to_string());
    self
      .reporter
      .log("info", format!("Case \"{}\"", short(&title, 60)));
    self.reporter.step(case, depth + 1);
    let flow = self.run_steps(steps, depth + 2).await?;
    self.reporter.step_done();
    Ok(flow)
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn cases_match_any_listed_value() {
    assert!(case_matches("ok|done", "done"));
    assert!(case_matches(" ok | done ", "ok "));
    assert!(!case_matches("ok|done", "failed"));
    assert!(is_default_case(" "));
    assert!(is_default_case("*"));
    assert!(!is_default_case("ok"));
  }

  #[test]
  fn resume_needs_a_paused_run() {
    assert!(resume_run("missing-run", "p", false).is_err());
    let gate = gate("run-x", "p", true).expect("gate");
    gate.paused.store(true, Ordering::SeqCst);
    resume_run("run-x", "p", true).expect("resume");
    assert!(!gate.paused.load(Ordering::SeqCst));
    assert!(gate.stepping.load(Ordering::SeqCst));
    drop_gates("run-x");
    assert!(super::gate("run-x", "p", false).is_none());
  }
}
