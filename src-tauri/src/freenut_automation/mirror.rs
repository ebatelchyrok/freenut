//! Synchronizer for Camoufox: what a person does in the leader window is
//! repeated in every follower window, over WebDriver BiDi.
//!
//! Upstream ships its synchronizer for Wayfern only (it relies on a private
//! Chromium input-capture API). This one uses the shared capture script
//! (`capture.rs`) on the leader and replays each action in the followers as
//! trusted input (`input.performActions`), locating the clicked element by
//! selector first so different window sizes still hit the same control.
//!
//! It speaks the same session API and events as the upstream synchronizer,
//! so the existing panel, badges and dialogs work unchanged.

use super::bidi::{remote_to_json, BidiClient};
use super::capture::{self, Captured, CapturedEvent};
use crate::profile::BrowserProfile;
use crate::synchronizer::{SyncFollowerState, SyncSessionInfo, WindowLayout};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::Emitter;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

const CHANNEL: &str = "freenut-sync";
const REPLAY_SANDBOX: &str = "freenut-replay";
/// How long a follower may take to follow a leader navigation on its own
/// (a mirrored link click) before it is sent to the URL directly.
const NAV_GRACE: Duration = Duration::from_millis(5000);
/// How long to wait for a follower to open its own tab after the leader did.
const TAB_GRACE: Duration = Duration::from_millis(1500);

enum Cmd {
  /// Leader tabs present when the session starts, in order.
  Bind(Vec<String>),
  Event(CapturedEvent),
}

struct Follower {
  profile_id: String,
  profile_name: String,
  failed_at_url: Option<String>,
  held: bool,
  tx: mpsc::UnboundedSender<Cmd>,
  client: Arc<BidiClient>,
}

struct Session {
  leader_id: String,
  leader_name: String,
  paused: bool,
  leader: Arc<BidiClient>,
  followers: Vec<Follower>,
  cancel: CancellationToken,
}

impl Session {
  fn info(&self, id: &str) -> SyncSessionInfo {
    SyncSessionInfo {
      id: id.to_string(),
      leader_profile_id: self.leader_id.clone(),
      leader_profile_name: self.leader_name.clone(),
      followers: self
        .followers
        .iter()
        .map(|f| SyncFollowerState {
          profile_id: f.profile_id.clone(),
          profile_name: f.profile_name.clone(),
          failed_at_url: f.failed_at_url.clone(),
          held: f.held,
        })
        .collect(),
      paused: self.paused,
    }
  }
}

static SESSIONS: LazyLock<Mutex<HashMap<String, Session>>> =
  LazyLock::new(|| Mutex::new(HashMap::new()));

fn with_sessions<R>(f: impl FnOnce(&mut HashMap<String, Session>) -> R) -> R {
  let mut guard = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
  f(&mut guard)
}

fn emit_changed(app: &tauri::AppHandle, session_id: &str) {
  if let Some(info) = with_sessions(|s| s.get(session_id).map(|s| s.info(session_id))) {
    let _ = app.emit("sync-session-changed", &info);
  }
}

/// True when `session_id` is a Camoufox synchronizer session.
pub fn owns(session_id: &str) -> bool {
  with_sessions(|s| s.contains_key(session_id))
}

pub fn sessions() -> Vec<SyncSessionInfo> {
  with_sessions(|s| s.iter().map(|(id, s)| s.info(id)).collect())
}

/// Profiles taking part in any Camoufox synchronizer session.
pub fn busy_profiles() -> HashSet<String> {
  with_sessions(|s| {
    s.values()
      .flat_map(|s| {
        std::iter::once(s.leader_id.clone()).chain(s.followers.iter().map(|f| f.profile_id.clone()))
      })
      .collect()
  })
}

async fn connect_profile(
  app: &tauri::AppHandle,
  profile: &BrowserProfile,
) -> Result<Arc<BidiClient>, String> {
  let port = match crate::browser_tabs::local_port(profile).await {
    Some(port) => port,
    None => {
      let port = super::runner::free_port()?;
      crate::team_lock::acquire_team_lock_if_needed(profile).await?;
      crate::browser_runner::launch_browser_profile_impl(
        app.clone(),
        profile.clone(),
        None,
        crate::browser_runner::LaunchOptions::automation(Some(port), false),
      )
      .await
      .map_err(|e| format!("{}: {e}", profile.name))?;
      port
    }
  };
  BidiClient::connect(port, Duration::from_secs(45))
    .await
    .map(Arc::new)
    .map_err(|e| {
      format!(
        "{}: {e}. If a scenario or an external script is controlling this browser, stop it first.",
        profile.name
      )
    })
}

pub async fn start(
  app: tauri::AppHandle,
  leader_id: String,
  follower_ids: Vec<String>,
) -> Result<SyncSessionInfo, String> {
  let profiles = crate::profile::manager::ProfileManager::instance()
    .list_profiles()
    .map_err(|e| format!("Failed to list profiles: {e}"))?;
  let leader = profiles
    .iter()
    .find(|p| p.id.to_string() == leader_id)
    .cloned()
    .ok_or("Leader profile not found")?;
  if !super::supports_scenarios(&leader.browser) {
    return Err("This synchronizer drives Camoufox and Walnut profiles".to_string());
  }
  let mut followers: Vec<BrowserProfile> = Vec::new();
  for id in &follower_ids {
    if *id == leader_id || followers.iter().any(|f| f.id.to_string() == *id) {
      continue;
    }
    let profile = profiles
      .iter()
      .find(|p| p.id.to_string() == *id)
      .cloned()
      .ok_or_else(|| format!("Follower profile '{id}' not found"))?;
    if profile.browser != leader.browser {
      return Err(format!(
        "Profile '{}' uses another browser than the leader. Leader and followers must use the same browser.",
        profile.name
      ));
    }
    followers.push(profile);
  }
  if followers.is_empty() {
    return Err("Select at least one follower profile".to_string());
  }
  let busy = busy_profiles();
  for p in std::iter::once(&leader).chain(followers.iter()) {
    if busy.contains(&p.id.to_string()) {
      return Err(format!(
        "Profile '{}' is already part of another sync session.",
        p.name
      ));
    }
  }

  // Leader first so its window ends up in front.
  let leader_client = connect_profile(&app, &leader).await?;
  let results =
    futures_util::future::join_all(followers.iter().map(|p| connect_profile(&app, p))).await;
  let mut follower_clients = Vec::new();
  let mut first_error = None;
  for result in results {
    match result {
      Ok(client) => follower_clients.push(client),
      Err(e) => {
        first_error.get_or_insert(e);
      }
    }
  }
  if let Some(error) = first_error {
    leader_client.end().await;
    for client in &follower_clients {
      client.end().await;
    }
    return Err(error);
  }

  let session_id = uuid::Uuid::new_v4().to_string();
  let cancel = CancellationToken::new();
  let leader_events = leader_client.events();
  let leader_tabs: Vec<String> = leader_client
    .top_level_contexts()
    .await
    .unwrap_or_default()
    .into_iter()
    .map(|(context, _)| context)
    .collect();

  let mut entries = Vec::new();
  for (profile, client) in followers.iter().zip(follower_clients) {
    let (tx, rx) = mpsc::unbounded_channel();
    let events = client.events();
    let _ = client
      .subscribe(&[
        "browsingContext.contextCreated",
        "browsingContext.contextDestroyed",
      ])
      .await;
    let _ = tx.send(Cmd::Bind(leader_tabs.clone()));
    let worker = Worker {
      app: app.clone(),
      session_id: session_id.clone(),
      profile_id: profile.id.to_string(),
      client: client.clone(),
      events,
      map: HashMap::new(),
      spare: Vec::new(),
      ours: HashSet::new(),
      leader_url: HashMap::new(),
      active: None,
      focused: None,
    };
    tokio::spawn(worker.run(rx, cancel.child_token()));
    entries.push(Follower {
      profile_id: profile.id.to_string(),
      profile_name: profile.name.clone(),
      failed_at_url: None,
      held: false,
      tx,
      client,
    });
  }

  if let Err(e) = capture::install(&leader_client, CHANNEL, "sync").await {
    cancel.cancel();
    leader_client.end().await;
    for f in &entries {
      f.client.end().await;
    }
    return Err(format!("Could not watch the leader window: {e}"));
  }

  let session = Session {
    leader_id: leader.id.to_string(),
    leader_name: leader.name.clone(),
    paused: false,
    leader: leader_client.clone(),
    followers: entries,
    cancel: cancel.clone(),
  };
  let info = session.info(&session_id);
  with_sessions(|s| s.insert(session_id.clone(), session));
  tokio::spawn(leader_loop(
    app.clone(),
    session_id.clone(),
    leader_client,
    leader_events,
    cancel,
  ));
  let _ = app.emit("sync-session-changed", &info);
  log::info!(
    "Camoufox synchronizer started: leader={} followers={}",
    leader.name,
    info.followers.len()
  );
  Ok(info)
}

async fn leader_loop(
  app: tauri::AppHandle,
  session_id: String,
  leader: Arc<BidiClient>,
  mut events: mpsc::UnboundedReceiver<Value>,
  cancel: CancellationToken,
) {
  let mut tick = tokio::time::interval(Duration::from_secs(1));
  loop {
    tokio::select! {
      _ = cancel.cancelled() => return,
      raw = events.recv() => {
        let Some(raw) = raw else { break };
        let Some(event) = capture::parse_event(&raw, CHANNEL) else { continue };
        with_sessions(|sessions| {
          if let Some(session) = sessions.get(&session_id) {
            if session.paused {
              return;
            }
            for follower in session.followers.iter().filter(|f| !f.held) {
              let _ = follower.tx.send(Cmd::Event(event.clone()));
            }
          }
        });
      }
      _ = tick.tick() => {
        if leader.is_closed() {
          break;
        }
      }
    }
  }
  // The leader window went away: the session is over.
  log::info!("Camoufox synchronizer leader closed, ending the session");
  end_session(&app, &session_id, false).await;
}

/// Remove the session, release every browser connection and optionally close
/// the browsers.
async fn end_session(app: &tauri::AppHandle, session_id: &str, close_browsers: bool) -> bool {
  let Some(session) = with_sessions(|s| s.remove(session_id)) else {
    return false;
  };
  session.cancel.cancel();
  let mut clients = vec![(session.leader_id.clone(), session.leader.clone())];
  clients.extend(
    session
      .followers
      .iter()
      .map(|f| (f.profile_id.clone(), f.client.clone())),
  );
  for (profile_id, client) in clients {
    client.end().await;
    if close_browsers {
      kill_profile(app, &profile_id).await;
    }
  }
  let _ = app.emit("sync-session-ended", session_id);
  true
}

async fn kill_profile(app: &tauri::AppHandle, profile_id: &str) {
  let profile = crate::profile::manager::ProfileManager::instance()
    .list_profiles()
    .ok()
    .and_then(|all| all.into_iter().find(|p| p.id.to_string() == profile_id));
  if let Some(profile) = profile {
    let _ = crate::browser_runner::kill_browser_profile(app.clone(), profile).await;
  }
}

pub async fn stop(app: tauri::AppHandle, session_id: &str) -> Result<(), String> {
  if end_session(&app, session_id, true).await {
    Ok(())
  } else {
    Err("Session not found".to_string())
  }
}

pub async fn remove_follower(
  app: tauri::AppHandle,
  session_id: &str,
  follower_id: &str,
) -> Result<(), String> {
  let removed = with_sessions(|s| {
    let session = s.get_mut(session_id)?;
    let index = session
      .followers
      .iter()
      .position(|f| f.profile_id == follower_id)?;
    Some(session.followers.remove(index))
  })
  .ok_or("Session not found")?;
  removed.client.end().await;
  kill_profile(&app, follower_id).await;
  emit_changed(&app, session_id);
  Ok(())
}

pub fn set_paused(
  app: &tauri::AppHandle,
  session_id: &str,
  paused: bool,
) -> Result<SyncSessionInfo, String> {
  with_sessions(|s| {
    s.get_mut(session_id).map(|session| {
      session.paused = paused;
    })
  })
  .ok_or_else(|| json!({ "code": "SYNC_SESSION_NOT_FOUND" }).to_string())?;
  emit_changed(app, session_id);
  info(session_id)
}

pub fn set_follower_held(
  app: &tauri::AppHandle,
  session_id: &str,
  follower_id: &str,
  held: bool,
) -> Result<SyncSessionInfo, String> {
  let found = with_sessions(|s| {
    let session = s.get_mut(session_id)?;
    let follower = session
      .followers
      .iter_mut()
      .find(|f| f.profile_id == follower_id)?;
    follower.held = held;
    Some(())
  });
  if found.is_none() {
    return Err(json!({ "code": "SYNC_FOLLOWER_NOT_FOUND" }).to_string());
  }
  emit_changed(app, session_id);
  info(session_id)
}

fn info(session_id: &str) -> Result<SyncSessionInfo, String> {
  with_sessions(|s| s.get(session_id).map(|s| s.info(session_id)))
    .ok_or_else(|| json!({ "code": "SYNC_SESSION_NOT_FOUND" }).to_string())
}

pub async fn arrange(
  app: tauri::AppHandle,
  session_id: &str,
  layout: WindowLayout,
) -> Result<SyncSessionInfo, String> {
  let (ids, clients) = with_sessions(|s| {
    s.get(session_id).map(|session| {
      let mut ids = vec![session.leader_id.clone()];
      let mut clients = HashMap::new();
      clients.insert(session.leader_id.clone(), session.leader.clone());
      for f in &session.followers {
        ids.push(f.profile_id.clone());
        clients.insert(f.profile_id.clone(), f.client.clone());
      }
      (ids, clients)
    })
  })
  .ok_or_else(|| json!({ "code": "SYNC_SESSION_NOT_FOUND" }).to_string())?;
  let all = crate::profile::manager::ProfileManager::instance()
    .list_profiles()
    .map_err(|e| e.to_string())?;
  let profiles: Vec<BrowserProfile> = ids
    .iter()
    .filter_map(|id| all.iter().find(|p| p.id.to_string() == *id).cloned())
    .collect();
  crate::window_arrange::arrange(&app, &profiles, layout, &clients)
    .await
    .map_err(|e| {
      log::warn!("Synchronizer arrange failed: {e}");
      json!({ "code": "SYNC_ARRANGE_FAILED" }).to_string()
    })?;
  info(session_id)
}

/// Replays the leader's actions in one follower, in order.
struct Worker {
  app: tauri::AppHandle,
  session_id: String,
  profile_id: String,
  client: Arc<BidiClient>,
  events: mpsc::UnboundedReceiver<Value>,
  /// Leader tab -> follower tab.
  map: HashMap<String, String>,
  /// Tabs the follower opened by itself that no leader tab claimed yet.
  spare: Vec<(String, Instant)>,
  /// Tabs opened here on behalf of the leader.
  ours: HashSet<String>,
  leader_url: HashMap<String, String>,
  active: Option<String>,
  focused: Option<(String, String)>,
}

const LOCATE_JS: &str = r#"(sel, rx, ry, vx, vy) => {
  let el = null;
  try { el = sel ? document.querySelector(sel) : null; } catch (e) {}
  const w = innerWidth, h = innerHeight;
  if (el) {
    let r = el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > h || r.right < 0 || r.left > w || r.top < 0 || r.bottom > h) {
      try { el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }); } catch (e) { el.scrollIntoView(); }
      r = el.getBoundingClientRect();
    }
    if (r.width > 0 && r.height > 0) {
      return JSON.stringify({ x: r.left + r.width * Math.min(Math.max(rx, 0.05), 0.95), y: r.top + r.height * Math.min(Math.max(ry, 0.05), 0.95), w, h, found: true });
    }
  }
  return JSON.stringify({ x: vx * w, y: vy * h, w, h, found: false });
}"#;

const FOCUS_JS: &str = r#"(sel) => {
  let el = null;
  try { el = document.querySelector(sel); } catch (e) {}
  if (el && document.activeElement !== el && el.focus) el.focus();
  return "";
}"#;

const SCROLL_JS: &str = r#"(sel, x, y) => {
  let node = null;
  if (sel) { try { node = document.querySelector(sel); } catch (e) {} }
  if (node) {
    node.scrollTo(x * (node.scrollWidth - node.clientWidth), y * (node.scrollHeight - node.clientHeight));
  } else if (!sel) {
    const root = document.scrollingElement || document.documentElement;
    window.scrollTo(x * (root.scrollWidth - innerWidth), y * (root.scrollHeight - innerHeight));
  }
  return "";
}"#;

const SELECT_JS: &str = r#"(sel, value) => {
  let el = null;
  try { el = document.querySelector(sel); } catch (e) {}
  if (!el) return "missing";
  if (el.value !== value) {
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return "";
}"#;

fn same_page(a: &str, b: &str) -> bool {
  let strip = |u: &str| -> String {
    let u = u.split('#').next().unwrap_or(u);
    let u = u.split('?').next().unwrap_or(u);
    u.trim_end_matches('/').to_ascii_lowercase()
  };
  strip(a) == strip(b)
}

/// BiDi key values for one captured key press, modifiers first.
fn key_actions(key: &str, ctrl: bool, alt: bool, shift: bool, meta: bool) -> Option<Vec<Value>> {
  let value = super::executor::key_value(key)?;
  let printable = key.chars().count() == 1;
  let mut modifiers = Vec::new();
  if ctrl {
    modifiers.push("\u{E009}");
  }
  if alt {
    modifiers.push("\u{E00A}");
  }
  // A printable key already carries its shifted form ("A", "!").
  if shift && !printable {
    modifiers.push("\u{E008}");
  }
  if meta {
    modifiers.push("\u{E03D}");
  }
  let mut actions = Vec::new();
  for m in &modifiers {
    actions.push(json!({ "type": "keyDown", "value": m }));
  }
  actions.push(json!({ "type": "keyDown", "value": value }));
  actions.push(json!({ "type": "keyUp", "value": value }));
  for m in modifiers.iter().rev() {
    actions.push(json!({ "type": "keyUp", "value": m }));
  }
  Some(actions)
}

impl Worker {
  async fn run(mut self, mut rx: mpsc::UnboundedReceiver<Cmd>, cancel: CancellationToken) {
    let mut tick = tokio::time::interval(Duration::from_secs(1));
    loop {
      tokio::select! {
        _ = cancel.cancelled() => return,
        cmd = rx.recv() => {
          let Some(cmd) = cmd else { return };
          self.drain_events();
          match cmd {
            Cmd::Bind(leader_tabs) => self.bind(leader_tabs).await,
            Cmd::Event(event) => self.replay(event).await,
          }
        }
        raw = self.events.recv() => {
          if let Some(raw) = raw {
            self.on_follower_event(&raw);
          }
        }
        _ = tick.tick() => {
          if self.client.is_closed() {
            break;
          }
        }
      }
    }
    // The follower window was closed by hand: drop it from the session.
    let removed = with_sessions(|s| {
      s.get_mut(&self.session_id).map(|session| {
        session
          .followers
          .retain(|f| f.profile_id != self.profile_id);
      })
    });
    if removed.is_some() {
      emit_changed(&self.app, &self.session_id);
    }
  }

  fn drain_events(&mut self) {
    while let Ok(raw) = self.events.try_recv() {
      self.on_follower_event(&raw);
    }
  }

  fn on_follower_event(&mut self, raw: &Value) {
    let method = raw.get("method").and_then(Value::as_str).unwrap_or("");
    let params = raw.get("params").cloned().unwrap_or(Value::Null);
    if params.get("parent").is_some_and(|p| !p.is_null()) {
      return;
    }
    let Some(context) = params.get("context").and_then(Value::as_str) else {
      return;
    };
    match method {
      "browsingContext.contextCreated" => {
        if !self.ours.contains(context) && !self.map.values().any(|c| c == context) {
          self.spare.push((context.to_string(), Instant::now()));
        }
      }
      "browsingContext.contextDestroyed" => {
        self.spare.retain(|(c, _)| c != context);
        self.ours.remove(context);
        self.map.retain(|_, c| c != context);
        if self.active.as_deref() == Some(context) {
          self.active = None;
        }
      }
      _ => {}
    }
  }

  async fn bind(&mut self, leader_tabs: Vec<String>) {
    let own = self.client.top_level_contexts().await.unwrap_or_default();
    for (leader, (follower, _)) in leader_tabs.into_iter().zip(own) {
      self.map.insert(leader, follower);
    }
  }

  /// The follower tab for a leader tab, opening one when needed.
  async fn tab_for(&mut self, leader_ctx: &str, wait_for_own: bool) -> Result<String, String> {
    if let Some(ctx) = self.map.get(leader_ctx) {
      return Ok(ctx.clone());
    }
    // A mirrored click on a target=_blank link opens the tab by itself.
    let deadline = Instant::now()
      + if wait_for_own {
        TAB_GRACE
      } else {
        Duration::ZERO
      };
    loop {
      self.drain_events();
      self
        .spare
        .retain(|(_, at)| at.elapsed() < Duration::from_secs(10));
      if !self.spare.is_empty() {
        let (ctx, _) = self.spare.remove(0);
        self.map.insert(leader_ctx.to_string(), ctx.clone());
        return Ok(ctx);
      }
      if Instant::now() >= deadline {
        break;
      }
      tokio::time::sleep(Duration::from_millis(100)).await;
    }
    // A follower that has no mapped tab at all reuses an unmapped one.
    let own = self.client.top_level_contexts().await.unwrap_or_default();
    if let Some((ctx, _)) = own
      .into_iter()
      .find(|(c, _)| !self.map.values().any(|m| m == c))
    {
      self.map.insert(leader_ctx.to_string(), ctx.clone());
      return Ok(ctx);
    }
    let created = self
      .client
      .send("browsingContext.create", json!({ "type": "tab" }))
      .await?;
    let ctx = created
      .get("context")
      .and_then(Value::as_str)
      .ok_or("Could not open a tab")?
      .to_string();
    self.ours.insert(ctx.clone());
    self.spare.retain(|(c, _)| *c != ctx);
    self.map.insert(leader_ctx.to_string(), ctx.clone());
    Ok(ctx)
  }

  async fn activate(&mut self, ctx: &str) {
    if self.active.as_deref() != Some(ctx) {
      let _ = self
        .client
        .send_timeout(
          "browsingContext.activate",
          json!({ "context": ctx }),
          Duration::from_secs(5),
        )
        .await;
      self.active = Some(ctx.to_string());
    }
  }

  async fn call(&self, ctx: &str, function: &str, args: Value) -> Result<String, String> {
    let declaration =
      format!("function(__a) {{ const __f = ({function}); return __f(...JSON.parse(__a)); }}");
    let result = self
      .client
      .send_timeout(
        "script.callFunction",
        json!({
          "functionDeclaration": declaration,
          "target": { "context": ctx, "sandbox": REPLAY_SANDBOX },
          "arguments": [{ "type": "string", "value": args.to_string() }],
          "awaitPromise": false,
          "resultOwnership": "none",
          "userActivation": true,
        }),
        Duration::from_secs(10),
      )
      .await?;
    if result.get("type").and_then(Value::as_str) == Some("exception") {
      return Err(
        result
          .pointer("/exceptionDetails/text")
          .and_then(Value::as_str)
          .unwrap_or("Script error")
          .to_string(),
      );
    }
    Ok(
      remote_to_json(result.get("result").unwrap_or(&Value::Null))
        .as_str()
        .unwrap_or_default()
        .to_string(),
    )
  }

  async fn url_of(&self, ctx: &str) -> Option<String> {
    let tree = self
      .client
      .send_timeout(
        "browsingContext.getTree",
        json!({ "root": ctx, "maxDepth": 0 }),
        Duration::from_secs(5),
      )
      .await
      .ok()?;
    tree
      .pointer("/contexts/0/url")
      .and_then(Value::as_str)
      .map(str::to_string)
  }

  fn set_failed(&self, url: Option<String>) {
    let changed = with_sessions(|s| {
      let follower = s
        .get_mut(&self.session_id)?
        .followers
        .iter_mut()
        .find(|f| f.profile_id == self.profile_id)?;
      if follower.failed_at_url == url {
        return None;
      }
      follower.failed_at_url = url;
      Some(())
    });
    if changed.is_some() {
      emit_changed(&self.app, &self.session_id);
    }
  }

  async fn replay(&mut self, event: CapturedEvent) {
    let leader_ctx = event.context.clone();
    let result = self.replay_inner(&leader_ctx, event.event).await;
    if let Err(e) = result {
      log::debug!("Synchronizer follower {} failed: {e}", self.profile_id);
      let url = self
        .leader_url
        .get(&leader_ctx)
        .cloned()
        .unwrap_or_default();
      self.set_failed(Some(url));
    }
  }

  async fn replay_inner(&mut self, leader_ctx: &str, event: Captured) -> Result<(), String> {
    match event {
      Captured::TabOpened => {
        self.tab_for(leader_ctx, true).await?;
      }
      Captured::TabClosed => {
        if let Some(ctx) = self.map.remove(leader_ctx) {
          self.ours.remove(&ctx);
          let _ = self
            .client
            .send_timeout(
              "browsingContext.close",
              json!({ "context": ctx }),
              Duration::from_secs(5),
            )
            .await;
          if self.active.as_deref() == Some(ctx.as_str()) {
            self.active = None;
          }
        }
      }
      Captured::Nav { url } => {
        self.leader_url.insert(leader_ctx.to_string(), url.clone());
        if !(url.starts_with("http://") || url.starts_with("https://") || url.starts_with("file:"))
        {
          return Ok(());
        }
        let ctx = self.tab_for(leader_ctx, false).await?;
        let deadline = Instant::now() + NAV_GRACE;
        loop {
          if let Some(current) = self.url_of(&ctx).await {
            if same_page(&current, &url) {
              self.set_failed(None);
              return Ok(());
            }
          }
          if Instant::now() >= deadline {
            break;
          }
          tokio::time::sleep(Duration::from_millis(250)).await;
        }
        self
          .client
          .send_timeout(
            "browsingContext.navigate",
            json!({ "context": ctx, "url": url, "wait": "none" }),
            Duration::from_secs(15),
          )
          .await?;
        self.focused = None;
        self.set_failed(None);
      }
      Captured::Click {
        sel,
        rx,
        ry,
        vx,
        vy,
        ..
      } => {
        let ctx = self.tab_for(leader_ctx, false).await?;
        self.activate(&ctx).await;
        let raw = self
          .call(&ctx, LOCATE_JS, json!([sel, rx, ry, vx, vy]))
          .await?;
        let point: Value = serde_json::from_str(&raw).unwrap_or_default();
        let w = point.get("w").and_then(Value::as_f64).unwrap_or(1.0);
        let h = point.get("h").and_then(Value::as_f64).unwrap_or(1.0);
        let x = point
          .get("x")
          .and_then(Value::as_f64)
          .unwrap_or(0.0)
          .round()
          .clamp(0.0, (w - 1.0).max(0.0)) as i64;
        let y = point
          .get("y")
          .and_then(Value::as_f64)
          .unwrap_or(0.0)
          .round()
          .clamp(0.0, (h - 1.0).max(0.0)) as i64;
        self
          .client
          .send_timeout(
            "input.performActions",
            json!({
              "context": ctx,
              "actions": [{
                "type": "pointer",
                "id": "mouse",
                "parameters": { "pointerType": "mouse" },
                "actions": [
                  { "type": "pointerMove", "x": x, "y": y, "duration": 0 },
                  { "type": "pointerDown", "button": 0 },
                  { "type": "pause", "duration": 40 },
                  { "type": "pointerUp", "button": 0 },
                ],
              }],
            }),
            Duration::from_secs(15),
          )
          .await?;
        self.focused = Some((ctx, sel));
      }
      Captured::Key {
        key,
        ctrl,
        alt,
        shift,
        meta,
        field,
        sel,
      } => {
        let Some(actions) = key_actions(&key, ctrl, alt, shift, meta) else {
          return Ok(());
        };
        let ctx = self.tab_for(leader_ctx, false).await?;
        self.activate(&ctx).await;
        if field && !sel.is_empty() {
          let wanted = (ctx.clone(), sel.clone());
          if self.focused.as_ref() != Some(&wanted) {
            let _ = self.call(&ctx, FOCUS_JS, json!([sel])).await;
            self.focused = Some(wanted);
          }
        }
        self
          .client
          .send_timeout(
            "input.performActions",
            json!({
              "context": ctx,
              "actions": [{ "type": "key", "id": "keyboard", "actions": actions }],
            }),
            Duration::from_secs(15),
          )
          .await?;
      }
      Captured::Scroll { sel, x, y, .. } => {
        let ctx = self.tab_for(leader_ctx, false).await?;
        self.call(&ctx, SCROLL_JS, json!([sel, x, y])).await?;
      }
      Captured::Select { sel, value } => {
        let ctx = self.tab_for(leader_ctx, false).await?;
        let outcome = self.call(&ctx, SELECT_JS, json!([sel, value])).await?;
        if outcome == "missing" {
          return Err("Dropdown not found".to_string());
        }
      }
      Captured::Input { .. } => {}
    }
    Ok(())
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn same_page_ignores_query_fragment_and_slash() {
    assert!(same_page("https://a.com/x/?q=1#top", "https://A.com/x"));
    assert!(!same_page("https://a.com/x", "https://a.com/y"));
  }

  #[test]
  fn printable_keys_drop_shift_but_named_keys_keep_it() {
    let upper = key_actions("A", false, false, true, false).unwrap();
    assert_eq!(upper.len(), 2);
    let back_tab = key_actions("Tab", false, false, true, false).unwrap();
    assert_eq!(back_tab.len(), 4);
    assert_eq!(back_tab[0]["value"], "\u{E008}");
    let copy = key_actions("c", true, false, false, false).unwrap();
    assert_eq!(copy[0]["value"], "\u{E009}");
    assert!(key_actions("MediaPlayPause", false, false, false, false).is_none());
  }
}
