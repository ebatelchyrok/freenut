//! Starting, finding and stopping Walnut processes.
//!
//! Walnut is a Chromium: the browser process is the one without `--type=`,
//! and it is told apart from any other Chromium by its `--user-data-dir`.

use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::process::Command as TokioCommand;
use tokio::sync::Mutex as AsyncMutex;

use super::fingerprint::{Host, HostOs};

/// How long a starting browser gets to open its DevTools port.
const STARTUP_TIMEOUT: Duration = Duration::from_secs(45);
/// How long a browser asked to quit gets before it is killed.
const STOP_GRACE: Duration = Duration::from_secs(8);

#[derive(Debug, Clone, Serialize)]
pub struct WalnutLaunchResult {
  pub id: String,
  pub process_id: Option<u32>,
  pub profile_path: String,
  pub cdp_port: Option<u16>,
}

#[derive(Debug, Clone)]
struct Instance {
  process_id: Option<u32>,
  profile_path: String,
  cdp_port: Option<u16>,
}

pub struct WalnutManager {
  instances: AsyncMutex<HashMap<String, Instance>>,
}

static WALNUT_MANAGER: std::sync::LazyLock<WalnutManager> =
  std::sync::LazyLock::new(|| WalnutManager {
    instances: AsyncMutex::new(HashMap::new()),
  });

fn canonical(path: &str) -> PathBuf {
  dunce::canonicalize(path).unwrap_or_else(|_| PathBuf::from(path))
}

/// The machine this process runs on, for fingerprint generation.
pub fn current_host() -> Host {
  use sysinfo::{MemoryRefreshKind, RefreshKind};
  let system = crate::proxy_storage::process_table(
    RefreshKind::nothing().with_memory(MemoryRefreshKind::everything()),
  );
  Host {
    os: HostOs::current(),
    logical_cpus: std::thread::available_parallelism()
      .map(|n| n.get() as u32)
      .unwrap_or(4),
    memory_mib: system.total_memory() / (1024 * 1024),
  }
}

/// Whether Chromium's sandbox can't start on this Linux host: no
/// unprivileged user namespaces (sysctl off, or restricted by AppArmor without
/// a profile for this binary) and no setuid-root `chrome-sandbox` beside it.
#[cfg(target_os = "linux")]
pub fn sandbox_unavailable(executable: &Path) -> bool {
  use std::os::unix::fs::MetadataExt;
  if let Ok(meta) = std::fs::metadata(executable.with_file_name("chrome-sandbox")) {
    if meta.uid() == 0 && meta.mode() & 0o4000 != 0 {
      return false;
    }
  }
  let read = |path: &str| {
    std::fs::read_to_string(path)
      .ok()
      .map(|s| s.trim().to_string())
  };
  if read("/proc/sys/kernel/unprivileged_userns_clone").as_deref() == Some("0")
    || read("/proc/sys/user/max_user_namespaces").as_deref() == Some("0")
  {
    return true;
  }
  if read("/proc/sys/kernel/apparmor_restrict_unprivileged_userns").as_deref() == Some("1") {
    let needle = executable.to_string_lossy().to_string();
    let has_profile = std::fs::read_dir("/etc/apparmor.d")
      .map(|entries| {
        entries.flatten().any(|entry| {
          entry.path().is_file()
            && std::fs::read_to_string(entry.path()).is_ok_and(|text| text.contains(&needle))
        })
      })
      .unwrap_or(false);
    return !has_profile;
  }
  false
}

#[cfg(not(target_os = "linux"))]
pub fn sandbox_unavailable(_executable: &Path) -> bool {
  false
}

/// The last lines the browser wrote to stderr, for an error message.
fn tail(path: &Path, lines: usize) -> String {
  let Ok(text) = std::fs::read_to_string(path) else {
    return String::new();
  };
  let mut last: Vec<&str> = text
    .lines()
    .rev()
    .filter(|l| !l.trim().is_empty())
    .take(lines)
    .collect();
  last.reverse();
  last.join(" | ")
}

/// The last fatal line Chromium logged, as `message (file:line)`. It names the
/// reason a browser died; the stack trace printed after it means nothing to a
/// user.
fn fatal_line(path: &Path) -> Option<String> {
  let text = std::fs::read_to_string(path).ok()?;
  text.lines().rev().find_map(|line| {
    let (prefix, message) = line.trim().split_once("] ")?;
    let (_, location) = prefix.strip_prefix('[')?.split_once(":FATAL:")?;
    let message = message.trim();
    (!message.is_empty()).then(|| format!("{message} ({location})"))
  })
}

/// What the browser said before it exited, for an error message.
fn startup_failure(path: &Path) -> String {
  fatal_line(path).unwrap_or_else(|| tail(path, 6))
}

async fn devtools_ready(port: u16) -> bool {
  let Ok(client) = reqwest::Client::builder()
    .no_proxy()
    .timeout(Duration::from_secs(1))
    .build()
  else {
    return false;
  };
  match client
    .get(format!("http://127.0.0.1:{port}/json/version"))
    .send()
    .await
  {
    Ok(response) if response.status().is_success() => response
      .json::<serde_json::Value>()
      .await
      .ok()
      .and_then(|v| v.get("webSocketDebuggerUrl").cloned())
      .is_some(),
    _ => false,
  }
}

/// The browser process of `target`: a Chromium-named process without
/// `--type=` whose `--user-data-dir` is `target`. Returns its PID and port.
fn scan_for_profile(target: &Path) -> Option<(u32, Option<u16>)> {
  use sysinfo::{ProcessRefreshKind, RefreshKind, UpdateKind};
  let system = crate::proxy_storage::process_table(
    RefreshKind::nothing().with_processes(
      ProcessRefreshKind::nothing()
        .with_cmd(UpdateKind::OnlyIfNotSet)
        .without_tasks(),
    ),
  );
  for (pid, process) in system.processes() {
    let name = process.name().to_string_lossy().to_lowercase();
    if !(name.contains("chrome") || name.contains("chromium") || name.contains("walnut")) {
      continue;
    }
    let mut data_dir = None;
    let mut port = None;
    let mut child = false;
    for arg in process.cmd() {
      let arg = arg.to_string_lossy();
      if arg.starts_with("--type=") {
        child = true;
        break;
      }
      if let Some(dir) = arg.strip_prefix("--user-data-dir=") {
        data_dir = Some(dir.to_string());
      } else if let Some(value) = arg.strip_prefix("--remote-debugging-port=") {
        port = value.parse().ok();
      }
    }
    if child {
      continue;
    }
    if data_dir.is_some_and(|dir| canonical(&dir) == target) {
      return Some((pid.as_u32(), port));
    }
  }
  None
}

fn signal(pid: u32, force: bool) {
  #[cfg(unix)]
  {
    use nix::sys::signal::{kill, Signal};
    let sig = if force {
      Signal::SIGKILL
    } else {
      Signal::SIGTERM
    };
    if let Err(e) = kill(nix::unistd::Pid::from_raw(pid as i32), sig) {
      log::debug!("Walnut signal failed pid={pid} force={force} err=\"{e}\"");
    }
  }
  #[cfg(windows)]
  {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let pid_arg = pid.to_string();
    let mut args = vec!["/PID", pid_arg.as_str(), "/T"];
    if force {
      args.push("/F");
    }
    let _ = std::process::Command::new("taskkill")
      .args(&args)
      .creation_flags(CREATE_NO_WINDOW)
      .stdout(Stdio::null())
      .stderr(Stdio::null())
      .status();
  }
}

async fn wait_for_exit(pid: u32, within: Duration) -> bool {
  let deadline = Instant::now() + within;
  while Instant::now() < deadline {
    if !crate::proxy_storage::is_process_running(pid) {
      return true;
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
  }
  !crate::proxy_storage::is_process_running(pid)
}

impl WalnutManager {
  pub fn instance() -> &'static WalnutManager {
    &WALNUT_MANAGER
  }

  pub async fn find_free_port() -> Result<u16, String> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
      .await
      .map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    drop(listener);
    Ok(port)
  }

  /// Starts the browser and waits until its DevTools endpoint answers, so a
  /// browser that dies at startup (no usable sandbox, broken build) is an
  /// error with the reason it printed instead of a profile stuck "running".
  pub async fn launch(
    &self,
    executable: &Path,
    args: &[String],
    profile_id: &str,
    profile_path: &str,
    cdp_port: u16,
  ) -> Result<WalnutLaunchResult, String> {
    let stderr_path = crate::app_dirs::cache_dir().join(format!("walnut-stderr-{profile_id}.log"));
    let mut command = TokioCommand::new(executable);
    command
      .args(args)
      .stdin(Stdio::null())
      .stdout(Stdio::null());
    match std::fs::File::create(&stderr_path) {
      Ok(file) => {
        command.stderr(Stdio::from(file));
      }
      Err(e) => {
        log::warn!(
          "Walnut stderr log unavailable path={} err=\"{e}\"",
          crate::log_redaction::text(&stderr_path.display().to_string())
        );
        command.stderr(Stdio::null());
      }
    }
    #[cfg(windows)]
    {
      #[allow(unused_imports)]
      use std::os::windows::process::CommandExt;
      const CREATE_NO_WINDOW: u32 = 0x0800_0000;
      command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command
      .spawn()
      .map_err(|e| format!("Failed to start Walnut {}: {e}", executable.display()))?;
    let process_id = child.id();

    let started = Instant::now();
    loop {
      if let Ok(Some(status)) = child.try_wait() {
        let said = startup_failure(&stderr_path);
        return Err(if said.is_empty() {
          format!("Walnut exited during startup ({status})")
        } else {
          format!("Walnut exited during startup ({status}): {said}")
        });
      }
      if devtools_ready(cdp_port).await {
        break;
      }
      if started.elapsed() > STARTUP_TIMEOUT {
        log::warn!(
          "Walnut DevTools not answering after {}s, keeping the process pid={process_id:?}",
          STARTUP_TIMEOUT.as_secs()
        );
        break;
      }
      tokio::time::sleep(Duration::from_millis(250)).await;
    }

    let watched_profile = profile_id.to_string();
    tokio::spawn(async move {
      match child.wait().await {
        Ok(status) if status.success() => {
          log::info!("Walnut exited profile={watched_profile} pid={process_id:?}")
        }
        Ok(status) => log::warn!(
          "Walnut exited abnormally profile={watched_profile} pid={process_id:?} status={status}"
        ),
        Err(e) => log::warn!("Walnut wait failed profile={watched_profile} err=\"{e}\""),
      }
    });

    let id = format!("walnut_{}", process_id.unwrap_or(0));
    self.instances.lock().await.insert(
      id.clone(),
      Instance {
        process_id,
        profile_path: profile_path.to_string(),
        cdp_port: Some(cdp_port),
      },
    );
    Ok(WalnutLaunchResult {
      id,
      process_id,
      profile_path: profile_path.to_string(),
      cdp_port: Some(cdp_port),
    })
  }

  /// Asks the browser to quit (it saves its session), then kills it if it
  /// is still there after [`STOP_GRACE`].
  pub async fn stop(&self, id: &str) -> bool {
    let process_id = self
      .instances
      .lock()
      .await
      .get(id)
      .and_then(|instance| instance.process_id);
    let Some(pid) = process_id else {
      self.instances.lock().await.remove(id);
      return true;
    };
    signal(pid, false);
    let mut stopped = wait_for_exit(pid, STOP_GRACE).await;
    if !stopped {
      log::warn!("Walnut did not quit in time, killing pid={pid}");
      signal(pid, true);
      stopped = wait_for_exit(pid, Duration::from_secs(3)).await;
    }
    if stopped {
      self.instances.lock().await.remove(id);
    }
    stopped
  }

  /// The running browser of a profile directory, also one started before
  /// FreeNut restarted.
  pub async fn find_by_profile(&self, profile_path: &str) -> Option<WalnutLaunchResult> {
    let target = canonical(profile_path);
    {
      let mut instances = self.instances.lock().await;
      instances.retain(|_, instance| {
        instance
          .process_id
          .is_some_and(crate::proxy_storage::is_process_running)
      });
      if let Some((id, instance)) = instances
        .iter()
        .find(|(_, instance)| canonical(&instance.profile_path) == target)
      {
        return Some(WalnutLaunchResult {
          id: id.clone(),
          process_id: instance.process_id,
          profile_path: instance.profile_path.clone(),
          cdp_port: instance.cdp_port,
        });
      }
    }

    let (pid, port) = tokio::task::spawn_blocking(move || scan_for_profile(&target))
      .await
      .ok()
      .flatten()?;
    let id = format!("recovered_walnut_{pid}");
    self.instances.lock().await.insert(
      id.clone(),
      Instance {
        process_id: Some(pid),
        profile_path: profile_path.to_string(),
        cdp_port: port,
      },
    );
    log::info!("Walnut process recovered pid={pid}");
    Some(WalnutLaunchResult {
      id,
      process_id: Some(pid),
      profile_path: profile_path.to_string(),
      cdp_port: port,
    })
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn tail_keeps_the_last_non_empty_lines() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("err.log");
    std::fs::write(&path, "a\n\nb\nc\n\n").unwrap();
    assert_eq!(tail(&path, 2), "b | c");
    assert_eq!(tail(&dir.path().join("missing"), 2), "");
  }

  #[test]
  fn a_fatal_check_is_reported_instead_of_the_stack() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("err.log");
    std::fs::write(
      &path,
      "[1109/225621.590:ERROR:foo.cc:1] not this\r\n\
       [1109/225621.594:FATAL:base\\feature_list.cc:196] Check failed: !feature.\r\n\
       \tchrome!ChromeMain [0x7fff918c15bc+32c]\r\n",
    )
    .unwrap();
    assert_eq!(
      startup_failure(&path),
      "Check failed: !feature. (base\\feature_list.cc:196)"
    );

    std::fs::write(&path, "[1109/1:ERROR:foo.cc:1] no sandbox\nlast\n").unwrap();
    assert_eq!(fatal_line(&path), None);
    assert_eq!(
      startup_failure(&path),
      "[1109/1:ERROR:foo.cc:1] no sandbox | last"
    );
  }

  #[tokio::test]
  async fn a_profile_without_a_browser_is_not_found() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().to_string_lossy().to_string();
    assert!(WalnutManager::instance()
      .find_by_profile(&path)
      .await
      .is_none());
  }
}
