//! On-demand Walnut build.
//!
//! Walnut is Chromium plus our patches, so it cannot be downloaded from us;
//! this module runs the build script that ships inside FreeNut
//! (`engines/walnut/autobuild.py`, embedded below). The script picks the newest
//! ungoogled-chromium release whose Walnut patches still apply, builds it with
//! the cheapest settings, and installs it under `binaries/walnut/<version>/`.
//!
//! The Rust side only unpacks the script, starts it with validated options at
//! low priority, forwards its JSON-line events to the UI and keeps the last
//! state so a closed dialog can be reopened mid-build.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use tauri::Emitter;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

/// Event name the UI listens to; payload is [`WalnutBuildEvent`].
pub const EVENT: &str = "walnut-build";
const LOG_TAIL: usize = 200;

macro_rules! embed {
  ($($path:literal),* $(,)?) => {
    &[$(($path, include_bytes!(concat!("../../../engines/walnut/", $path)) as &[u8])),*]
  };
}

/// Everything the build script needs, relative to `engines/walnut`. A test
/// checks that every patch in the tree is listed here.
const FILES: &[(&str, &[u8])] = embed![
  "build.py",
  "autobuild.py",
  "windows_recovery.py",
  "fuzzpatch.py",
  "flags.gn",
  "VERSIONS.ini",
  "tools/verify_patches.py",
  "patches/series",
  "patches/policy.json",
  "patches/walnut/0001-walnut-core.patch",
  "patches/walnut/0002-user-agent.patch",
  "patches/walnut/0003-navigator.patch",
  "patches/walnut/0004-screen.patch",
  "patches/walnut/0005-timezone.patch",
  "patches/walnut/0006-webgl-webgpu.patch",
  "patches/walnut/0007-canvas-noise.patch",
  "patches/walnut/0008-text-metrics-seed.patch",
  "patches/walnut/0009-audio-noise.patch",
  "patches/walnut/0010-font-allowlist.patch",
  "patches/walnut/0011-speech-voices.patch",
  "patches/walnut/0012-battery-keyboard-quota.patch",
  "patches/walnut/0013-inspector-hardening.patch",
  "patches/walnut/0014-navigator-vendor.patch",
  "patches/cromite/override-navigator-language.patch",
  "patches/cromite/svg-text-metrics-noise.patch",
  "patches/cromite/windows-wheel-and-text-tuner.patch",
  "patches/thorium/compiler-optimizations.patch",
];

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WalnutBuildOptions {
  /// `auto` (newest release the patches fit), `pinned`, or an ungoogled-chromium tag.
  #[serde(default = "default_version")]
  pub version: String,
  /// `lean` (default) or `official` (LTO + PGO: 2-3x the time, a bit faster browser).
  #[serde(default = "default_profile")]
  pub profile: String,
  #[serde(default)]
  pub jobs: Option<u32>,
  /// Scratch directory; needs 40+ GB. Defaults to `<data dir>/walnut-build/work`.
  #[serde(default)]
  pub work_dir: Option<String>,
  #[serde(default)]
  pub keep_sources: bool,
  /// Only resolve the release and check the patches; nothing is downloaded.
  #[serde(default)]
  pub dry_run: bool,
}

fn default_version() -> String {
  "auto".into()
}

fn default_profile() -> String {
  "lean".into()
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct WalnutBuildState {
  pub running: bool,
  pub stage: String,
  pub pct: f64,
  pub detail: String,
  pub log: Vec<String>,
  pub warnings: Vec<String>,
  pub resolved: Option<Value>,
  pub error: Option<Value>,
  pub done: Option<Value>,
}

#[derive(Debug, Clone, Serialize)]
pub struct WalnutBuildEvent {
  pub kind: String,
  pub data: Value,
}

struct Runtime {
  state: WalnutBuildState,
  log: VecDeque<String>,
  pid: Option<u32>,
}

static RUNTIME: LazyLock<Mutex<Runtime>> = LazyLock::new(|| {
  Mutex::new(Runtime {
    state: WalnutBuildState::default(),
    log: VecDeque::new(),
    pid: None,
  })
});

fn lock() -> std::sync::MutexGuard<'static, Runtime> {
  RUNTIME
    .lock()
    .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn tool_dir() -> PathBuf {
  crate::app_dirs::data_dir()
    .join("walnut-build")
    .join("tool")
}

pub fn default_work_dir() -> PathBuf {
  crate::app_dirs::data_dir()
    .join("walnut-build")
    .join("work")
}

pub fn install_root() -> PathBuf {
  crate::app_dirs::binaries_dir().join(super::BROWSER)
}

/// Writes the embedded build kit to `dir` (only files whose bytes differ).
pub fn extract_kit(dir: &Path) -> std::io::Result<()> {
  for (rel, bytes) in FILES {
    let target = dir.join(rel);
    if std::fs::read(&target).is_ok_and(|existing| existing == *bytes) {
      continue;
    }
    if let Some(parent) = target.parent() {
      std::fs::create_dir_all(parent)?;
    }
    std::fs::write(&target, bytes)?;
  }
  Ok(())
}

/// Validated, canonical form of the options: the exact argv for the script.
pub fn build_args(
  options: &WalnutBuildOptions,
  work_dir: &Path,
  install: &Path,
) -> Result<Vec<String>, String> {
  let version_ok = matches!(options.version.as_str(), "auto" | "pinned")
    || (options.version.len() <= 40
      && options.version.split('-').count() == 2
      && options
        .version
        .chars()
        .all(|c| c.is_ascii_digit() || c == '.' || c == '-')
      && options
        .version
        .split('-')
        .next()
        .is_some_and(|v| v.split('.').count() == 4));
  if !version_ok || !matches!(options.profile.as_str(), "lean" | "official") {
    return Err(crate::backend_error("WALNUT_BUILD_INVALID_OPTIONS"));
  }
  if options.jobs.is_some_and(|jobs| jobs == 0 || jobs > 256) {
    return Err(crate::backend_error("WALNUT_BUILD_INVALID_OPTIONS"));
  }
  let mut args = vec![
    "build".to_string(),
    "--json".into(),
    "--work-dir".into(),
    work_dir.to_string_lossy().into_owned(),
    "--install-root".into(),
    install.to_string_lossy().into_owned(),
    "--version".into(),
    options.version.clone(),
    "--profile".into(),
    options.profile.clone(),
  ];
  if let Some(jobs) = options.jobs {
    args.push("--jobs".into());
    args.push(jobs.to_string());
  }
  if options.keep_sources {
    args.push("--keep-sources".into());
  }
  if options.dry_run {
    args.push("--dry-run".into());
  }
  Ok(args)
}

fn resolve_work_dir(options: &WalnutBuildOptions) -> Result<PathBuf, String> {
  match options
    .work_dir
    .as_deref()
    .map(str::trim)
    .filter(|s| !s.is_empty())
  {
    None => Ok(default_work_dir()),
    Some(dir) => {
      let path = PathBuf::from(dir);
      if !path.is_absolute()
        || path
          .components()
          .any(|c| matches!(c, std::path::Component::ParentDir))
      {
        return Err(crate::backend_error("WALNUT_BUILD_INVALID_OPTIONS"));
      }
      Ok(path)
    }
  }
}

/// Sends a script-style event to the state and the UI (used for steps that run
/// in this process, before the build script exists).
fn forward(app: &tauri::AppHandle, event: Value) {
  let kind = event["type"].as_str().unwrap_or("").to_string();
  {
    let mut rt = lock();
    apply_event(&mut rt.state, &event);
  }
  let _ = app.emit(EVENT, WalnutBuildEvent { kind, data: event });
}

/// Which Python runs the build. Windows and macOS use FreeNut's own compact
/// Python (downloaded once, see `python.rs`): no installer, no `python3.exe`
/// alias, a version the platform build scripts were tested with. Linux keeps
/// the system Python and downloads one only when there is none. A failed
/// download falls back to whatever Python is installed.
async fn pick_python(app: &tauri::AppHandle) -> Result<(String, Vec<String>), String> {
  let own = |exe: PathBuf| (exe.to_string_lossy().into_owned(), Vec::new());
  let managed_first = cfg!(any(windows, target_os = "macos"));
  if managed_first {
    if let Some(exe) = super::python::managed_ready() {
      return Ok(own(exe));
    }
  } else if let Some(found) = find_python().await {
    return Ok(found);
  }
  let mut failure = String::from("no Python and no private Python for this platform");
  if super::python::asset().is_some() {
    forward(
      app,
      serde_json::json!({ "type": "stage", "stage": "python", "pct": 0, "message": "python" }),
    );
    let last = std::sync::atomic::AtomicU64::new(0);
    let app_progress = app.clone();
    let result = super::python::ensure_managed(move |done, total| {
      let mb = done / 1_000_000;
      if mb == last.swap(mb, std::sync::atomic::Ordering::Relaxed) && done < total {
        return;
      }
      let pct = if total > 0 { (done as f64 / total as f64 * 100.0).min(100.0) } else { 0.0 };
      forward(
        &app_progress,
        serde_json::json!({ "type": "progress", "stage": "python", "pct": pct, "detail": format!("{mb}/{} MB", total / 1_000_000) }),
      );
    })
    .await;
    match result {
      Ok(exe) => return Ok(own(exe)),
      Err(error) => {
        log::warn!("private Python download failed: {error}");
        failure = error;
      }
    }
  }
  match find_python().await {
    Some(found) => Ok(found),
    None => Err(crate::backend_error_with_detail(
      "WALNUT_BUILD_PYTHON_MISSING",
      failure,
    )),
  }
}

/// The first Python >= 3.9 on PATH, as (program, leading args).
async fn find_python() -> Option<(String, Vec<String>)> {
  let candidates: &[(&str, &[&str])] = if cfg!(windows) {
    &[("py", &["-3"]), ("python", &[]), ("python3", &[])]
  } else {
    &[("python3", &[]), ("python", &[])]
  };
  for (program, lead) in candidates {
    let mut cmd = Command::new(program);
    cmd
      .args(*lead)
      .args(["-c", "import sys; print(int(sys.version_info >= (3, 9)))"]);
    cmd.stdin(std::process::Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    if let Ok(out) = cmd.output().await {
      if out.status.success() && String::from_utf8_lossy(&out.stdout).trim() == "1" {
        return Some((
          (*program).to_string(),
          lead.iter().map(|s| s.to_string()).collect(),
        ));
      }
    }
  }
  None
}

fn push_log(rt: &mut Runtime, line: String) {
  if rt.log.len() >= LOG_TAIL {
    rt.log.pop_front();
  }
  rt.log.push_back(line);
  rt.state.log = rt.log.iter().cloned().collect();
}

/// Applies one script event to the state; returns the event to forward.
pub fn apply_event(state: &mut WalnutBuildState, event: &Value) {
  let kind = event.get("type").and_then(Value::as_str).unwrap_or("");
  match kind {
    "stage" | "progress" => {
      if let Some(stage) = event.get("stage").and_then(Value::as_str) {
        state.stage = stage.to_string();
      }
      if let Some(pct) = event.get("pct").and_then(Value::as_f64) {
        state.pct = pct.clamp(0.0, 100.0);
      }
      state.detail = event
        .get("detail")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    }
    "warn" => {
      if let Some(message) = event.get("message").and_then(Value::as_str) {
        if state.warnings.len() < 50 {
          state.warnings.push(message.to_string());
        }
      }
    }
    "resolved" => state.resolved = Some(event.clone()),
    "error" => state.error = Some(event.clone()),
    "done" => {
      state.done = Some(event.clone());
      state.pct = 100.0;
    }
    _ => {}
  }
}

pub fn current_state() -> WalnutBuildState {
  lock().state.clone()
}

/// Starts the build in the background; at most one runs at a time.
pub async fn start(app: tauri::AppHandle, options: WalnutBuildOptions) -> Result<(), String> {
  let work_dir = resolve_work_dir(&options)?;
  let install = install_root();
  let args = build_args(&options, &work_dir, &install)?;
  {
    let rt = lock();
    if rt.state.running {
      return Err(crate::backend_error("WALNUT_BUILD_RUNNING"));
    }
  }
  // Claim the slot now: fetching Python can take a minute and must not race a second start.
  {
    let mut rt = lock();
    if rt.state.running {
      return Err(crate::backend_error("WALNUT_BUILD_RUNNING"));
    }
    rt.log.clear();
    rt.state = WalnutBuildState {
      running: true,
      stage: "python".into(),
      ..Default::default()
    };
  }
  let release_slot = |error: String| {
    lock().state.running = false;
    error
  };
  let (python, lead) = pick_python(&app).await.map_err(release_slot)?;
  let kit = tool_dir();
  extract_kit(&kit)
    .map_err(|e| crate::backend_error_with_detail("WALNUT_BUILD_KIT_FAILED", e))
    .map_err(release_slot)?;
  std::fs::create_dir_all(&work_dir)
    .map_err(|e| crate::backend_error_with_detail("WALNUT_BUILD_KIT_FAILED", e))
    .map_err(release_slot)?;

  let mut cmd = Command::new(&python);
  cmd
    .args(&lead)
    .arg("-u")
    .arg(kit.join("autobuild.py"))
    .args(&args);
  cmd.current_dir(&kit);
  cmd.env("PYTHONIOENCODING", "utf-8");
  cmd.stdin(std::process::Stdio::null());
  cmd.stdout(std::process::Stdio::piped());
  cmd.stderr(std::process::Stdio::piped());
  cmd.kill_on_drop(false);
  #[cfg(windows)]
  cmd.creation_flags(0x0800_0000 | 0x0000_4000); // no window, below-normal priority
  #[cfg(unix)]
  cmd.process_group(0);
  let mut child = cmd
    .spawn()
    .map_err(|e| crate::backend_error_with_detail("WALNUT_BUILD_KIT_FAILED", e))
    .map_err(release_slot)?;
  let stdout = child.stdout.take();
  let stderr = child.stderr.take();
  {
    let mut rt = lock();
    rt.pid = child.id();
    rt.log.clear();
    rt.state = WalnutBuildState {
      running: true,
      stage: "resolve".into(),
      ..Default::default()
    };
  }

  let app_out = app.clone();
  tokio::spawn(async move {
    let out_task = stdout.map(|out| {
      let app = app_out.clone();
      tokio::spawn(async move {
        let mut lines = BufReader::new(out).lines();
        while let Ok(Some(line)) = lines.next_line().await {
          match serde_json::from_str::<Value>(&line) {
            Ok(event) if event.get("type").is_some() => {
              let kind = event["type"].as_str().unwrap_or("").to_string();
              {
                let mut rt = lock();
                if kind == "log" {
                  if let Some(text) = event.get("line").and_then(Value::as_str) {
                    push_log(&mut rt, text.chars().take(400).collect());
                  }
                }
                apply_event(&mut rt.state, &event);
              }
              if kind != "log" {
                let _ = app.emit(EVENT, WalnutBuildEvent { kind, data: event });
              } else {
                let state = current_state();
                let _ = app.emit(
                  EVENT,
                  WalnutBuildEvent {
                    kind,
                    data: serde_json::json!({ "log": state.log.last() }),
                  },
                );
              }
            }
            _ => {
              let mut rt = lock();
              push_log(&mut rt, line.chars().take(400).collect());
            }
          }
        }
      })
    });
    let err_task = stderr.map(|err| {
      tokio::spawn(async move {
        let mut lines = BufReader::new(err).lines();
        while let Ok(Some(line)) = lines.next_line().await {
          let mut rt = lock();
          push_log(&mut rt, line.chars().take(400).collect());
        }
      })
    });
    let status = child.wait().await;
    if let Some(task) = out_task {
      let _ = task.await;
    }
    if let Some(task) = err_task {
      let _ = task.await;
    }
    let ok = status.as_ref().is_ok_and(|s| s.success());
    {
      let mut rt = lock();
      rt.pid = None;
      rt.state.running = false;
      if !ok && rt.state.error.is_none() && rt.state.done.is_none() {
        let tail = rt.log.iter().rev().take(6).cloned().collect::<Vec<_>>();
        rt.state.error = Some(serde_json::json!({
          "type": "error", "code": "UNEXPECTED", "message": tail.into_iter().rev().collect::<Vec<_>>().join("\n")
        }));
      }
    }
    let state = current_state();
    let _ = app_out.emit(
      EVENT,
      WalnutBuildEvent {
        kind: "finished".into(),
        data: serde_json::to_value(&state).unwrap_or(Value::Null),
      },
    );
    if ok {
      log::info!("Walnut build finished");
    } else {
      log::warn!("Walnut build did not finish: {:?}", state.error);
    }
  });
  Ok(())
}

/// Asks the running build to stop; the script kills its compiler processes.
pub async fn cancel() -> bool {
  let Some(pid) = lock().pid else {
    return false;
  };
  #[cfg(unix)]
  {
    use nix::sys::signal::{kill, Signal};
    use nix::unistd::Pid;
    return kill(Pid::from_raw(pid as i32), Signal::SIGTERM).is_ok();
  }
  #[cfg(windows)]
  {
    let mut cmd = Command::new("taskkill");
    cmd.args(["/PID", &pid.to_string(), "/T", "/F"]);
    cmd.creation_flags(0x0800_0000);
    return cmd.output().await.is_ok_and(|o| o.status.success());
  }
  #[allow(unreachable_code)]
  false
}

/// `autobuild.py info`: host, tools, disk, estimate. Does not need a running build.
pub async fn info(work_dir: Option<String>, profile: Option<String>) -> Result<Value, String> {
  let options = WalnutBuildOptions {
    version: default_version(),
    profile: profile.unwrap_or_else(default_profile),
    jobs: None,
    work_dir,
    keep_sources: false,
    dry_run: true,
  };
  let work = resolve_work_dir(&options)?;
  build_args(&options, &work, &install_root())?;
  let kit = tool_dir();
  extract_kit(&kit).map_err(|e| crate::backend_error_with_detail("WALNUT_BUILD_KIT_FAILED", e))?;
  // The info script runs with the private Python when it is there, else with a
  // system one; with neither, the build itself downloads the private Python.
  let found = match super::python::managed_ready() {
    Some(exe) => Some((exe.to_string_lossy().into_owned(), Vec::new())),
    None => find_python().await,
  };
  let Some((python, lead)) = found else {
    let download = super::python::asset();
    return Ok(serde_json::json!({
      "pythonMissing": download.is_none(),
      "pythonDownloadMb": download.map(|(_, _, size)| size / 1_000_000),
      "installed": super::installed_versions(&crate::app_dirs::binaries_dir()),
      "workDir": work.to_string_lossy(),
    }));
  };
  let mut cmd = Command::new(python);
  cmd
    .args(lead)
    .arg(kit.join("autobuild.py"))
    .args(["info", "--work-dir"])
    .arg(&work);
  cmd.args(["--profile", &options.profile]);
  cmd.stdin(std::process::Stdio::null());
  #[cfg(windows)]
  cmd.creation_flags(0x0800_0000);
  let out = cmd
    .output()
    .await
    .map_err(|e| crate::backend_error_with_detail("WALNUT_BUILD_KIT_FAILED", e))?;
  let mut value: Value = serde_json::from_slice(&out.stdout)
    .map_err(|e| crate::backend_error_with_detail("WALNUT_BUILD_KIT_FAILED", e))?;
  value["pythonMissing"] = Value::Bool(false);
  value["installed"] =
    serde_json::json!(super::installed_versions(&crate::app_dirs::binaries_dir()));
  value["workDir"] = Value::String(work.to_string_lossy().into_owned());
  Ok(value)
}

#[tauri::command]
pub async fn walnut_build_info(
  work_dir: Option<String>,
  profile: Option<String>,
) -> Result<Value, String> {
  info(work_dir, profile).await
}

#[tauri::command]
pub async fn start_walnut_build(
  app_handle: tauri::AppHandle,
  options: WalnutBuildOptions,
) -> Result<(), String> {
  start(app_handle, options).await
}

#[tauri::command]
pub async fn cancel_walnut_build() -> bool {
  cancel().await
}

#[tauri::command]
pub fn get_walnut_build_state() -> WalnutBuildState {
  current_state()
}

#[cfg(test)]
mod tests {
  use super::*;

  fn options() -> WalnutBuildOptions {
    WalnutBuildOptions {
      version: "auto".into(),
      profile: "lean".into(),
      jobs: None,
      work_dir: None,
      keep_sources: false,
      dry_run: false,
    }
  }

  #[test]
  fn every_patch_in_the_tree_is_embedded() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../engines/walnut");
    let embedded: Vec<&str> = FILES.iter().map(|(rel, _)| *rel).collect();
    let mut stack = vec![root.join("patches")];
    while let Some(dir) = stack.pop() {
      for entry in std::fs::read_dir(&dir).unwrap().flatten() {
        let path = entry.path();
        if path.is_dir() {
          stack.push(path);
          continue;
        }
        let rel = path
          .strip_prefix(&root)
          .unwrap()
          .to_string_lossy()
          .replace('\\', "/");
        assert!(
          embedded.contains(&rel.as_str()),
          "{rel} is not embedded in walnut/build.rs"
        );
      }
    }
    for (rel, bytes) in FILES {
      assert!(!bytes.is_empty(), "{rel} is empty");
    }
  }

  #[test]
  fn kit_extracts_and_is_idempotent() {
    let dir = std::env::temp_dir().join(format!("walnut-kit-test-{}", std::process::id()));
    extract_kit(&dir).unwrap();
    assert!(dir.join("autobuild.py").is_file());
    assert!(dir.join("patches/walnut/0001-walnut-core.patch").is_file());
    extract_kit(&dir).unwrap();
    std::fs::remove_dir_all(dir).unwrap();
  }

  #[test]
  fn build_args_accept_known_versions_only() {
    let work = PathBuf::from("/w");
    let root = PathBuf::from("/b/walnut");
    let mut o = options();
    assert!(build_args(&o, &work, &root)
      .unwrap()
      .contains(&"auto".to_string()));
    o.version = "157.0.8103.38-1".into();
    assert!(build_args(&o, &work, &root).is_ok());
    for bad in [
      "157.0.8103.38",
      "x; rm -rf /",
      "../../1.2.3.4-1",
      "1.2.3-1",
      "1.2.3.4-1-2",
      "",
    ] {
      o.version = bad.into();
      assert!(
        build_args(&o, &work, &root).is_err(),
        "{bad} must be rejected"
      );
    }
    o.version = "pinned".into();
    o.profile = "fast".into();
    assert!(build_args(&o, &work, &root).is_err());
    o.profile = "official".into();
    o.jobs = Some(0);
    assert!(build_args(&o, &work, &root).is_err());
    o.jobs = Some(4);
    let args = build_args(&o, &work, &root).unwrap();
    assert!(args.windows(2).any(|w| w == ["--jobs", "4"]));
  }

  #[test]
  fn relative_or_parent_work_dirs_are_rejected() {
    let mut o = options();
    o.work_dir = Some("relative/dir".into());
    assert!(resolve_work_dir(&o).is_err());
    o.work_dir = Some(
      if cfg!(windows) {
        "C:\\a\\..\\b"
      } else {
        "/a/../b"
      }
      .into(),
    );
    assert!(resolve_work_dir(&o).is_err());
  }

  #[test]
  fn events_update_the_state() {
    let mut state = WalnutBuildState::default();
    apply_event(
      &mut state,
      &serde_json::json!({"type":"stage","stage":"fetch","pct":12.5}),
    );
    assert_eq!((state.stage.as_str(), state.pct), ("fetch", 12.5));
    apply_event(
      &mut state,
      &serde_json::json!({"type":"progress","stage":"build","pct":250.0,"detail":"1/2"}),
    );
    assert_eq!(state.pct, 100.0);
    assert_eq!(state.detail, "1/2");
    apply_event(
      &mut state,
      &serde_json::json!({"type":"warn","message":"skipped"}),
    );
    assert_eq!(state.warnings, ["skipped"]);
    apply_event(
      &mut state,
      &serde_json::json!({"type":"error","code":"DISK"}),
    );
    assert!(state.error.is_some());
  }
}
