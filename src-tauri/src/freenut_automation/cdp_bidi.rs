//! A WebDriver BiDi facade over the Chrome DevTools Protocol, so scenarios,
//! the recorder, the picker and the synchronizer, written against BiDi for
//! Camoufox, also drive Chromium-based engines (Walnut, Wayfern).
//!
//! Only the commands FreeNut sends are translated. Page code runs in an
//! isolated world, like Firefox's sandbox, and `Runtime.enable` is never
//! sent: that call is the best-known sign of an attached DevTools client.

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use tokio::sync::{mpsc, oneshot, Mutex};
use tokio_tungstenite::tungstenite::Message;

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>;
type EventSink = Arc<StdMutex<Option<mpsc::UnboundedSender<Value>>>>;

const CHANNEL_SENTINEL: &str = "\u{0}freenut-channel:";
const POLL: Duration = Duration::from_millis(80);

/// The browser-level WebSocket of a Chromium that listens on `port`, or
/// `None` for anything else (Firefox answers differently or not at all).
pub async fn probe(port: u16) -> Option<String> {
  let client = reqwest::Client::builder()
    .no_proxy()
    .timeout(Duration::from_secs(3))
    .build()
    .ok()?;
  let response = client
    .get(format!("http://127.0.0.1:{port}/json/version"))
    .send()
    .await
    .ok()?;
  if !response.status().is_success() {
    return None;
  }
  let info: Value = response.json().await.ok()?;
  let browser = info.get("Browser").and_then(Value::as_str).unwrap_or("");
  if !browser.to_ascii_lowercase().contains("chrom") {
    return None;
  }
  info
    .get("webSocketDebuggerUrl")
    .and_then(Value::as_str)
    .map(str::to_string)
}

#[derive(Default)]
struct Shared {
  /// target id -> session id
  sessions: HashMap<String, String>,
  /// Preload scripts (source, world) every new page gets.
  preload: Vec<(String, Option<String>, String)>,
  /// binding names installed on every session
  bindings: HashSet<String>,
  /// Isolated worlds that need the bindings too.
  worlds: HashSet<String>,
  /// (session, preload id) pairs that already carry the script.
  installed: HashSet<(String, String)>,
  /// Sessions with `Runtime.enable` sent (needed for bindings only).
  runtime_on: HashSet<String>,
  subscribed: HashSet<String>,
  auto_attach: bool,
  mouse: HashMap<String, (f64, f64)>,
  buttons: HashMap<String, u32>,
  modifiers: HashMap<String, u32>,
  last_click: HashMap<String, (std::time::Instant, f64, f64, u32)>,
  next_preload: u64,
}

pub struct CdpBridge {
  tx: mpsc::UnboundedSender<String>,
  pending: Pending,
  next_id: AtomicU64,
  closed: Arc<AtomicBool>,
  shared: Arc<StdMutex<Shared>>,
  events: EventSink,
}

fn lock<T>(m: &StdMutex<T>) -> std::sync::MutexGuard<'_, T> {
  m.lock().unwrap_or_else(|e| e.into_inner())
}

impl CdpBridge {
  pub async fn connect(ws_url: &str) -> Result<Arc<Self>, String> {
    let (socket, _) = tokio_tungstenite::connect_async(ws_url)
      .await
      .map_err(|e| format!("Could not connect to the browser DevTools endpoint: {e}"))?;
    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
    let closed = Arc::new(AtomicBool::new(false));
    let events: EventSink = Arc::new(StdMutex::new(None));
    let shared = Arc::new(StdMutex::new(Shared::default()));

    tokio::spawn(async move {
      while let Some(frame) = rx.recv().await {
        if sink.send(Message::Text(frame.into())).await.is_err() {
          break;
        }
      }
      let _ = sink.close().await;
    });

    let bridge = Arc::new(Self {
      tx,
      pending: pending.clone(),
      next_id: AtomicU64::new(1),
      closed: closed.clone(),
      shared: shared.clone(),
      events: events.clone(),
    });

    let weak = Arc::downgrade(&bridge);
    tokio::spawn(async move {
      while let Some(message) = stream.next().await {
        let text = match message {
          Ok(Message::Text(text)) => text,
          Ok(Message::Close(_)) | Err(_) => break,
          Ok(_) => continue,
        };
        let Ok(value) = serde_json::from_str::<Value>(text.as_str()) else {
          continue;
        };
        if let Some(id) = value.get("id").and_then(Value::as_u64) {
          let reply = pending.lock().await.remove(&id);
          if let Some(reply) = reply {
            let result = match value.get("error") {
              Some(error) => Err(format!(
                "{} ({})",
                error
                  .get("message")
                  .and_then(Value::as_str)
                  .unwrap_or("DevTools error"),
                error.get("code").and_then(Value::as_i64).unwrap_or(0)
              )),
              None => Ok(value.get("result").cloned().unwrap_or_else(|| json!({}))),
            };
            let _ = reply.send(result);
          }
        } else if let Some(bridge) = weak.upgrade() {
          bridge.on_event(&value);
        }
      }
      closed.store(true, Ordering::SeqCst);
      if let Ok(mut sink) = events.lock() {
        sink.take();
      }
      let mut pending = pending.lock().await;
      for (_, reply) in pending.drain() {
        let _ = reply.send(Err("Browser connection closed".to_string()));
      }
    });

    bridge
      .cdp(
        None,
        "Target.setDiscoverTargets",
        json!({ "discover": true }),
      )
      .await?;
    Ok(bridge)
  }

  pub fn events(&self) -> mpsc::UnboundedReceiver<Value> {
    let (tx, rx) = mpsc::unbounded_channel();
    *lock(&self.events) = Some(tx);
    rx
  }

  pub fn is_closed(&self) -> bool {
    self.closed.load(Ordering::SeqCst)
  }

  fn emit(&self, method: &str, params: Value) {
    if !lock(&self.shared).subscribed.contains(method) {
      return;
    }
    if let Some(sink) = lock(&self.events).as_ref() {
      let _ = sink.send(json!({ "type": "event", "method": method, "params": params }));
    }
  }

  fn on_event(self: &Arc<Self>, value: &Value) {
    let method = value.get("method").and_then(Value::as_str).unwrap_or("");
    let params = value.get("params").cloned().unwrap_or(Value::Null);
    match method {
      "Target.targetCreated" => {
        let info = &params["targetInfo"];
        if info["type"] == "page" {
          self.emit(
            "browsingContext.contextCreated",
            json!({
              "context": info["targetId"], "parent": null,
              "url": info["url"], "children": [], "userContext": "default"
            }),
          );
        }
      }
      "Target.targetDestroyed" => {
        let id = params["targetId"].as_str().unwrap_or("").to_string();
        {
          let mut shared = lock(&self.shared);
          shared.sessions.remove(&id);
          shared.mouse.remove(&id);
          shared.buttons.remove(&id);
          shared.modifiers.remove(&id);
        }
        self.emit(
          "browsingContext.contextDestroyed",
          json!({ "context": id, "parent": null, "url": "", "children": [], "userContext": "default" }),
        );
      }
      "Target.attachedToTarget" => {
        if params["targetInfo"]["type"] == "page" {
          if let (Some(target), Some(session)) = (
            params["targetInfo"]["targetId"].as_str(),
            params["sessionId"].as_str(),
          ) {
            lock(&self.shared)
              .sessions
              .insert(target.to_string(), session.to_string());
          }
        }
        let bridge = self.clone();
        let params = params.clone();
        tokio::spawn(async move { bridge.on_attached(params).await });
      }
      "Runtime.consoleAPICalled" | "Runtime.exceptionThrown" => {
        let text = if method == "Runtime.consoleAPICalled" {
          params["args"]
            .as_array()
            .map(|args| {
              args
                .iter()
                .take(20)
                .map(|a| {
                  a["value"]
                    .as_str()
                    .map(str::to_string)
                    .or_else(|| {
                      a.get("value")
                        .filter(|v| !v.is_null())
                        .map(Value::to_string)
                    })
                    .or_else(|| a["description"].as_str().map(str::to_string))
                    .unwrap_or_else(|| "[object]".to_string())
                })
                .collect::<Vec<_>>()
                .join(" ")
            })
            .unwrap_or_default()
        } else {
          params["exceptionDetails"]["exception"]["description"]
            .as_str()
            .or_else(|| params["exceptionDetails"]["text"].as_str())
            .unwrap_or("Exception")
            .to_string()
        };
        let text: String = text.chars().take(2000).collect();
        let level = if method == "Runtime.exceptionThrown" {
          "error"
        } else {
          params["type"].as_str().unwrap_or("log")
        };
        self.emit("log.entryAdded", json!({ "level": level, "text": text }));
      }
      "Runtime.bindingCalled" => {
        let session = value.get("sessionId").and_then(Value::as_str).unwrap_or("");
        let name = params["name"].as_str().unwrap_or("");
        let Some(channel) = name.strip_prefix("__fnbind_") else {
          return;
        };
        let context = {
          let shared = lock(&self.shared);
          shared
            .sessions
            .iter()
            .find(|(_, s)| s.as_str() == session)
            .map(|(t, _)| t.clone())
        };
        self.emit(
          "script.message",
          json!({
            "channel": channel,
            "data": { "type": "string", "value": params["payload"] },
            "source": { "realm": "", "context": context },
          }),
        );
      }
      _ => {}
    }
  }

  /// A target the browser attached to (paused): give it the preload scripts
  /// and let it run.
  async fn on_attached(&self, params: Value) {
    let session = params["sessionId"].as_str().unwrap_or("").to_string();
    let info = &params["targetInfo"];
    if info["type"] == "page" && !session.is_empty() {
      self.install_bindings(&session).await;
      let wants_console = lock(&self.shared).subscribed.contains("log.entryAdded");
      if wants_console {
        let _ = self.enable_console(&session).await;
      }
      self.install_preloads(&session).await;
    }
    if params["waitingForDebugger"].as_bool().unwrap_or(false) && !session.is_empty() {
      let _ = self
        .cdp(Some(&session), "Runtime.runIfWaitingForDebugger", json!({}))
        .await;
    }
  }

  async fn cdp(&self, session: Option<&str>, method: &str, params: Value) -> Result<Value, String> {
    self
      .cdp_timeout(session, method, params, Duration::from_secs(60))
      .await
  }

  async fn cdp_timeout(
    &self,
    session: Option<&str>,
    method: &str,
    params: Value,
    timeout: Duration,
  ) -> Result<Value, String> {
    if self.is_closed() {
      return Err("Browser connection closed".to_string());
    }
    let id = self.next_id.fetch_add(1, Ordering::SeqCst);
    let (reply_tx, reply_rx) = oneshot::channel();
    self.pending.lock().await.insert(id, reply_tx);
    let mut frame = json!({ "id": id, "method": method, "params": params });
    if let Some(session) = session {
      frame["sessionId"] = json!(session);
    }
    if self.tx.send(frame.to_string()).is_err() {
      self.pending.lock().await.remove(&id);
      return Err("Browser connection closed".to_string());
    }
    match tokio::time::timeout(timeout, reply_rx).await {
      Ok(Ok(result)) => result,
      Ok(Err(_)) => Err("Browser connection closed".to_string()),
      Err(_) => {
        self.pending.lock().await.remove(&id);
        Err(format!("{method} timed out after {} s", timeout.as_secs()))
      }
    }
  }

  async fn session(&self, context: &str) -> Result<String, String> {
    if context.is_empty() {
      return Err("no such frame: no browsing context given".to_string());
    }
    if let Some(session) = lock(&self.shared).sessions.get(context).cloned() {
      return Ok(session);
    }
    let attached = self
      .cdp(
        None,
        "Target.attachToTarget",
        json!({ "targetId": context, "flatten": true }),
      )
      .await
      .map_err(|e| format!("no such frame: {e}"))?;
    let session = attached["sessionId"]
      .as_str()
      .ok_or("no such frame: the tab did not attach")?
      .to_string();
    lock(&self.shared)
      .sessions
      .insert(context.to_string(), session.clone());
    self.install_bindings(&session).await;
    let wants_console = lock(&self.shared).subscribed.contains("log.entryAdded");
    if wants_console {
      self.enable_console(&session).await?;
    }
    Ok(session)
  }

  async fn enable_console(&self, session: &str) -> Result<(), String> {
    let first = lock(&self.shared).runtime_on.insert(session.to_string());
    if first {
      if let Err(error) = self.cdp(Some(session), "Runtime.enable", json!({})).await {
        lock(&self.shared).runtime_on.remove(session);
        return Err(error);
      }
    }
    Ok(())
  }

  /// Message channels need the Runtime domain (the page's calls to a binding
  /// are reported only then) and a binding in every world that posts.
  async fn install_bindings(&self, session: &str) {
    let (names, worlds, first) = {
      let mut shared = lock(&self.shared);
      if shared.bindings.is_empty() {
        return;
      }
      (
        shared.bindings.clone(),
        shared.worlds.clone(),
        shared.runtime_on.insert(session.to_string()),
      )
    };
    if first {
      let _ = self.cdp(Some(session), "Runtime.enable", json!({})).await;
    }
    for name in names {
      let _ = self
        .cdp(Some(session), "Runtime.addBinding", json!({ "name": name }))
        .await;
      let _ = &worlds;
    }
  }

  /// Every registered preload script, once per session.
  async fn install_preloads(&self, session: &str) {
    let scripts: Vec<(String, Option<String>, String)> = {
      let shared = lock(&self.shared);
      shared
        .preload
        .iter()
        .filter(|(_, _, id)| {
          !shared
            .installed
            .contains(&(session.to_string(), id.clone()))
        })
        .cloned()
        .collect()
    };
    if scripts.is_empty() {
      return;
    }
    // The page agent injects scripts only while it is enabled.
    let _ = self.cdp(Some(session), "Page.enable", json!({})).await;
    for (source, world, id) in scripts {
      if !lock(&self.shared)
        .installed
        .insert((session.to_string(), id))
      {
        continue;
      }
      let mut params = json!({ "source": source });
      if let Some(world) = world {
        params["worldName"] = json!(world);
      }
      let _ = self
        .cdp(
          Some(session),
          "Page.addScriptToEvaluateOnNewDocument",
          params,
        )
        .await;
    }
  }

  /// Page targets in tab order.
  async fn pages(&self) -> Result<Vec<Value>, String> {
    let targets = self.cdp(None, "Target.getTargets", json!({})).await?;
    Ok(
      targets["targetInfos"]
        .as_array()
        .map(|list| {
          list
            .iter()
            .filter(|t| t["type"] == "page")
            .cloned()
            .collect()
        })
        .unwrap_or_default(),
    )
  }

  pub async fn send_timeout(
    &self,
    method: &str,
    params: Value,
    timeout: Duration,
  ) -> Result<Value, String> {
    match tokio::time::timeout(timeout, self.dispatch(method, params)).await {
      Ok(result) => result,
      Err(_) => Err(format!("{method} timed out after {} s", timeout.as_secs())),
    }
  }

  async fn dispatch(&self, method: &str, p: Value) -> Result<Value, String> {
    let context = p["context"].as_str().unwrap_or("").to_string();
    match method {
      "session.new" => Ok(json!({ "sessionId": "cdp", "capabilities": {} })),
      "session.subscribe" => {
        {
          let mut shared = lock(&self.shared);
          for event in p["events"].as_array().into_iter().flatten() {
            if let Some(event) = event.as_str() {
              shared.subscribed.insert(event.to_string());
            }
          }
        }
        let wants_console = p["events"]
          .as_array()
          .into_iter()
          .flatten()
          .any(|v| v.as_str() == Some("log.entryAdded"));
        if wants_console {
          for page in self.pages().await? {
            if let Some(context) = page["targetId"].as_str() {
              let session = self.session(context).await?;
              self.enable_console(&session).await?;
            }
          }
        }
        Ok(json!({}))
      }
      "session.end" => {
        let auto = std::mem::replace(&mut lock(&self.shared).auto_attach, false);
        if auto {
          let _ = self
            .cdp(
              None,
              "Target.setAutoAttach",
              json!({ "autoAttach": false, "waitForDebuggerOnStart": false, "flatten": true }),
            )
            .await;
        }
        Ok(json!({}))
      }
      "browsingContext.getTree" => {
        let root = p["root"].as_str();
        let contexts: Vec<Value> = self
          .pages()
          .await?
          .into_iter()
          .filter(|t| root.is_none_or(|r| t["targetId"] == r))
          .map(|t| {
            json!({
              "context": t["targetId"], "url": t["url"],
              "children": [], "parent": null, "userContext": "default"
            })
          })
          .collect();
        Ok(json!({ "contexts": contexts }))
      }
      "browsingContext.create" => {
        let window = p["type"] == "window";
        let created = self
          .cdp(
            None,
            "Target.createTarget",
            json!({ "url": "about:blank", "newWindow": window, "background": p["background"].as_bool().unwrap_or(false) }),
          )
          .await?;
        let id = created["targetId"].as_str().unwrap_or("").to_string();
        if !p["background"].as_bool().unwrap_or(false) {
          let _ = self
            .cdp(None, "Target.activateTarget", json!({ "targetId": id }))
            .await;
        }
        Ok(json!({ "context": id }))
      }
      "browsingContext.activate" => {
        self
          .cdp(
            None,
            "Target.activateTarget",
            json!({ "targetId": context }),
          )
          .await?;
        Ok(json!({}))
      }
      "browsingContext.close" => {
        self
          .cdp(None, "Target.closeTarget", json!({ "targetId": context }))
          .await?;
        Ok(json!({}))
      }
      "browsingContext.navigate" => {
        let session = self.session(&context).await?;
        let url = p["url"].as_str().unwrap_or("about:blank");
        let nav = self
          .cdp(Some(&session), "Page.navigate", json!({ "url": url }))
          .await?;
        if let Some(error) = nav["errorText"].as_str() {
          return Err(format!("unknown error: navigation failed: {error}"));
        }
        self
          .wait_load(&session, p["wait"].as_str().unwrap_or("none"))
          .await;
        Ok(json!({ "navigation": nav["loaderId"], "url": url }))
      }
      "browsingContext.reload" => {
        let session = self.session(&context).await?;
        self.cdp(Some(&session), "Page.reload", json!({})).await?;
        self
          .wait_load(&session, p["wait"].as_str().unwrap_or("none"))
          .await;
        Ok(json!({ "navigation": null, "url": "" }))
      }
      "browsingContext.traverseHistory" => {
        let session = self.session(&context).await?;
        let history = self
          .cdp(Some(&session), "Page.getNavigationHistory", json!({}))
          .await?;
        let current = history["currentIndex"].as_i64().unwrap_or(0);
        let target = current + p["delta"].as_i64().unwrap_or(0);
        let entry = history["entries"]
          .as_array()
          .and_then(|e| usize::try_from(target).ok().and_then(|i| e.get(i)))
          .ok_or("no such history entry")?;
        self
          .cdp(
            Some(&session),
            "Page.navigateToHistoryEntry",
            json!({ "entryId": entry["id"] }),
          )
          .await?;
        Ok(json!({}))
      }
      "browsingContext.captureScreenshot" => self.screenshot(&context, &p).await,
      "script.callFunction" => self.call_function(&p).await,
      "script.evaluate" => self.evaluate(&p).await,
      "script.addPreloadScript" => self.add_preload(&p).await,
      "input.performActions" => self.perform_actions(&context, &p).await,
      "input.releaseActions" => {
        let session = self.session(&context).await?;
        let (held, (x, y)) = {
          let mut shared = lock(&self.shared);
          shared.modifiers.remove(&context);
          (
            shared.buttons.remove(&context).unwrap_or(0),
            shared.mouse.get(&context).copied().unwrap_or((0.0, 0.0)),
          )
        };
        if held != 0 {
          let _ = self
            .cdp(
              Some(&session),
              "Input.dispatchMouseEvent",
              json!({ "type": "mouseReleased", "x": x, "y": y, "button": "left", "buttons": 0, "clickCount": 1 }),
            )
            .await;
        }
        Ok(json!({}))
      }
      "input.setFiles" => {
        let session = self.session(&context).await?;
        let object = p["element"]["sharedId"].as_str().ok_or("no such element")?;
        self
          .cdp(
            Some(&session),
            "DOM.setFileInputFiles",
            json!({ "objectId": object, "files": p["files"] }),
          )
          .await?;
        Ok(json!({}))
      }
      "storage.getCookies" => self.get_cookies(&p).await,
      "storage.deleteCookies" => self.delete_cookies(&p).await,
      "storage.setCookie" => {
        let c = &p["cookie"];
        let mut cookie = json!({
          "name": c["name"], "value": c["value"]["value"], "domain": c["domain"],
          "path": c.get("path").cloned().unwrap_or(json!("/")),
          "secure": c["secure"].as_bool().unwrap_or(false),
          "httpOnly": c["httpOnly"].as_bool().unwrap_or(false),
        });
        cookie["sameSite"] = match c["sameSite"].as_str() {
          Some("strict") => json!("Strict"),
          Some("lax") => json!("Lax"),
          Some("none") => json!("None"),
          _ => Value::Null,
        };
        if let Some(expiry) = c["expiry"].as_i64() {
          cookie["expires"] = json!(expiry);
        }
        self
          .cdp(None, "Storage.setCookies", json!({ "cookies": [cookie] }))
          .await?;
        Ok(json!({}))
      }
      "browser.close" => {
        let _ = self.cdp(None, "Browser.close", json!({})).await;
        Ok(json!({}))
      }
      "browser.getClientWindows" => {
        let mut windows = Vec::new();
        for page in self.pages().await? {
          if let Ok(w) = self
            .cdp(
              None,
              "Browser.getWindowForTarget",
              json!({ "targetId": page["targetId"] }),
            )
            .await
          {
            let id = w["windowId"].to_string();
            if !windows.iter().any(|x: &Value| x["clientWindow"] == id) {
              windows.push(json!({ "clientWindow": id, "state": "normal",
                "x": w["bounds"]["left"], "y": w["bounds"]["top"],
                "width": w["bounds"]["width"], "height": w["bounds"]["height"] }));
            }
          }
        }
        Ok(json!({ "clientWindows": windows }))
      }
      "browser.setClientWindowState" => {
        let id: i64 = p["clientWindow"]
          .as_str()
          .and_then(|s| s.parse().ok())
          .ok_or("no such client window")?;
        self
          .cdp(
            None,
            "Browser.setWindowBounds",
            json!({ "windowId": id, "bounds": {
              "windowState": "normal",
              "left": p["x"], "top": p["y"], "width": p["width"], "height": p["height"]
            }}),
          )
          .await?;
        Ok(json!({}))
      }
      other => Err(format!(
        "unsupported operation: {other} is not available on this browser engine"
      )),
    }
  }

  async fn wait_load(&self, session: &str, wait: &str) {
    if wait == "none" {
      return;
    }
    let deadline = tokio::time::Instant::now() + Duration::from_secs(120);
    loop {
      tokio::time::sleep(POLL).await;
      let state = self
        .cdp(
          Some(session),
          "Runtime.evaluate",
          json!({ "expression": "document.readyState", "returnByValue": true }),
        )
        .await
        .ok()
        .and_then(|r| r["result"]["value"].as_str().map(str::to_string));
      match (wait, state.as_deref()) {
        ("interactive", Some("interactive" | "complete")) | (_, Some("complete")) => return,
        _ => {}
      }
      if tokio::time::Instant::now() >= deadline {
        return;
      }
    }
  }

  async fn screenshot(&self, context: &str, p: &Value) -> Result<Value, String> {
    let session = self.session(context).await?;
    let mut params = json!({
      "format": "png",
      "fromSurface": true,
      "captureBeyondViewport": p["origin"] == "document",
    });
    if p["clip"]["type"] == "element" {
      let object = p["clip"]["element"]["sharedId"]
        .as_str()
        .ok_or("no such element")?;
      let rect = self
        .cdp(
          Some(&session),
          "Runtime.callFunctionOn",
          json!({
            "objectId": object,
            "functionDeclaration": "function(){const r=this.getBoundingClientRect();return {x:r.left+scrollX,y:r.top+scrollY,width:r.width,height:r.height}}",
            "returnByValue": true
          }),
        )
        .await?;
      let r = &rect["result"]["value"];
      params["clip"] =
        json!({ "x": r["x"], "y": r["y"], "width": r["width"], "height": r["height"], "scale": 1 });
      params["captureBeyondViewport"] = json!(true);
    } else if p["clip"]["type"] == "box" {
      let c = &p["clip"];
      params["clip"] =
        json!({ "x": c["x"], "y": c["y"], "width": c["width"], "height": c["height"], "scale": 1 });
    }
    let shot = self
      .cdp(Some(&session), "Page.captureScreenshot", params)
      .await?;
    Ok(json!({ "data": shot["data"] }))
  }

  async fn get_cookies(&self, p: &Value) -> Result<Value, String> {
    let all = self.cdp(None, "Storage.getCookies", json!({})).await?;
    let wanted = p["filter"]["domain"]
      .as_str()
      .map(|d| d.trim_start_matches('.').to_ascii_lowercase());
    let cookies: Vec<Value> = all["cookies"]
      .as_array()
      .into_iter()
      .flatten()
      .filter(|c| match &wanted {
        None => true,
        Some(w) => c["domain"]
          .as_str()
          .map(|d| d.trim_start_matches('.').to_ascii_lowercase() == *w)
          .unwrap_or(false),
      })
      .map(|c| {
        let mut out = json!({
          "name": c["name"],
          "value": { "type": "string", "value": c["value"] },
          "domain": c["domain"], "path": c["path"], "size": c["size"],
          "httpOnly": c["httpOnly"], "secure": c["secure"],
          "sameSite": match c["sameSite"].as_str() {
            Some("Strict") => "strict", Some("Lax") => "lax", Some("None") => "none", _ => "default",
          },
        });
        if let Some(expires) = c["expires"].as_f64().filter(|e| *e > 0.0 && !c["session"].as_bool().unwrap_or(false)) {
          out["expiry"] = json!(expires as i64);
        }
        out
      })
      .collect();
    Ok(json!({ "cookies": cookies }))
  }

  async fn delete_cookies(&self, p: &Value) -> Result<Value, String> {
    if p["filter"].is_null() || p["filter"].as_object().is_some_and(|o| o.is_empty()) {
      self.cdp(None, "Storage.clearCookies", json!({})).await?;
      return Ok(json!({}));
    }
    let found = self.get_cookies(p).await?;
    let page = self
      .pages()
      .await?
      .into_iter()
      .next()
      .ok_or("no open tab")?;
    let session = self
      .session(page["targetId"].as_str().unwrap_or(""))
      .await?;
    for c in found["cookies"].as_array().into_iter().flatten() {
      let _ = self
        .cdp(
          Some(&session),
          "Network.deleteCookies",
          json!({ "name": c["name"], "domain": c["domain"], "path": c["path"] }),
        )
        .await;
    }
    Ok(json!({}))
  }

  /// BiDi RemoteValue for a CDP RemoteObject.
  async fn remote_value(&self, session: &str, object: &Value) -> Value {
    let kind = object["type"].as_str().unwrap_or("undefined");
    match kind {
      "string" => json!({ "type": "string", "value": object["value"] }),
      "boolean" => json!({ "type": "boolean", "value": object["value"] }),
      "number" => match object.get("value") {
        Some(v) => json!({ "type": "number", "value": v }),
        None => json!({ "type": "number", "value": object["unserializableValue"] }),
      },
      "bigint" => json!({ "type": "bigint", "value": object["unserializableValue"] }),
      "undefined" => json!({ "type": "undefined" }),
      "object" => {
        if object["subtype"] == "null" {
          return json!({ "type": "null" });
        }
        if object["subtype"] == "node" {
          return json!({ "type": "node", "sharedId": object["objectId"] });
        }
        let Some(id) = object["objectId"].as_str() else {
          return json!({ "type": "json", "value": object["value"] });
        };
        let copy = self
          .cdp(
            Some(session),
            "Runtime.callFunctionOn",
            json!({ "objectId": id, "functionDeclaration": "function(){return this}", "returnByValue": true }),
          )
          .await;
        let _ = self
          .cdp(
            Some(session),
            "Runtime.releaseObject",
            json!({ "objectId": id }),
          )
          .await;
        match copy {
          Ok(r) => json!({ "type": "json", "value": r["result"]["value"] }),
          Err(_) => json!({ "type": "undefined" }),
        }
      }
      _ => json!({ "type": "undefined" }),
    }
  }

  fn exception(details: &Value) -> Value {
    let text = details["exception"]["description"]
      .as_str()
      .or_else(|| details["exception"]["value"].as_str())
      .or_else(|| details["text"].as_str())
      .unwrap_or("Script error");
    json!({ "type": "exception", "exceptionDetails": { "text": text } })
  }

  async fn world(
    &self,
    context: &str,
    session: &str,
    sandbox: Option<&str>,
  ) -> Result<Option<i64>, String> {
    let Some(name) = sandbox else {
      return Ok(None);
    };
    let world = self
      .cdp(
        Some(session),
        "Page.createIsolatedWorld",
        json!({ "frameId": context, "worldName": name }),
      )
      .await?;
    Ok(world["executionContextId"].as_i64())
  }

  async fn call_function(&self, p: &Value) -> Result<Value, String> {
    let context = p["target"]["context"].as_str().unwrap_or("");
    let session = self.session(context).await?;
    let sandbox = p["target"]["sandbox"].as_str();
    let mut declaration = p["functionDeclaration"].as_str().unwrap_or("").to_string();
    let mut arguments = Vec::new();
    let mut uses_channel = false;
    for arg in p["arguments"].as_array().into_iter().flatten() {
      match arg["type"].as_str().unwrap_or("") {
        "channel" => {
          let channel = arg["value"]["channel"].as_str().unwrap_or("");
          self.ensure_binding(&session, channel, sandbox).await?;
          uses_channel = true;
          arguments.push(json!({ "value": format!("{CHANNEL_SENTINEL}{channel}") }));
        }
        "node" | "sharedReference" => arguments.push(json!({ "objectId": arg["sharedId"] })),
        "undefined" => arguments.push(json!({ "unserializableValue": "undefined" })),
        "null" => arguments.push(json!({ "value": null })),
        _ => arguments.push(json!({ "value": arg["value"] })),
      }
    }
    if uses_channel {
      declaration = channel_wrapper(&declaration);
    }
    let mut params = json!({
      "functionDeclaration": declaration,
      "arguments": arguments,
      "awaitPromise": p["awaitPromise"].as_bool().unwrap_or(true),
      "userGesture": p["userActivation"].as_bool().unwrap_or(false),
      "returnByValue": false,
    });
    match self.world(context, &session, sandbox).await? {
      Some(id) => params["executionContextId"] = json!(id),
      None => {
        let global = self
          .cdp(
            Some(&session),
            "Runtime.evaluate",
            json!({ "expression": "globalThis", "objectGroup": "freenut-global" }),
          )
          .await?;
        params["objectId"] = global["result"]["objectId"].clone();
      }
    }
    let answer = self
      .cdp(Some(&session), "Runtime.callFunctionOn", params)
      .await;
    let _ = self
      .cdp(
        Some(&session),
        "Runtime.releaseObjectGroup",
        json!({ "objectGroup": "freenut-global" }),
      )
      .await;
    let answer = answer?;
    if let Some(details) = answer.get("exceptionDetails") {
      return Ok(Self::exception(details));
    }
    Ok(json!({ "type": "success", "result": self.remote_value(&session, &answer["result"]).await }))
  }

  async fn evaluate(&self, p: &Value) -> Result<Value, String> {
    let context = p["target"]["context"].as_str().unwrap_or("");
    let session = self.session(context).await?;
    let sandbox = p["target"]["sandbox"].as_str();
    let mut params = json!({
      "expression": p["expression"],
      "awaitPromise": p["awaitPromise"].as_bool().unwrap_or(false),
      "userGesture": p["userActivation"].as_bool().unwrap_or(false),
    });
    if let Some(id) = self.world(context, &session, sandbox).await? {
      params["contextId"] = json!(id);
    }
    let answer = self.cdp(Some(&session), "Runtime.evaluate", params).await?;
    if let Some(details) = answer.get("exceptionDetails") {
      return Ok(Self::exception(details));
    }
    Ok(json!({ "type": "success", "result": self.remote_value(&session, &answer["result"]).await }))
  }

  async fn ensure_binding(
    &self,
    session: &str,
    channel: &str,
    world: Option<&str>,
  ) -> Result<(), String> {
    let name = format!("__fnbind_{channel}");
    let changed = {
      let mut shared = lock(&self.shared);
      let new_name = shared.bindings.insert(name);
      let new_world = world.is_some_and(|w| shared.worlds.insert(w.to_string()));
      new_name || new_world
    };
    if changed {
      // Known sessions get it now, later ones when they attach.
      let sessions: Vec<String> = lock(&self.shared).sessions.values().cloned().collect();
      for s in sessions {
        self.install_bindings(&s).await;
      }
    }
    self.install_bindings(session).await;
    Ok(())
  }

  async fn add_preload(&self, p: &Value) -> Result<Value, String> {
    let declaration = p["functionDeclaration"].as_str().unwrap_or("");
    let mut call_args = Vec::new();
    for arg in p["arguments"].as_array().into_iter().flatten() {
      if arg["type"] == "channel" {
        let channel = arg["value"]["channel"].as_str().unwrap_or("");
        let name = format!("__fnbind_{channel}");
        let mut shared = lock(&self.shared);
        shared.bindings.insert(name);
        if let Some(world) = p["sandbox"].as_str() {
          shared.worlds.insert(world.to_string());
        }
        drop(shared);
        call_args.push(format!(
          "__fnChannel({})",
          serde_json::to_string(channel).unwrap_or_default()
        ));
      } else {
        call_args.push(arg["value"].to_string());
      }
    }
    let source = format!(
      "(() => {{ const __fnChannel = (c) => (v) => globalThis['__fnbind_' + c](typeof v === 'string' ? v : JSON.stringify(v)); ({declaration})({}); }})();",
      call_args.join(",")
    );
    let world = p["sandbox"].as_str().map(str::to_string);
    let id = {
      let mut shared = lock(&self.shared);
      shared.next_preload += 1;
      let id = format!("preload-{}", shared.next_preload);
      shared.preload.push((source, world, id.clone()));
      id
    };
    // Pages open now get the script and binding on demand; new ones attach
    // paused, get both and then run.
    let first = !std::mem::replace(&mut lock(&self.shared).auto_attach, true);
    if first {
      self
        .cdp(
          None,
          "Target.setAutoAttach",
          json!({ "autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true }),
        )
        .await?;
    }
    for page in self.pages().await? {
      let target = page["targetId"].as_str().unwrap_or("");
      let session = self.session(target).await?;
      self.install_bindings(&session).await;
      self.install_preloads(&session).await;
    }
    Ok(json!({ "script": id }))
  }

  async fn perform_actions(&self, context: &str, p: &Value) -> Result<Value, String> {
    let session = self.session(context).await?;
    for source in p["actions"].as_array().into_iter().flatten() {
      let kind = source["type"].as_str().unwrap_or("");
      for action in source["actions"].as_array().into_iter().flatten() {
        let step = action["type"].as_str().unwrap_or("");
        match (kind, step) {
          (_, "pause") => {
            let ms = action["duration"].as_u64().unwrap_or(0);
            if ms > 0 {
              tokio::time::sleep(Duration::from_millis(ms)).await;
            }
          }
          ("pointer", "pointerMove") => self.pointer_move(&session, context, action).await?,
          ("pointer", "pointerDown") => {
            self
              .pointer_button(
                &session,
                context,
                action["button"].as_u64().unwrap_or(0),
                true,
              )
              .await?
          }
          ("pointer", "pointerUp") => {
            self
              .pointer_button(
                &session,
                context,
                action["button"].as_u64().unwrap_or(0),
                false,
              )
              .await?
          }
          ("wheel", "scroll") => {
            let (x, y) = (
              action["x"].as_f64().unwrap_or(0.0),
              action["y"].as_f64().unwrap_or(0.0),
            );
            let modifiers = lock(&self.shared)
              .modifiers
              .get(context)
              .copied()
              .unwrap_or(0);
            self
              .cdp(
                Some(&session),
                "Input.dispatchMouseEvent",
                json!({
                  "type": "mouseWheel", "x": x, "y": y,
                  "deltaX": action["deltaX"].as_f64().unwrap_or(0.0),
                  "deltaY": action["deltaY"].as_f64().unwrap_or(0.0),
                  "modifiers": modifiers, "pointerType": "mouse",
                }),
              )
              .await?;
            lock(&self.shared).mouse.insert(context.to_string(), (x, y));
          }
          ("key", "keyDown") | ("key", "keyUp") => {
            self
              .key_event(
                &session,
                context,
                action["value"].as_str().unwrap_or(""),
                step == "keyDown",
              )
              .await?
          }
          _ => {}
        }
      }
    }
    Ok(json!({}))
  }

  async fn pointer_move(&self, session: &str, context: &str, action: &Value) -> Result<(), String> {
    let (cx, cy) = lock(&self.shared)
      .mouse
      .get(context)
      .copied()
      .unwrap_or((0.0, 0.0));
    let (mut x, mut y) = (
      action["x"].as_f64().unwrap_or(cx),
      action["y"].as_f64().unwrap_or(cy),
    );
    if action["origin"] == "pointer" {
      x += cx;
      y += cy;
    }
    let duration = action["duration"].as_u64().unwrap_or(0);
    let steps = (duration / 16).clamp(1, 80);
    for i in 1..=steps {
      let t = i as f64 / steps as f64;
      let (px, py) = (cx + (x - cx) * t, cy + (y - cy) * t);
      let (buttons, modifiers) = {
        let shared = lock(&self.shared);
        (
          shared.buttons.get(context).copied().unwrap_or(0),
          shared.modifiers.get(context).copied().unwrap_or(0),
        )
      };
      self
        .cdp(
          Some(session),
          "Input.dispatchMouseEvent",
          json!({ "type": "mouseMoved", "x": px, "y": py, "buttons": buttons, "modifiers": modifiers, "pointerType": "mouse" }),
        )
        .await?;
      lock(&self.shared)
        .mouse
        .insert(context.to_string(), (px, py));
      if steps > 1 {
        tokio::time::sleep(Duration::from_millis(duration / steps)).await;
      }
    }
    Ok(())
  }

  async fn pointer_button(
    &self,
    session: &str,
    context: &str,
    button: u64,
    down: bool,
  ) -> Result<(), String> {
    let (name, mask) = match button {
      1 => ("middle", 4u32),
      2 => ("right", 2),
      _ => ("left", 1),
    };
    let (x, y) = lock(&self.shared)
      .mouse
      .get(context)
      .copied()
      .unwrap_or((0.0, 0.0));
    let (buttons, modifiers, count) = {
      let mut shared = lock(&self.shared);
      let held = shared.buttons.entry(context.to_string()).or_insert(0);
      if down {
        *held |= mask;
      } else {
        *held &= !mask;
      }
      let buttons = *held;
      let modifiers = shared.modifiers.get(context).copied().unwrap_or(0);
      let count = if down {
        let now = std::time::Instant::now();
        let count = match shared.last_click.get(context) {
          Some((at, lx, ly, n))
            if now.duration_since(*at) < Duration::from_millis(500)
              && (lx - x).abs() < 5.0
              && (ly - y).abs() < 5.0 =>
          {
            n + 1
          }
          _ => 1,
        };
        shared
          .last_click
          .insert(context.to_string(), (now, x, y, count));
        count
      } else {
        shared.last_click.get(context).map(|c| c.3).unwrap_or(1)
      };
      (buttons, modifiers, count)
    };
    self
      .cdp(
        Some(session),
        "Input.dispatchMouseEvent",
        json!({
          "type": if down { "mousePressed" } else { "mouseReleased" },
          "x": x, "y": y, "button": name, "buttons": buttons,
          "clickCount": count, "modifiers": modifiers, "pointerType": "mouse",
        }),
      )
      .await
      .map(|_| ())
  }

  async fn key_event(
    &self,
    session: &str,
    context: &str,
    value: &str,
    down: bool,
  ) -> Result<(), String> {
    let Some(first) = value.chars().next() else {
      return Ok(());
    };
    let key = key_info(first);
    let modifier_bit = match key.key.as_str() {
      "Alt" => 1,
      "Control" => 2,
      "Meta" => 4,
      "Shift" => 8,
      _ => 0,
    };
    let modifiers = {
      let mut shared = lock(&self.shared);
      let held = shared.modifiers.entry(context.to_string()).or_insert(0);
      if modifier_bit != 0 {
        if down {
          *held |= modifier_bit;
        } else {
          *held &= !modifier_bit;
        }
      }
      *held
    };
    let shortcut = modifiers & 0b110 != 0;
    let text = if down && !shortcut && modifiers & 1 == 0 {
      key.text.clone()
    } else {
      None
    };
    let mut params = json!({
      "type": if !down { "keyUp" } else if text.is_some() { "keyDown" } else { "rawKeyDown" },
      "key": key.key, "code": key.code,
      "windowsVirtualKeyCode": key.vk, "nativeVirtualKeyCode": key.vk,
      "modifiers": modifiers,
    });
    if let Some(text) = text {
      params["text"] = json!(text);
      params["unmodifiedText"] = json!(text);
    }
    if down && shortcut {
      let command = match key.key.to_ascii_lowercase().as_str() {
        "a" => Some("selectAll"),
        "c" => Some("copy"),
        "v" => Some("paste"),
        "x" => Some("cut"),
        "z" => Some("undo"),
        "y" => Some("redo"),
        _ => None,
      };
      if let Some(command) = command {
        params["commands"] = json!([command]);
      }
    }
    self
      .cdp(Some(session), "Input.dispatchKeyEvent", params)
      .await
      .map(|_| ())
  }
}

/// Turns the channel placeholders passed as arguments into functions that
/// post to the page's binding.
fn channel_wrapper(declaration: &str) -> String {
  format!(
    "function(...__a) {{ const __p = {sentinel:?}; const __ch = (c) => (v) => globalThis['__fnbind_' + c](typeof v === 'string' ? v : JSON.stringify(v)); return ({declaration}).apply(this, __a.map((x) => typeof x === 'string' && x.startsWith(__p) ? __ch(x.slice(__p.length)) : x)); }}",
    sentinel = CHANNEL_SENTINEL,
  )
}

struct KeyInfo {
  key: String,
  code: String,
  vk: u32,
  text: Option<String>,
}

fn named(key: &str, code: &str, vk: u32, text: Option<&str>) -> KeyInfo {
  KeyInfo {
    key: key.to_string(),
    code: code.to_string(),
    vk,
    text: text.map(str::to_string),
  }
}

/// WebDriver key codepoints and plain characters, as DevTools describes them.
fn key_info(c: char) -> KeyInfo {
  match c as u32 {
    0xE003 => named("Backspace", "Backspace", 8, None),
    0xE004 => named("Tab", "Tab", 9, None),
    0xE006 | 0xE007 => named("Enter", "Enter", 13, Some("\r")),
    0xE008 => named("Shift", "ShiftLeft", 16, None),
    0xE009 => named("Control", "ControlLeft", 17, None),
    0xE00A => named("Alt", "AltLeft", 18, None),
    0xE00C => named("Escape", "Escape", 27, None),
    0xE00D => named(" ", "Space", 32, Some(" ")),
    0xE00E => named("PageUp", "PageUp", 33, None),
    0xE00F => named("PageDown", "PageDown", 34, None),
    0xE010 => named("End", "End", 35, None),
    0xE011 => named("Home", "Home", 36, None),
    0xE012 => named("ArrowLeft", "ArrowLeft", 37, None),
    0xE013 => named("ArrowUp", "ArrowUp", 38, None),
    0xE014 => named("ArrowRight", "ArrowRight", 39, None),
    0xE015 => named("ArrowDown", "ArrowDown", 40, None),
    0xE016 => named("Insert", "Insert", 45, None),
    0xE017 => named("Delete", "Delete", 46, None),
    0xE03D => named("Meta", "MetaLeft", 91, None),
    n @ 0xE031..=0xE03C => {
      let f = n - 0xE031 + 1;
      KeyInfo {
        key: format!("F{f}"),
        code: format!("F{f}"),
        vk: 111 + f,
        text: None,
      }
    }
    _ => {
      let text = c.to_string();
      let (code, vk) = if c.is_ascii_alphabetic() {
        (
          format!("Key{}", c.to_ascii_uppercase()),
          c.to_ascii_uppercase() as u32,
        )
      } else if c.is_ascii_digit() {
        (format!("Digit{c}"), c as u32)
      } else {
        (String::new(), c as u32 & 0xFF)
      };
      KeyInfo {
        key: text.clone(),
        code,
        vk,
        text: Some(text),
      }
    }
  }
}
