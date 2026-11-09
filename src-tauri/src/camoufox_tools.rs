//! Data behind the structured Camoufox fingerprint editor: the GPUs real
//! machines of an OS report, the bundled real-device presets, the OS font
//! lists, and generation with a pinned device or GPU.

use crate::camoufox::{fonts, presets, webgl};
use crate::camoufox_manager::{CamoufoxConfig, CamoufoxManager, GenerationChoice};
use serde::Serialize;
use std::collections::HashMap;

#[derive(Debug, Serialize)]
pub struct WebglOption {
  pub vendor: String,
  pub renderer: String,
  /// Share of real machines of the OS reporting this pair (0..1).
  pub share: f64,
}

#[derive(Debug, Serialize)]
pub struct DevicePreset {
  pub index: usize,
  pub platform: Option<String>,
  pub user_agent: Option<String>,
  pub cores: Option<u32>,
  pub touch_points: Option<u32>,
  pub screen_width: Option<u32>,
  pub screen_height: Option<u32>,
  pub color_depth: Option<u32>,
  pub pixel_ratio: Option<f64>,
  pub gpu_vendor: Option<String>,
  pub gpu_renderer: Option<String>,
}

fn sample_profile(version: &str) -> crate::profile::BrowserProfile {
  crate::profile::BrowserProfile {
    id: uuid::Uuid::new_v4(),
    name: "fingerprint-editor".to_string(),
    browser: "camoufox".to_string(),
    version: version.to_string(),
    release_type: "stable".to_string(),
    ..Default::default()
  }
}

/// Firefox major version of the installed Camoufox `version`, if known.
fn firefox_version(version: &str) -> Option<u32> {
  if version.trim().is_empty() {
    return None;
  }
  let path = crate::browser_runner::BrowserRunner::instance()
    .get_browser_executable_path(&sample_profile(version))
    .ok()?;
  crate::camoufox::config::get_firefox_version(&path)
}

#[tauri::command]
pub async fn camoufox_webgl_options(os: String) -> Result<Vec<WebglOption>, String> {
  let rows = tokio::task::spawn_blocking(move || webgl::list_options(&os))
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
  Ok(
    rows
      .into_iter()
      .map(|(vendor, renderer, share)| WebglOption {
        vendor,
        renderer,
        share,
      })
      .collect(),
  )
}

/// The full WebGL profile (vendor, renderer, parameters, extensions,
/// precision formats) of one GPU, as Camoufox config keys.
#[tauri::command]
pub async fn camoufox_webgl_profile(
  os: String,
  vendor: String,
  renderer: String,
) -> Result<HashMap<String, serde_json::Value>, String> {
  tokio::task::spawn_blocking(move || {
    webgl::sample_webgl(&os, Some(&vendor), Some(&renderer)).map(|data| data.config)
  })
  .await
  .map_err(|e| e.to_string())?
  .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn camoufox_os_fonts(os: String) -> Vec<String> {
  fonts::get_fonts_for_os(&os)
}

#[tauri::command]
pub async fn camoufox_device_presets(
  os: String,
  version: String,
) -> Result<Vec<DevicePreset>, String> {
  let ff = tokio::task::spawn_blocking(move || firefox_version(&version))
    .await
    .map_err(|e| e.to_string())?;
  Ok(
    presets::list_presets(&os, ff)
      .into_iter()
      .enumerate()
      .map(|(index, preset)| {
        let nav = preset.navigator.as_ref();
        let screen = preset.screen.as_ref();
        let gpu = preset.webgl.as_ref();
        DevicePreset {
          index,
          platform: nav.and_then(|n| n.platform.clone()),
          user_agent: nav.and_then(|n| n.user_agent.clone()),
          cores: nav.and_then(|n| n.hardware_concurrency),
          touch_points: nav.and_then(|n| n.max_touch_points),
          screen_width: screen.and_then(|s| s.width),
          screen_height: screen.and_then(|s| s.height),
          color_depth: screen.and_then(|s| s.color_depth),
          pixel_ratio: screen.and_then(|s| s.device_pixel_ratio),
          gpu_vendor: gpu.and_then(|g| g.unmasked_vendor.clone()),
          gpu_renderer: gpu.and_then(|g| g.unmasked_renderer.clone()),
        }
      })
      .collect(),
  )
}

/// Generate a fingerprint for the editor, optionally from one real device
/// and/or with one GPU.
#[tauri::command]
pub async fn camoufox_generate_fingerprint(
  app_handle: tauri::AppHandle,
  version: String,
  config_json: String,
  choice: Option<GenerationChoice>,
) -> Result<String, String> {
  let mut config: CamoufoxConfig =
    serde_json::from_str(&config_json).map_err(|e| format!("Failed to parse config: {e}"))?;
  config.fingerprint = None;
  CamoufoxManager::instance()
    .generate_fingerprint_config_with(
      &app_handle,
      &sample_profile(&version),
      &config,
      &choice.unwrap_or_default(),
    )
    .await
    .map_err(|e| crate::backend_error_with_detail("CAMOUFOX_FINGERPRINT_GENERATION_FAILED", e))
}

/// Firefox major version of an installed Camoufox build (None when the
/// build is not installed or does not say).
#[tauri::command]
pub async fn camoufox_firefox_version(version: String) -> Result<Option<u32>, String> {
  tokio::task::spawn_blocking(move || firefox_version(&version))
    .await
    .map_err(|e| e.to_string())
}
