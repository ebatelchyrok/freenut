//! Walnut: FreeNut's own anti-detect Chromium, built from ungoogled-chromium
//! with ports from Cromite and Thorium (`engines/walnut`).
//!
//! The engine takes its whole fingerprint from one JSON file
//! (`--walnut-fingerprint`), so the app side is small: generate that file,
//! write a few Chromium preferences, build the command line and track the
//! process. Walnut binaries are never downloaded; they are built from source
//! on request (`build.rs` runs the embedded `engines/walnut/autobuild.py`) or
//! by hand, end up in `binaries/walnut/<version>/`, and FreeNut never deletes
//! them.

pub mod args;
pub mod build;
pub mod config;
pub mod fingerprint;
pub mod locate;
pub mod manager;
pub mod mobile;
pub mod prefs;
pub mod python;

pub use config::WalnutConfig;
pub use manager::WalnutManager;

use std::path::Path;

/// Internal browser id, the `browser` field of a Walnut profile.
pub const BROWSER: &str = "walnut";

/// Name of the fingerprint file written into the profile directory.
pub const FINGERPRINT_FILE: &str = "walnut-fingerprint.json";

/// Walnut versions installed under `binaries_dir`, newest first.
pub fn installed_versions(binaries_dir: &Path) -> Vec<String> {
  use crate::browser::{create_browser, BrowserType};
  let browser = create_browser(BrowserType::Walnut);
  // A missing binaries/walnut is no reason to stop: the build may be elsewhere.
  let entries = std::fs::read_dir(binaries_dir.join(BROWSER))
    .into_iter()
    .flatten();
  let mut versions: Vec<String> = entries
    .flatten()
    .filter(|entry| entry.path().is_dir())
    .filter_map(|entry| entry.file_name().to_str().map(str::to_string))
    .filter(|version| !version.starts_with('.'))
    .filter(|version| browser.is_version_downloaded(version, binaries_dir))
    .collect();
  // Builds outside binaries/walnut: FreeNut's other data folders and the
  // folders the person picked or a search found (see `locate`).
  if !cfg!(test) && binaries_dir == crate::app_dirs::binaries_dir().as_path() {
    for install in locate::external_installs() {
      if !versions.contains(&install.version) {
        versions.push(install.version);
      }
    }
  }
  crate::api_client::sort_versions(&mut versions);
  versions
}
