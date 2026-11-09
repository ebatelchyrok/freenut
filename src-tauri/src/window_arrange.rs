//! FreeNut: arrange the windows of several running profiles on the screen
//! (grid, columns or cascade), whatever browser engine they use.
//!
//! On Windows the windows are found by process and moved through Win32, which
//! works for Camoufox and Wayfern alike and needs no browser connection. Other
//! systems fall back to WebDriver BiDi (`browser.setClientWindowState`) for
//! Camoufox.

use crate::freenut_automation::bidi::BidiClient;
use crate::profile::BrowserProfile;
use crate::synchronizer::{layout_fits, layout_windows, WindowLayout, WindowRect};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

#[derive(Debug, Clone, Serialize)]
pub struct ArrangeResult {
  pub placed: usize,
  pub total: usize,
  pub failed: Vec<String>,
}

/// Usable desktop area: origin and size, in the units the mover expects.
#[derive(Debug, Clone, Copy)]
struct Area {
  left: i32,
  top: i32,
  width: u32,
  height: u32,
}

fn shift(rects: Vec<WindowRect>, area: Area) -> Vec<WindowRect> {
  rects
    .into_iter()
    .map(|r| WindowRect {
      left: r.left + area.left,
      top: r.top + area.top,
      ..r
    })
    .collect()
}

/// Arrange the windows of `profiles` in order. `clients` are BiDi sessions
/// that are already open (the synchronizer's); without one a short session is
/// opened when the platform needs it.
pub async fn arrange(
  app: &tauri::AppHandle,
  profiles: &[BrowserProfile],
  layout: WindowLayout,
  clients: &HashMap<String, Arc<BidiClient>>,
) -> Result<ArrangeResult, String> {
  if profiles.is_empty() {
    return Err("No running profiles to arrange".to_string());
  }
  let area = work_area(app).ok_or("Could not read the screen size")?;
  let rects = shift(
    layout_windows(layout, profiles.len(), area.width, area.height),
    area,
  );
  if !layout_fits(&rects) {
    return Err(format!(
      "The screen is too small to place {} windows this way",
      profiles.len()
    ));
  }

  let mut result = ArrangeResult {
    placed: 0,
    total: profiles.len(),
    failed: Vec::new(),
  };
  for (profile, rect) in profiles.iter().zip(rects) {
    match place(profile, rect, clients.get(&profile.id.to_string())).await {
      Ok(()) => result.placed += 1,
      Err(e) => {
        log::warn!("Window placement failed for {}: {e}", profile.name);
        result.failed.push(format!("{}: {e}", profile.name));
      }
    }
  }
  if result.placed == 0 {
    return Err(
      result
        .failed
        .first()
        .cloned()
        .unwrap_or_else(|| "No window could be moved".to_string()),
    );
  }
  Ok(result)
}

#[cfg(target_os = "windows")]
fn work_area(_app: &tauri::AppHandle) -> Option<Area> {
  win::work_area()
}

#[cfg(not(target_os = "windows"))]
fn work_area(app: &tauri::AppHandle) -> Option<Area> {
  let area = crate::wayfern_manager::host_work_area(app)?;
  Some(Area {
    left: area.origin.0,
    top: area.origin.1,
    width: area.size.0,
    height: area.size.1,
  })
}

async fn place(
  profile: &BrowserProfile,
  rect: WindowRect,
  client: Option<&Arc<BidiClient>>,
) -> Result<(), String> {
  #[cfg(target_os = "windows")]
  {
    let _ = client;
    let pid = current_pid(profile).ok_or("The browser is not running")?;
    win::place_process_window(pid, rect)
  }
  #[cfg(not(target_os = "windows"))]
  {
    if profile.browser != "camoufox" {
      return Err("Window arrangement for this browser is available on Windows".to_string());
    }
    match client {
      Some(client) => place_bidi(client, rect).await,
      None => {
        let port = crate::browser_tabs::local_port(profile)
          .await
          .ok_or("The browser is not running")?;
        let client = BidiClient::connect(port, Duration::from_secs(4)).await?;
        let result = place_bidi(&client, rect).await;
        client.end().await;
        result
      }
    }
  }
}

#[cfg(target_os = "windows")]
fn current_pid(profile: &BrowserProfile) -> Option<u32> {
  let fresh = crate::profile::manager::ProfileManager::instance()
    .list_profiles()
    .ok()
    .and_then(|all| all.into_iter().find(|p| p.id == profile.id));
  fresh.and_then(|p| p.process_id).or(profile.process_id)
}

/// Move the first browser window through WebDriver BiDi.
#[allow(dead_code)]
pub async fn place_bidi(client: &BidiClient, rect: WindowRect) -> Result<(), String> {
  let windows = client
    .send_timeout(
      "browser.getClientWindows",
      json!({}),
      Duration::from_secs(5),
    )
    .await?;
  let id = windows
    .get("clientWindows")
    .and_then(Value::as_array)
    .and_then(|list| list.first())
    .and_then(|w| w.get("clientWindow"))
    .and_then(Value::as_str)
    .ok_or("The browser reported no window")?
    .to_string();
  client
    .send_timeout(
      "browser.setClientWindowState",
      json!({
        "clientWindow": id,
        "state": "normal",
        "x": rect.left,
        "y": rect.top,
        "width": rect.width,
        "height": rect.height,
      }),
      Duration::from_secs(5),
    )
    .await
    .map(|_| ())
}

#[cfg(target_os = "windows")]
mod win {
  use super::Area;
  use crate::synchronizer::WindowRect;
  use std::collections::HashSet;
  use windows::core::BOOL;
  use windows::Win32::Foundation::{HWND, LPARAM, RECT};
  use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
  use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetWindow, GetWindowRect, GetWindowTextLengthW,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, IsZoomed, SetWindowPos, ShowWindow,
    SystemParametersInfoW, GW_OWNER, HWND_TOP, SPI_GETWORKAREA, SWP_NOACTIVATE, SW_RESTORE,
    SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
  };

  pub fn work_area() -> Option<Area> {
    let mut rect = RECT::default();
    unsafe {
      SystemParametersInfoW(
        SPI_GETWORKAREA,
        0,
        Some(&mut rect as *mut RECT as *mut core::ffi::c_void),
        SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
      )
      .ok()?;
    }
    let width = (rect.right - rect.left).max(0) as u32;
    let height = (rect.bottom - rect.top).max(0) as u32;
    if width == 0 || height == 0 {
      return None;
    }
    Some(Area {
      left: rect.left,
      top: rect.top,
      width,
      height,
    })
  }

  /// The process and every descendant: a browser's windows may belong to a
  /// child of the process that was started.
  fn process_tree(root: u32) -> HashSet<u32> {
    let system = crate::proxy_storage::process_table(
      sysinfo::RefreshKind::nothing().with_processes(sysinfo::ProcessRefreshKind::nothing()),
    );
    let mut tree: HashSet<u32> = HashSet::from([root]);
    loop {
      let before = tree.len();
      for (pid, process) in system.processes() {
        if let Some(parent) = process.parent() {
          if tree.contains(&parent.as_u32()) {
            tree.insert(pid.as_u32());
          }
        }
      }
      if tree.len() == before {
        break;
      }
    }
    tree
  }

  struct Search {
    pids: HashSet<u32>,
    found: Vec<(isize, i64)>,
  }

  unsafe extern "system" fn visit(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let search = unsafe { &mut *(lparam.0 as *mut Search) };
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    if !search.pids.contains(&pid) {
      return BOOL(1);
    }
    unsafe {
      if !IsWindowVisible(hwnd).as_bool() || GetWindow(hwnd, GW_OWNER).is_ok() {
        return BOOL(1);
      }
      if GetWindowTextLengthW(hwnd) == 0 {
        return BOOL(1);
      }
      let mut class = [0u16; 128];
      let len = GetClassNameW(hwnd, &mut class).max(0) as usize;
      let class = String::from_utf16_lossy(&class[..len]);
      // Firefox/Camoufox: MozillaWindowClass. Chromium/Wayfern: Chrome_WidgetWin_1.
      if class != "MozillaWindowClass" && !class.starts_with("Chrome_WidgetWin") {
        return BOOL(1);
      }
      let mut rect = RECT::default();
      let area = if GetWindowRect(hwnd, &mut rect).is_ok() {
        (rect.right - rect.left) as i64 * (rect.bottom - rect.top) as i64
      } else {
        0
      };
      search.found.push((hwnd.0 as isize, area));
    }
    BOOL(1)
  }

  /// Main (largest visible) browser window of the process tree of `pid`.
  fn main_window(pid: u32) -> Option<HWND> {
    let mut search = Search {
      pids: process_tree(pid),
      found: Vec::new(),
    };
    unsafe {
      let _ = EnumWindows(Some(visit), LPARAM(&mut search as *mut Search as isize));
    }
    search
      .found
      .into_iter()
      .max_by_key(|(_, area)| *area)
      .map(|(raw, _)| HWND(raw as *mut core::ffi::c_void))
  }

  pub fn place_process_window(pid: u32, rect: WindowRect) -> Result<(), String> {
    let hwnd = main_window(pid).ok_or("No browser window found")?;
    unsafe {
      if IsIconic(hwnd).as_bool() || IsZoomed(hwnd).as_bool() {
        let _ = ShowWindow(hwnd, SW_RESTORE);
      }
      // Windows 10/11 windows carry invisible resize borders; grow the
      // window by them so the visible frames meet edge to edge.
      let mut outer = RECT::default();
      let mut frame = RECT::default();
      let (mut dl, mut dt, mut dr, mut db) = (0, 0, 0, 0);
      if GetWindowRect(hwnd, &mut outer).is_ok()
        && DwmGetWindowAttribute(
          hwnd,
          DWMWA_EXTENDED_FRAME_BOUNDS,
          &mut frame as *mut RECT as *mut core::ffi::c_void,
          std::mem::size_of::<RECT>() as u32,
        )
        .is_ok()
      {
        dl = (frame.left - outer.left).clamp(0, 32);
        dt = (frame.top - outer.top).clamp(0, 32);
        dr = (outer.right - frame.right).clamp(0, 32);
        db = (outer.bottom - frame.bottom).clamp(0, 32);
      }
      SetWindowPos(
        hwnd,
        Some(HWND_TOP),
        rect.left - dl,
        rect.top - dt,
        rect.width as i32 + dl + dr,
        rect.height as i32 + dt + db,
        SWP_NOACTIVATE,
      )
      .map_err(|e| format!("Could not move the window: {e}"))
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn shift_moves_every_rect_by_the_origin() {
    let area = Area {
      left: 10,
      top: 20,
      width: 1000,
      height: 800,
    };
    let rects = shift(layout_windows(WindowLayout::Grid, 4, 1000, 800), area);
    assert_eq!(rects[0].left, 10);
    assert_eq!(rects[0].top, 20);
    assert_eq!(rects[3].left, 510);
    assert_eq!(rects[3].top, 420);
  }
}
