//! Minimal WebDriver BiDi client for Camoufox (Firefox).
//!
//! Firefox serves BiDi on `ws://127.0.0.1:<port>/session` when started with
//! `--remote-debugging-port`. Only one BiDi session may exist at a time, so a
//! scenario run and an external Puppeteer/Selenium client can't share a
//! browser simultaneously.

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, oneshot, Mutex};
use tokio_tungstenite::tungstenite::Message;

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>;

/// Default budget of one BiDi command.
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(60);

type EventSink = Arc<std::sync::Mutex<Option<mpsc::UnboundedSender<Value>>>>;

pub struct BidiClient {
  /// Set when the browser is Chromium-based: the commands are translated to
  /// the DevTools protocol (`cdp_bidi`) instead of sent over BiDi.
  cdp: Option<Arc<super::cdp_bidi::CdpBridge>>,
  tx: mpsc::UnboundedSender<String>,
  pending: Pending,
  next_id: AtomicU64,
  closed: Arc<std::sync::atomic::AtomicBool>,
  events: EventSink,
  pub port: u16,
}

impl BidiClient {
  /// Connect to the BiDi endpoint on `port` and open a session. Retries
  /// until `patience` runs out because a freshly launched browser needs a
  /// moment before it listens.
  pub async fn connect(port: u16, patience: Duration) -> Result<Self, String> {
    let url = format!("ws://127.0.0.1:{port}/session");
    let deadline = tokio::time::Instant::now() + patience;
    let socket = loop {
      if let Some(ws_url) = super::cdp_bidi::probe(port).await {
        let bridge = super::cdp_bidi::CdpBridge::connect(&ws_url).await?;
        let (tx, _rx) = mpsc::unbounded_channel::<String>();
        return Ok(Self {
          cdp: Some(bridge),
          tx,
          pending: Arc::new(Mutex::new(HashMap::new())),
          next_id: AtomicU64::new(1),
          closed: Arc::new(std::sync::atomic::AtomicBool::new(false)),
          events: Arc::new(std::sync::Mutex::new(None)),
          port,
        });
      }
      match tokio_tungstenite::connect_async(url.as_str()).await {
        Ok((socket, _)) => break socket,
        Err(e) => {
          if tokio::time::Instant::now() >= deadline {
            return Err(format!(
              "Could not connect to WebDriver BiDi on port {port}: {e}"
            ));
          }
          tokio::time::sleep(Duration::from_millis(400)).await;
        }
      }
    };

    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
    let closed = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let events: EventSink = Arc::new(std::sync::Mutex::new(None));

    // Writer
    tokio::spawn(async move {
      while let Some(frame) = rx.recv().await {
        if sink.send(Message::Text(frame.into())).await.is_err() {
          break;
        }
      }
      let _ = sink.close().await;
    });

    // Reader
    let reader_pending = pending.clone();
    let reader_closed = closed.clone();
    let reader_events = events.clone();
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
        let Some(id) = value.get("id").and_then(Value::as_u64) else {
          if value.get("type").and_then(Value::as_str) == Some("event") {
            if let Ok(sink) = reader_events.lock() {
              if let Some(sink) = sink.as_ref() {
                let _ = sink.send(value);
              }
            }
          }
          continue;
        };
        let reply = reader_pending.lock().await.remove(&id);
        if let Some(reply) = reply {
          let result = if value.get("type").and_then(Value::as_str) == Some("error") {
            Err(format!(
              "{}: {}",
              value
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("error"),
              value.get("message").and_then(Value::as_str).unwrap_or("")
            ))
          } else {
            Ok(value.get("result").cloned().unwrap_or_else(|| json!({})))
          };
          let _ = reply.send(result);
        }
      }
      reader_closed.store(true, Ordering::SeqCst);
      if let Ok(mut sink) = reader_events.lock() {
        sink.take();
      }
      // Fail everything still waiting.
      let mut pending = reader_pending.lock().await;
      for (_, reply) in pending.drain() {
        let _ = reply.send(Err("Browser connection closed".to_string()));
      }
    });

    let client = Self {
      cdp: None,
      tx,
      pending,
      next_id: AtomicU64::new(1),
      closed,
      events,
      port,
    };
    client
      .send(
        "session.new",
        json!({
          "capabilities": {
            "alwaysMatch": {
              "acceptInsecureCerts": true,
              "unhandledPromptBehavior": { "default": "ignore" }
            }
          }
        }),
      )
      .await
      .map_err(|e| {
        if e.contains("session not created") || e.contains("Maximum number of active sessions") {
          "The browser already has an automation client attached (only one WebDriver BiDi session is allowed). Disconnect it and try again.".to_string()
        } else {
          e
        }
      })?;
    Ok(client)
  }

  /// Receive every BiDi event from now on (`script.message`,
  /// `browsingContext.*`, ...). Only the latest receiver gets them.
  pub fn events(&self) -> mpsc::UnboundedReceiver<Value> {
    if let Some(cdp) = &self.cdp {
      return cdp.events();
    }
    let (tx, rx) = mpsc::unbounded_channel();
    if let Ok(mut sink) = self.events.lock() {
      *sink = Some(tx);
    }
    rx
  }

  /// Subscribe the session to BiDi events.
  pub async fn subscribe(&self, events: &[&str]) -> Result<(), String> {
    self
      .send("session.subscribe", json!({ "events": events }))
      .await
      .map(|_| ())
  }

  pub fn is_closed(&self) -> bool {
    if let Some(cdp) = &self.cdp {
      return cdp.is_closed();
    }
    self.closed.load(Ordering::SeqCst)
  }

  pub async fn send(&self, method: &str, params: Value) -> Result<Value, String> {
    self.send_timeout(method, params, DEFAULT_TIMEOUT).await
  }

  pub async fn send_timeout(
    &self,
    method: &str,
    params: Value,
    timeout: Duration,
  ) -> Result<Value, String> {
    if self.is_closed() {
      return Err("Browser connection closed".to_string());
    }
    if let Some(cdp) = &self.cdp {
      return cdp.send_timeout(method, params, timeout).await;
    }
    let id = self.next_id.fetch_add(1, Ordering::SeqCst);
    let (reply_tx, reply_rx) = oneshot::channel();
    self.pending.lock().await.insert(id, reply_tx);
    let frame = json!({ "id": id, "method": method, "params": params }).to_string();
    if self.tx.send(frame).is_err() {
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

  /// End the session so another client can attach afterwards.
  pub async fn end(&self) {
    let _ = self
      .send_timeout("session.end", json!({}), Duration::from_secs(5))
      .await;
  }

  /// Top-level browsing contexts (tabs), in order.
  pub async fn top_level_contexts(&self) -> Result<Vec<(String, String)>, String> {
    let tree = self
      .send("browsingContext.getTree", json!({ "maxDepth": 0 }))
      .await?;
    Ok(
      tree
        .get("contexts")
        .and_then(Value::as_array)
        .map(|contexts| {
          contexts
            .iter()
            .filter_map(|c| {
              Some((
                c.get("context")?.as_str()?.to_string(),
                c.get("url")
                  .and_then(Value::as_str)
                  .unwrap_or("")
                  .to_string(),
              ))
            })
            .collect()
        })
        .unwrap_or_default(),
    )
  }
}

/// Convert a BiDi `RemoteValue` into plain JSON.
pub fn remote_to_json(value: &Value) -> Value {
  let kind = value.get("type").and_then(Value::as_str).unwrap_or("");
  let inner = value.get("value");
  match kind {
    "string" | "boolean" => inner.cloned().unwrap_or(Value::Null),
    "number" => match inner {
      Some(Value::String(special)) => Value::String(special.clone()),
      Some(v) => v.clone(),
      None => Value::Null,
    },
    "bigint" => inner.cloned().unwrap_or(Value::Null),
    "null" | "undefined" => Value::Null,
    "array" | "set" | "nodelist" | "htmlcollection" => Value::Array(
      inner
        .and_then(Value::as_array)
        .map(|items| items.iter().map(remote_to_json).collect())
        .unwrap_or_default(),
    ),
    "object" | "map" => {
      let mut map = serde_json::Map::new();
      if let Some(pairs) = inner.and_then(Value::as_array) {
        for pair in pairs {
          if let Some(pair) = pair.as_array() {
            if pair.len() == 2 {
              let key = match &pair[0] {
                Value::String(k) => k.clone(),
                other => remote_to_json(other).to_string(),
              };
              map.insert(key, remote_to_json(&pair[1]));
            }
          }
        }
      }
      Value::Object(map)
    }
    "date" | "regexp" | "json" => inner.cloned().unwrap_or(Value::Null),
    other => Value::String(format!("[{other}]")),
  }
}

/// Open `url` in a new tab of the browser listening on `port`.
pub async fn open_tab(port: u16, url: &str) -> Result<(), String> {
  let client = BidiClient::connect(port, Duration::from_secs(5)).await?;
  let created = client
    .send("browsingContext.create", json!({ "type": "tab" }))
    .await;
  let result = match created {
    Ok(created) => {
      let context = created
        .get("context")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
      client
        .send(
          "browsingContext.navigate",
          json!({ "context": context, "url": url, "wait": "none" }),
        )
        .await
        .map(|_| ())
    }
    Err(e) => Err(e),
  };
  client.end().await;
  result
}
