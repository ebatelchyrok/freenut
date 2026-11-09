//! FreeNut: profile sync without a server.
//!
//! The user picks a folder their machines already share (Google Drive,
//! Yandex Disk, Dropbox, OneDrive, Syncthing, a network drive). Each FreeNut
//! runs the sync server in-process on loopback over that folder and points
//! the regular sync engine at it, so profiles, proxies, groups and the rest
//! sync exactly as with a hosted server, with nothing to host.
//!
//! The folder holds `FreeNutSync/freenut-sync.json` (the shared token and the
//! at-rest key) next to the encrypted objects. A second machine that picks the
//! same folder reads that file and joins without any setup.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::settings_manager::SettingsManager;

const SYNC_DIR: &str = "FreeNutSync";
const KEY_FILE: &str = "freenut-sync.json";
const STATE_FILE: &str = "folder_sync.json";
const PREFERRED_PORT: u16 = 12355;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct FolderKeys {
  version: u32,
  token: String,
  at_rest_key: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct FolderSyncState {
  folder: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FolderSyncStatus {
  pub enabled: bool,
  pub folder: Option<String>,
  pub running: bool,
  pub url: Option<String>,
  pub error: Option<String>,
}

struct Running {
  folder: PathBuf,
  url: String,
  shutdown: tokio::sync::oneshot::Sender<()>,
}

static RUNNING: Mutex<Option<Running>> = Mutex::new(None);
static LAST_ERROR: Mutex<Option<String>> = Mutex::new(None);

fn state_file() -> PathBuf {
  SettingsManager::instance()
    .get_settings_dir()
    .join(STATE_FILE)
}

fn load_state() -> FolderSyncState {
  std::fs::read(state_file())
    .ok()
    .and_then(|raw| serde_json::from_slice(&raw).ok())
    .unwrap_or_default()
}

fn save_state(state: &FolderSyncState) -> Result<(), String> {
  let path = state_file();
  if let Some(parent) = path.parent() {
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
  }
  let raw = serde_json::to_vec_pretty(state).map_err(|e| e.to_string())?;
  std::fs::write(path, raw).map_err(|e| e.to_string())
}

fn random_bytes() -> [u8; 32] {
  let mut out = [0u8; 32];
  for chunk in out.chunks_mut(4) {
    chunk.copy_from_slice(&rand::random::<u32>().to_le_bytes());
  }
  out
}

/// The shared secrets in the folder, created by the first machine.
fn folder_keys(sync_root: &Path) -> Result<FolderKeys, String> {
  let path = sync_root.join(KEY_FILE);
  if let Ok(raw) = std::fs::read(&path) {
    return serde_json::from_slice(&raw).map_err(|e| format!("{} is damaged: {e}", path.display()));
  }
  let keys = FolderKeys {
    version: 1,
    token: random_bytes().iter().map(|b| format!("{b:02x}")).collect(),
    at_rest_key: format!(
      "k1:{}",
      base64::engine::general_purpose::STANDARD.encode(random_bytes())
    ),
  };
  let raw = serde_json::to_vec_pretty(&keys).map_err(|e| e.to_string())?;
  std::fs::write(&path, raw).map_err(|e| format!("cannot write {}: {e}", path.display()))?;
  Ok(keys)
}

async fn bind_loopback() -> Result<tokio::net::TcpListener, String> {
  match tokio::net::TcpListener::bind(("127.0.0.1", PREFERRED_PORT)).await {
    Ok(listener) => Ok(listener),
    Err(_) => tokio::net::TcpListener::bind(("127.0.0.1", 0))
      .await
      .map_err(|e| format!("cannot open a local port for folder sync: {e}")),
  }
}

fn stop_server() {
  if let Some(running) = RUNNING.lock().unwrap_or_else(|p| p.into_inner()).take() {
    let _ = running.shutdown.send(());
    log::info!(
      "Folder sync server stopped folder={}",
      running.folder.display()
    );
  }
}

/// Start the in-process server over `folder` and point sync settings at it.
async fn start_server(app: &tauri::AppHandle, folder: &Path) -> Result<String, String> {
  if !folder.is_dir() {
    return Err(format!("folder {} does not exist", folder.display()));
  }
  {
    let running = RUNNING.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(running) = running.as_ref().filter(|r| r.folder == folder) {
      return Ok(running.url.clone());
    }
  }
  stop_server();

  let sync_root = folder.join(SYNC_DIR);
  std::fs::create_dir_all(&sync_root)
    .map_err(|e| format!("cannot create {}: {e}", sync_root.display()))?;
  let keys = folder_keys(&sync_root)?;
  let state =
    freenut_sync::build_folder_state(sync_root.join("data"), keys.token.clone(), keys.at_rest_key)
      .await?;
  let listener = bind_loopback().await?;
  let port = listener.local_addr().map_err(|e| e.to_string())?.port();
  let url = format!("http://127.0.0.1:{port}");
  let (shutdown, stopped) = tokio::sync::oneshot::channel::<()>();
  tauri::async_runtime::spawn(async move {
    freenut_sync::serve(listener, state, async move {
      let _ = stopped.await;
    })
    .await;
  });

  let manager = SettingsManager::instance();
  manager
    .save_sync_server_url(Some(url.clone()))
    .map_err(|e| format!("Failed to save sync server URL: {e}"))?;
  manager
    .store_sync_token(app, &keys.token)
    .await
    .map_err(|e| format!("Failed to store sync token: {e}"))?;

  *RUNNING.lock().unwrap_or_else(|p| p.into_inner()) = Some(Running {
    folder: folder.to_path_buf(),
    url: url.clone(),
    shutdown,
  });
  log::info!(
    "Folder sync server started folder={} url={url}",
    folder.display()
  );
  Ok(url)
}

fn record_error(error: Option<String>) {
  *LAST_ERROR.lock().unwrap_or_else(|p| p.into_inner()) = error;
}

fn status() -> FolderSyncStatus {
  let state = load_state();
  let running = RUNNING.lock().unwrap_or_else(|p| p.into_inner());
  FolderSyncStatus {
    enabled: state.folder.is_some(),
    folder: state.folder,
    running: running.is_some(),
    url: running.as_ref().map(|r| r.url.clone()),
    error: LAST_ERROR.lock().unwrap_or_else(|p| p.into_inner()).clone(),
  }
}

/// At launch, before the sync pipeline starts: bring the folder server back.
pub async fn resume(app: &tauri::AppHandle) {
  let Some(folder) = load_state().folder else {
    return;
  };
  match start_server(app, Path::new(&folder)).await {
    Ok(_) => record_error(None),
    Err(e) => {
      log::warn!("Folder sync did not start folder={folder} err=\"{e}\"");
      record_error(Some(e));
    }
  }
}

#[tauri::command]
pub async fn folder_sync_status() -> Result<FolderSyncStatus, String> {
  Ok(status())
}

#[tauri::command]
pub async fn folder_sync_enable(
  app_handle: tauri::AppHandle,
  folder: String,
) -> Result<FolderSyncStatus, String> {
  if crate::cloud_auth::CLOUD_AUTH.is_logged_in().await {
    return Err(serde_json::json!({ "code": "SELF_HOSTED_REQUIRES_LOGOUT" }).to_string());
  }
  let path = PathBuf::from(folder.trim());
  if let Err(e) = start_server(&app_handle, &path).await {
    record_error(Some(e.clone()));
    return Err(e);
  }
  record_error(None);
  save_state(&FolderSyncState {
    folder: Some(path.to_string_lossy().into_owned()),
  })?;
  let app = app_handle.clone();
  tauri::async_runtime::spawn(async move {
    crate::sync::start_pipeline(app).await;
  });
  Ok(status())
}

#[tauri::command]
pub async fn folder_sync_disable(app_handle: tauri::AppHandle) -> Result<FolderSyncStatus, String> {
  let was_enabled = load_state().folder.is_some();
  stop_server();
  save_state(&FolderSyncState::default())?;
  record_error(None);
  if was_enabled {
    let manager = SettingsManager::instance();
    manager
      .save_sync_server_url(None)
      .map_err(|e| format!("Failed to save sync server URL: {e}"))?;
    manager
      .remove_sync_token(&app_handle)
      .await
      .map_err(|e| format!("Failed to remove sync token: {e}"))?;
    let app = app_handle.clone();
    tauri::async_runtime::spawn(async move {
      crate::sync::start_pipeline(app).await;
    });
  }
  Ok(status())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn the_second_machine_reuses_the_folder_keys() {
    let dir = tempfile::tempdir().unwrap();
    let first = folder_keys(dir.path()).unwrap();
    let second = folder_keys(dir.path()).unwrap();
    assert_eq!(first.token, second.token);
    assert_eq!(first.at_rest_key, second.at_rest_key);
    assert_eq!(first.token.len(), 64);
    assert!(first.at_rest_key.starts_with("k1:"));
  }
}
