//! Scenario recorder: watch a Camoufox window and turn what the person does
//! into scenario steps (navigate, click, type, press key, select, scroll,
//! tabs, waits), ready to edit and replay.
//!
//! Passwords are never stored: typing into a password field records
//! `{{password}}`, to be filled from a variable.

use super::bidi::BidiClient;
use super::capture::{self, Captured, CapturedEvent};
use super::scenario::Step;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::Emitter;
use tokio_util::sync::CancellationToken;

const CHANNEL: &str = "freenut-record";
pub const EVENT_CHANGED: &str = "freenut-recorder-changed";
const MAX_STEPS: usize = 500;
/// A pause longer than this becomes a wait step.
const WAIT_THRESHOLD: Duration = Duration::from_millis(2500);
const MAX_WAIT_MS: u64 = 5000;
/// A page change this soon after an action is that action's doing.
const CAUSED_BY_ACTION: Duration = Duration::from_millis(4000);

#[derive(Debug, Clone, Serialize, Default)]
pub struct RecorderStatus {
  pub active: bool,
  pub profile_id: Option<String>,
  pub profile_name: Option<String>,
  pub step_count: usize,
  pub last_step: Option<String>,
  pub steps: Vec<Value>,
  pub ended_reason: Option<String>,
}

struct Recording {
  profile_id: String,
  profile_name: String,
  client: Arc<BidiClient>,
  cancel: CancellationToken,
  launched_here: bool,
  builder: Builder,
}

static STATE: LazyLock<Mutex<Option<Recording>>> = LazyLock::new(|| Mutex::new(None));
/// What the last recording produced, kept until the next one starts.
static LAST: LazyLock<Mutex<Option<RecorderStatus>>> = LazyLock::new(|| Mutex::new(None));

fn with_state<R>(f: impl FnOnce(&mut Option<Recording>) -> R) -> R {
  let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
  f(&mut guard)
}

fn status_of(rec: &Recording, with_steps: bool) -> RecorderStatus {
  RecorderStatus {
    active: true,
    profile_id: Some(rec.profile_id.clone()),
    profile_name: Some(rec.profile_name.clone()),
    step_count: rec.builder.steps.len() + usize::from(rec.builder.has_pending()),
    last_step: rec.builder.describe_last(),
    steps: if with_steps {
      rec.builder.snapshot()
    } else {
      Vec::new()
    },
    ended_reason: None,
  }
}

pub fn status() -> RecorderStatus {
  with_state(|s| s.as_ref().map(|r| status_of(r, false))).unwrap_or_else(|| {
    LAST
      .lock()
      .ok()
      .and_then(|l| l.clone())
      .map(|mut l| {
        l.steps.clear();
        l
      })
      .unwrap_or_default()
  })
}

pub async fn start(app: tauri::AppHandle, profile_id: String) -> Result<RecorderStatus, String> {
  if with_state(|s| s.is_some()) {
    return Err("A recording is already running. Stop it first.".to_string());
  }
  let profile = crate::profile::manager::ProfileManager::instance()
    .list_profiles()
    .map_err(|e| format!("Failed to list profiles: {e}"))?
    .into_iter()
    .find(|p| p.id.to_string() == profile_id)
    .ok_or("Profile not found")?;
  if !super::supports_scenarios(&profile.browser) {
    return Err("The recorder works with Camoufox and Walnut profiles".to_string());
  }
  if super::mirror::busy_profiles().contains(&profile_id) {
    return Err("This profile is part of a sync session".to_string());
  }

  let (port, launched_here) = match crate::browser_tabs::local_port(&profile).await {
    Some(port) => (port, false),
    None => {
      let port = super::runner::free_port()?;
      crate::team_lock::acquire_team_lock_if_needed(&profile).await?;
      crate::browser_runner::launch_browser_profile_impl(
        app.clone(),
        profile.clone(),
        None,
        crate::browser_runner::LaunchOptions::automation(Some(port), false),
      )
      .await?;
      (port, true)
    }
  };
  let client = Arc::new(
    BidiClient::connect(port, Duration::from_secs(45))
      .await
      .map_err(|e| {
        format!(
          "{e}. If a scenario or an external script is controlling this browser, stop it first."
        )
      })?,
  );
  let events = client.events();
  let tabs: Vec<String> = client
    .top_level_contexts()
    .await
    .unwrap_or_default()
    .into_iter()
    .map(|(c, _)| c)
    .collect();
  if let Err(e) = capture::install(&client, CHANNEL, "record").await {
    client.end().await;
    return Err(format!("Could not watch the window: {e}"));
  }
  let cancel = CancellationToken::new();
  let recording = Recording {
    profile_id: profile_id.clone(),
    profile_name: profile.name.clone(),
    client: client.clone(),
    cancel: cancel.clone(),
    launched_here,
    builder: Builder::new(tabs),
  };
  let status = status_of(&recording, false);
  with_state(|s| *s = Some(recording));
  if let Ok(mut last) = LAST.lock() {
    *last = None;
  }
  tokio::spawn(listen(app.clone(), client, events, cancel));
  let _ = app.emit(EVENT_CHANGED, &status);
  Ok(status)
}

async fn listen(
  app: tauri::AppHandle,
  client: Arc<BidiClient>,
  mut events: tokio::sync::mpsc::UnboundedReceiver<Value>,
  cancel: CancellationToken,
) {
  let mut tick = tokio::time::interval(Duration::from_secs(1));
  loop {
    tokio::select! {
      _ = cancel.cancelled() => return,
      raw = events.recv() => {
        let Some(raw) = raw else { break };
        let Some(event) = capture::parse_event(&raw, CHANNEL) else { continue };
        let status = with_state(|s| {
          let rec = s.as_mut()?;
          rec.builder.push(event, Instant::now());
          Some(status_of(rec, false))
        });
        if let Some(status) = status {
          let _ = app.emit(EVENT_CHANGED, &status);
        }
      }
      _ = tick.tick() => {
        if client.is_closed() {
          break;
        }
      }
    }
  }
  // The window was closed: keep what was recorded.
  finish(&app, "browser-closed").await;
}

async fn finish(app: &tauri::AppHandle, reason: &str) -> Option<RecorderStatus> {
  let rec = with_state(|s| s.take())?;
  rec.cancel.cancel();
  let mut status = status_of(&rec, true);
  status.active = false;
  status.ended_reason = Some(reason.to_string());
  rec.client.end().await;
  let _ = rec.launched_here;
  if let Ok(mut last) = LAST.lock() {
    *last = Some(status.clone());
  }
  let mut event = status.clone();
  event.steps.clear();
  let _ = app.emit(EVENT_CHANGED, &event);
  Some(status)
}

/// Stop recording and return the steps. The browser stays open.
pub async fn stop(app: tauri::AppHandle) -> Result<RecorderStatus, String> {
  if let Some(status) = finish(&app, "stopped").await {
    return Ok(status);
  }
  // Already ended on its own (window closed): hand out what it produced.
  LAST
    .lock()
    .ok()
    .and_then(|mut l| l.take())
    .ok_or_else(|| "No recording is running".to_string())
}

/// Typing in progress into one field.
#[derive(Debug, Clone)]
struct Typing {
  selector: String,
  text: String,
  secret: bool,
  context: String,
}

/// Turns captured events into steps.
struct Builder {
  steps: Vec<Value>,
  typing: Option<Typing>,
  /// A click into a text field, kept back because the type step that usually
  /// follows clicks the field itself.
  field_click: Option<(Value, String)>,
  tabs: Vec<String>,
  current: Option<String>,
  last_event: Option<Instant>,
  last_action: Option<Instant>,
  last_click: Option<(String, Instant)>,
  scroll_pos: HashMap<String, i64>,
  /// Tabs opened by a click (target=_blank) rather than by hand.
  pending_tab_from_action: bool,
}

fn step(value: Value) -> Value {
  let mut value = value;
  if let Some(map) = value.as_object_mut() {
    map.insert("id".to_string(), json!(super::scenario::new_id()));
    map.insert("enabled".to_string(), json!(true));
    map.insert("continue_on_error".to_string(), json!(false));
  }
  value
}

fn short(text: &str) -> String {
  let text: String = text.chars().take(40).collect();
  text.trim().to_string()
}

/// "Shift+Tab", "Enter", "ArrowDown" ... or None for keys the step list does
/// not need.
fn key_combo(key: &str, ctrl: bool, alt: bool, shift: bool, meta: bool) -> Option<String> {
  super::executor::key_value(key)?;
  let mut combo = Vec::new();
  if ctrl {
    combo.push("Control".to_string());
  }
  if alt {
    combo.push("Alt".to_string());
  }
  if shift && key.chars().count() > 1 {
    combo.push("Shift".to_string());
  }
  if meta {
    combo.push("Meta".to_string());
  }
  combo.push(if key == " " {
    "Space".to_string()
  } else {
    key.to_string()
  });
  Some(combo.join("+"))
}

impl Builder {
  fn new(tabs: Vec<String>) -> Self {
    let current = tabs.first().cloned();
    Self {
      steps: Vec::new(),
      typing: None,
      field_click: None,
      tabs,
      current,
      last_event: None,
      last_action: None,
      last_click: None,
      scroll_pos: HashMap::new(),
      pending_tab_from_action: false,
    }
  }

  fn has_pending(&self) -> bool {
    self.typing.is_some() || self.field_click.is_some()
  }

  fn snapshot(&self) -> Vec<Value> {
    let mut copy = Self {
      steps: self.steps.clone(),
      typing: self.typing.clone(),
      field_click: self.field_click.clone(),
      tabs: Vec::new(),
      current: None,
      last_event: None,
      last_action: None,
      last_click: None,
      scroll_pos: HashMap::new(),
      pending_tab_from_action: false,
    };
    copy.flush();
    copy
      .steps
      .into_iter()
      .filter(|v| serde_json::from_value::<Step>(v.clone()).is_ok())
      .collect()
  }

  fn describe_last(&self) -> Option<String> {
    if let Some(t) = &self.typing {
      return Some(format!(
        "type: {}",
        if t.secret {
          "••••".to_string()
        } else {
          short(&t.text)
        }
      ));
    }
    let last = self.steps.last()?;
    let kind = last.get("type").and_then(Value::as_str).unwrap_or("");
    let detail = last
      .get("label")
      .and_then(Value::as_str)
      .or_else(|| last.get("url").and_then(Value::as_str))
      .or_else(|| last.get("key").and_then(Value::as_str))
      .or_else(|| last.get("selector").and_then(Value::as_str))
      .unwrap_or("");
    Some(format!("{kind}: {}", short(detail)))
  }

  fn add(&mut self, value: Value) {
    if self.steps.len() < MAX_STEPS {
      self.steps.push(step(value));
    }
  }

  fn flush_typing(&mut self) {
    if let Some(t) = self.typing.take() {
      self.field_click = None;
      let text = if t.secret {
        "{{password}}".to_string()
      } else {
        t.text
      };
      let mut value = json!({
        "type": "type",
        "selector": t.selector,
        "text": text,
        "clear": true,
        "human": true,
      });
      if t.secret {
        value["label"] = json!("Password: set the \"password\" variable");
      }
      self.add(value);
    }
  }

  fn flush_click(&mut self) {
    if let Some((value, _)) = self.field_click.take() {
      self.add(value);
    }
  }

  fn flush(&mut self) {
    self.flush_typing();
    self.flush_click();
  }

  fn switch_to(&mut self, context: &str) {
    if self.current.as_deref() == Some(context) {
      return;
    }
    if !self.tabs.iter().any(|t| t == context) {
      self.tabs.push(context.to_string());
    }
    let index = self.tabs.iter().position(|t| t == context).unwrap_or(0);
    self.flush();
    self.add(json!({ "type": "switch_tab", "index": index }));
    self.current = Some(context.to_string());
  }

  fn push(&mut self, event: CapturedEvent, now: Instant) {
    let gap = self
      .last_event
      .map(|at| now.saturating_duration_since(at))
      .unwrap_or_default();
    let is_input = matches!(event.event, Captured::Input { .. } | Captured::Key { .. });
    if gap >= WAIT_THRESHOLD && !self.steps.is_empty() && !is_input {
      self.flush();
      let ms = (gap.as_millis() as u64).min(MAX_WAIT_MS) / 100 * 100;
      self.add(json!({ "type": "wait", "ms": ms }));
    }
    self.last_event = Some(now);
    let recent_action = self
      .last_action
      .is_some_and(|at| now.saturating_duration_since(at) < CAUSED_BY_ACTION);

    match event.event {
      Captured::TabOpened => {
        if !self.tabs.contains(&event.context) {
          self.tabs.push(event.context.clone());
        }
        if recent_action {
          // The click that opened it replays the opening; switch on first use.
          self.pending_tab_from_action = true;
        } else {
          self.flush();
          self.add(json!({ "type": "new_tab" }));
          self.current = Some(event.context.clone());
        }
      }
      Captured::TabClosed => {
        let was_current = self.current.as_deref() == Some(event.context.as_str());
        self.tabs.retain(|t| *t != event.context);
        if was_current {
          self.flush();
          self.add(json!({ "type": "close_tab" }));
          self.current = None;
        }
      }
      Captured::Nav { url } => {
        if !(url.starts_with("http://") || url.starts_with("https://") || url.starts_with("file:"))
        {
          return;
        }
        if self.current.as_deref() != Some(event.context.as_str()) {
          if self.pending_tab_from_action {
            self.pending_tab_from_action = false;
            self.switch_to(&event.context);
            return;
          }
          self.switch_to(&event.context);
        }
        // A tab opened by hand gets its address on the new-tab step.
        if let Some(last) = self.steps.last_mut() {
          if last.get("type").and_then(Value::as_str) == Some("new_tab")
            && last.get("url").is_none()
          {
            last["url"] = json!(url);
            return;
          }
        }
        if recent_action {
          return;
        }
        self.flush();
        self.add(json!({ "type": "navigate", "url": url }));
      }
      Captured::Click {
        sel, text, field, ..
      } => {
        self.switch_to(&event.context);
        self.last_action = Some(now);
        if sel.is_empty() {
          return;
        }
        // Second click on the same element: a double click.
        if let Some((last_sel, at)) = &self.last_click {
          if *last_sel == sel && now.saturating_duration_since(*at) < Duration::from_millis(450) {
            if let Some(last) = self.steps.last_mut() {
              if last.get("type").and_then(Value::as_str) == Some("click")
                && last.get("selector").and_then(Value::as_str) == Some(sel.as_str())
              {
                last["double"] = json!(true);
                self.last_click = None;
                return;
              }
            }
          }
        }
        self.last_click = Some((sel.clone(), now));
        if self.typing.as_ref().is_some_and(|t| t.selector == sel) {
          return;
        }
        self.flush();
        let mut value = json!({ "type": "click", "selector": sel });
        let label = short(&text);
        if !label.is_empty() {
          value["label"] = json!(format!("Click \u{201c}{label}\u{201d}"));
        }
        if field {
          self.field_click = Some((value, sel));
        } else {
          self.add(value);
        }
      }
      Captured::Input { sel, value, secret } => {
        self.switch_to(&event.context);
        self.last_action = Some(now);
        match &mut self.typing {
          Some(t) if t.selector == sel && t.context == event.context => {
            t.text = value;
          }
          _ => {
            self.flush_typing();
            // The type step clicks the field itself.
            if self
              .field_click
              .as_ref()
              .is_some_and(|(_, clicked)| *clicked == sel)
            {
              self.field_click = None;
            }
            self.flush_click();
            self.typing = Some(Typing {
              selector: sel,
              text: value,
              secret,
              context: event.context.clone(),
            });
          }
        }
      }
      Captured::Key {
        key,
        ctrl,
        alt,
        shift,
        meta,
        field,
        ..
      } => {
        let printable = key.chars().count() == 1;
        if field {
          // Characters, deletes, caret moves and shortcuts arrive as input.
          let ignored = (printable && !alt)
            || ctrl
            || meta
            || matches!(
              key.as_str(),
              "Backspace" | "Delete" | "ArrowLeft" | "ArrowRight" | "Home" | "End"
            );
          if ignored {
            return;
          }
        } else if ctrl || meta {
          return;
        }
        if key == "Enter" && !ctrl && !alt && !shift && !meta {
          if let Some(t) = self.typing.take() {
            self.typing = Some(t);
            self.flush_typing();
            if let Some(last) = self.steps.last_mut() {
              last["press_enter"] = json!(true);
            }
            self.last_action = Some(now);
            return;
          }
        }
        let Some(combo) = key_combo(&key, ctrl, alt, shift, meta) else {
          return;
        };
        self.switch_to(&event.context);
        self.last_action = Some(now);
        self.flush();
        // Repeated presses fold into one step.
        if let Some(last) = self.steps.last_mut() {
          if last.get("type").and_then(Value::as_str) == Some("press_key")
            && last.get("key").and_then(Value::as_str) == Some(combo.as_str())
          {
            let times = last.get("times").and_then(Value::as_u64).unwrap_or(1) + 1;
            last["times"] = json!(times);
            return;
          }
        }
        self.add(json!({ "type": "press_key", "key": combo }));
      }
      Captured::Select { sel, value } => {
        self.switch_to(&event.context);
        self.last_action = Some(now);
        self.flush();
        self.add(json!({ "type": "select_option", "selector": sel, "value": value }));
      }
      Captured::Scroll { sel, px, .. } => {
        if !sel.is_empty() {
          return;
        }
        let previous = self
          .scroll_pos
          .insert(event.context.clone(), px)
          .unwrap_or(0);
        let delta = px - previous;
        if delta.abs() < 80 {
          return;
        }
        self.switch_to(&event.context);
        self.flush();
        if let Some(last) = self.steps.last_mut() {
          if last.get("type").and_then(Value::as_str) == Some("scroll")
            && last.get("selector").is_none()
          {
            let total = last.get("pixels").and_then(Value::as_i64).unwrap_or(0) + delta;
            last["pixels"] = json!(total);
            return;
          }
        }
        self.add(json!({ "type": "scroll", "pixels": delta }));
      }
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn ev(context: &str, event: Captured) -> CapturedEvent {
    CapturedEvent {
      context: context.to_string(),
      event,
    }
  }

  fn kinds(b: &Builder) -> Vec<String> {
    b.snapshot()
      .iter()
      .map(|s| s["type"].as_str().unwrap().to_string())
      .collect()
  }

  #[test]
  fn records_a_login_flow() {
    let mut b = Builder::new(vec!["t1".into()]);
    let t0 = Instant::now();
    b.push(
      ev(
        "t1",
        Captured::Nav {
          url: "https://example.com/login".into(),
        },
      ),
      t0,
    );
    b.push(
      ev(
        "t1",
        Captured::Click {
          sel: "#user".into(),
          rx: 0.5,
          ry: 0.5,
          vx: 0.1,
          vy: 0.1,
          text: String::new(),
          field: true,
        },
      ),
      t0 + Duration::from_millis(500),
    );
    for (i, v) in ["a", "al", "ali"].iter().enumerate() {
      b.push(
        ev(
          "t1",
          Captured::Input {
            sel: "#user".into(),
            value: v.to_string(),
            secret: false,
          },
        ),
        t0 + Duration::from_millis(600 + i as u64 * 100),
      );
    }
    b.push(
      ev(
        "t1",
        Captured::Input {
          sel: "#pass".into(),
          value: "hunter2".into(),
          secret: true,
        },
      ),
      t0 + Duration::from_millis(1200),
    );
    b.push(
      ev(
        "t1",
        Captured::Key {
          key: "Enter".into(),
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          field: true,
          sel: "#pass".into(),
        },
      ),
      t0 + Duration::from_millis(1300),
    );
    b.push(
      ev(
        "t1",
        Captured::Nav {
          url: "https://example.com/home".into(),
        },
      ),
      t0 + Duration::from_millis(2000),
    );
    let steps = b.snapshot();
    assert_eq!(kinds(&b), vec!["navigate", "type", "type"]);
    assert_eq!(steps[1]["text"], "ali");
    assert_eq!(steps[2]["text"], "{{password}}");
    assert_eq!(steps[2]["press_enter"], true);
    assert!(!serde_json::to_string(&steps).unwrap().contains("hunter2"));
  }

  #[test]
  fn tabs_waits_keys_and_scrolls() {
    let mut b = Builder::new(vec!["t1".into()]);
    let t0 = Instant::now();
    b.push(
      ev(
        "t1",
        Captured::Nav {
          url: "https://a.com/".into(),
        },
      ),
      t0,
    );
    b.push(
      ev(
        "t1",
        Captured::Click {
          sel: "a.more".into(),
          rx: 0.5,
          ry: 0.5,
          vx: 0.0,
          vy: 0.0,
          text: "More".into(),
          field: false,
        },
      ),
      t0 + Duration::from_secs(5),
    );
    b.push(
      ev("t2", Captured::TabOpened),
      t0 + Duration::from_millis(5100),
    );
    b.push(
      ev(
        "t2",
        Captured::Nav {
          url: "https://a.com/more".into(),
        },
      ),
      t0 + Duration::from_millis(5400),
    );
    for i in 0..3 {
      b.push(
        ev(
          "t2",
          Captured::Key {
            key: "Tab".into(),
            ctrl: false,
            alt: false,
            shift: false,
            meta: false,
            field: false,
            sel: String::new(),
          },
        ),
        t0 + Duration::from_millis(5500 + i * 50),
      );
    }
    b.push(
      ev(
        "t2",
        Captured::Scroll {
          sel: String::new(),
          x: 0.0,
          y: 0.5,
          px: 600,
        },
      ),
      t0 + Duration::from_millis(6000),
    );
    b.push(
      ev(
        "t2",
        Captured::Scroll {
          sel: String::new(),
          x: 0.0,
          y: 0.8,
          px: 900,
        },
      ),
      t0 + Duration::from_millis(6200),
    );
    let steps = b.snapshot();
    assert_eq!(
      kinds(&b),
      vec![
        "navigate",
        "wait",
        "click",
        "switch_tab",
        "press_key",
        "scroll"
      ]
    );
    assert_eq!(steps[1]["ms"], 5000);
    assert_eq!(steps[3]["index"], 1);
    assert_eq!(steps[4]["times"], 3);
    assert_eq!(steps[5]["pixels"], 900);
  }

  #[test]
  fn double_click_merges() {
    let mut b = Builder::new(vec!["t1".into()]);
    let t0 = Instant::now();
    let click = || Captured::Click {
      sel: "#x".into(),
      rx: 0.5,
      ry: 0.5,
      vx: 0.0,
      vy: 0.0,
      text: String::new(),
      field: false,
    };
    b.push(ev("t1", click()), t0);
    b.push(ev("t1", click()), t0 + Duration::from_millis(200));
    let steps = b.snapshot();
    assert_eq!(steps.len(), 1);
    assert_eq!(steps[0]["double"], true);
  }
}
