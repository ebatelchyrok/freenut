//! FreeNut automation: Dolphin{anty}-style scenarios (visual step builder,
//! loops, conditions, variables, multi-profile runs) executed on Camoufox
//! over WebDriver BiDi (and on Chromium engines through the DevTools bridge), plus a local HTTP API for scripts.

pub mod ai;
pub mod api;
pub mod bidi;
pub mod capture;
pub mod cdp_bidi;
pub mod commands;
mod data_rows;
mod diagnostics;
pub mod executor;
pub mod globals;
pub mod identity;
pub mod leak_check;
pub mod mirror;
pub mod notify;
pub mod picker;
mod privacy;
pub mod recorder;
pub mod runner;
pub mod scenario;
pub mod scheduler;
mod storage;
pub mod temp_mail;

use std::sync::OnceLock;

/// Engines that scenarios, the recorder, the picker and the synchronizer can
/// drive: Camoufox over WebDriver BiDi, Walnut over the DevTools bridge.
pub fn supports_scenarios(browser: &str) -> bool {
  browser == "camoufox" || browser == crate::walnut::BROWSER
}

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

pub fn init(app: &tauri::AppHandle) {
  let _ = APP.set(app.clone());
  scheduler::start();
}

pub fn app() -> Option<tauri::AppHandle> {
  APP.get().cloned()
}
