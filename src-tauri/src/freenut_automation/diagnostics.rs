//! Opt-in transient diagnostic data. Never written to the run history or logs.
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::{LazyLock, Mutex};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Diagnostic {
  pub dom: Option<String>,
  pub dom_status: String,
  pub console: Vec<String>,
  pub console_status: String,
  /// Address of the page at the moment the run ended.
  #[serde(default)]
  pub url: Option<String>,
}

static REPORTS: LazyLock<Mutex<VecDeque<(String, String, Diagnostic)>>> =
  LazyLock::new(|| Mutex::new(VecDeque::new()));

pub fn save(run: &str, profile: &str, report: Diagnostic) {
  if let Ok(mut reports) = REPORTS.lock() {
    reports.retain(|(r, p, _)| r != run || p != profile);
    reports.push_back((run.to_string(), profile.to_string(), report));
    // Bound storage even when many profiles finish. No writes to disk.
    while reports.len() > 50 {
      reports.pop_front();
    }
  }
}

pub fn get(run: &str, profile: &str) -> Option<Diagnostic> {
  REPORTS
    .lock()
    .ok()?
    .iter()
    .rev()
    .find(|(r, p, _)| r == run && p == profile)
    .map(|(_, _, d)| d.clone())
}

pub fn clear() {
  if let Ok(mut reports) = REPORTS.lock() {
    reports.clear();
  }
}
