//! Steps around the browser session itself: cookies as data, waiting for a
//! network response or a download, drag-and-drop, the clipboard and a fresh
//! exit IP in the middle of a run.

use super::behaviors::{cookie_matches, domain_of};
use super::{mouse_path, short, Executor, DEFAULT_ELEMENT_TIMEOUT_MS};
use crate::freenut_automation::scenario::SelectorType;
use base64::Engine as _;
use rand::RngExt;
use serde_json::{json, Value};
use std::time::Duration;

pub(super) const DEFAULT_NETWORK_TIMEOUT_MS: u64 = 30_000;
pub(super) const DEFAULT_DOWNLOAD_TIMEOUT_MS: u64 = 120_000;
/// Bodies longer than this (in characters) are cut before they reach a
/// variable, so one huge JSON does not bloat the run.
const MAX_SAVED_BODY_CHARS: usize = 1_000_000;
/// A response that finished this recently still counts when the step had
/// nothing to click (the previous step probably triggered it).
const RECENT_RESPONSE_MS: u64 = 5_000;

/// Why an event wait woke up.
enum Wake {
  Event(Value),
  Timeout,
  Cancelled,
  Closed,
}

fn cookie_str<'a>(c: &'a Value, key: &str) -> &'a str {
  c.get(key).and_then(Value::as_str).unwrap_or("")
}

fn cookie_bool(c: &Value, key: &str) -> bool {
  c.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn cookie_value(c: &Value) -> &str {
  c.pointer("/value/value")
    .and_then(Value::as_str)
    .unwrap_or("")
}

/// Cookies from `storage.getCookies` kept by site and (exact) name.
pub(super) fn filter_cookies(
  list: Vec<Value>,
  domain: Option<&str>,
  name: Option<&str>,
) -> Vec<Value> {
  let wanted = domain.map(domain_of).filter(|d| !d.is_empty());
  let name = name.map(str::trim).filter(|n| !n.is_empty());
  list
    .into_iter()
    .filter(|c| {
      let domain_ok = match &wanted {
        None => true,
        Some(d) => cookie_matches(cookie_str(c, "domain"), d),
      };
      let name_ok = match name {
        None => true,
        Some(n) => cookie_str(c, "name") == n,
      };
      domain_ok && name_ok
    })
    .collect()
}

/// One cookie as a Netscape cookies.txt line.
fn netscape_line(c: &Value) -> String {
  let domain = cookie_str(c, "domain");
  let include_subdomains = if domain.starts_with('.') {
    "TRUE"
  } else {
    "FALSE"
  };
  let path = match cookie_str(c, "path") {
    "" => "/",
    p => p,
  };
  let secure = if cookie_bool(c, "secure") {
    "TRUE"
  } else {
    "FALSE"
  };
  let expiry = c.get("expiry").and_then(Value::as_i64).unwrap_or(0);
  let prefix = if cookie_bool(c, "httpOnly") {
    "#HttpOnly_"
  } else {
    ""
  };
  format!(
    "{prefix}{domain}\t{include_subdomains}\t{path}\t{secure}\t{expiry}\t{}\t{}",
    cookie_str(c, "name"),
    cookie_value(c)
  )
}

/// Cookies in the format a step asked for: "json" (the importer's and the
/// accounts' format), "netscape", "header" (`a=1; b=2`) or "value" (the
/// value of the first cookie, for one cookie by name).
pub(super) fn export_cookies(list: &[Value], format: &str) -> Result<String, String> {
  match format {
    "netscape" | "txt" => {
      let mut out = String::from("# Netscape HTTP Cookie File\n");
      for c in list {
        out.push_str(&netscape_line(c));
        out.push('\n');
      }
      Ok(out)
    }
    "header" => Ok(
      list
        .iter()
        .map(|c| format!("{}={}", cookie_str(c, "name"), cookie_value(c)))
        .collect::<Vec<_>>()
        .join("; "),
    ),
    "value" => Ok(
      list
        .first()
        .map(|c| cookie_value(c).to_string())
        .unwrap_or_default(),
    ),
    _ => {
      let rows: Vec<Value> = list
        .iter()
        .map(|c| {
          let same_site = match c.get("sameSite").and_then(Value::as_str) {
            Some("strict") => "strict",
            Some("lax") => "lax",
            Some("none") => "no_restriction",
            _ => "unspecified",
          };
          let expiry = c.get("expiry").and_then(Value::as_i64);
          json!({
            "name": cookie_str(c, "name"),
            "value": cookie_value(c),
            "domain": cookie_str(c, "domain"),
            "path": match cookie_str(c, "path") { "" => "/", p => p },
            "secure": cookie_bool(c, "secure"),
            "httpOnly": cookie_bool(c, "httpOnly"),
            "sameSite": same_site,
            "expirationDate": expiry.unwrap_or(0),
            "session": expiry.is_none(),
          })
        })
        .collect();
      serde_json::to_string(&rows).map_err(|e| e.to_string())
    }
  }
}

/// `network.getData` bytes as text.
fn decode_bytes(bytes: &Value) -> Option<String> {
  let value = bytes.get("value").and_then(Value::as_str)?;
  let text = match bytes.get("type").and_then(Value::as_str) {
    Some("base64") => {
      let raw = base64::engine::general_purpose::STANDARD
        .decode(value.as_bytes())
        .ok()?;
      String::from_utf8_lossy(&raw).into_owned()
    }
    _ => value.to_string(),
  };
  Some(text.chars().take(MAX_SAVED_BODY_CHARS).collect())
}

fn now_secs() -> i64 {
  std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|d| d.as_secs() as i64)
    .unwrap_or(0)
}

/// Resource timing of the page: a matching response that already finished
/// (the step before probably triggered it).
const RECENT_RESPONSE_JS: &str = r#"(needle, status, windowMs) => {
  const now = performance.now();
  const entries = performance.getEntriesByType('navigation').concat(performance.getEntriesByType('resource'));
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (needle && !String(e.name).includes(needle)) continue;
    if (!e.responseEnd || now - e.responseEnd > windowMs) continue;
    const code = typeof e.responseStatus === 'number' ? e.responseStatus : 0;
    if (status && code !== status) continue;
    return { url: String(e.name), status: code };
  }
  return null;
}"#;

/// Notes whether a native HTML5 drag started (`arm` resets, `check` reads).
const DRAG_WATCH_JS: &str = r#"(mode) => {
  if (mode === 'arm') {
    window.__fnDragSeen = false;
    if (!window.__fnDragHooked) {
      window.__fnDragHooked = true;
      document.addEventListener('dragstart', () => { window.__fnDragSeen = true; }, true);
    }
    return true;
  }
  return !!window.__fnDragSeen;
}"#;

/// HTML5 drag-and-drop events between the elements under two points, for
/// pages whose `draggable` elements ignore synthetic pointer drags.
const HTML5_DRAG_JS: &str = r#"(fx, fy, tx, ty, force) => {
  const src = document.elementFromPoint(fx, fy);
  const dst = document.elementFromPoint(tx, ty);
  if (!src || !dst) return 'missing';
  const draggable = src.closest('[draggable="true"]');
  if (!draggable && !force) return 'not-draggable';
  const from = draggable || src;
  const dt = new DataTransfer();
  const fire = (el, type, x, y) => {
    const ev = new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, dataTransfer: dt });
    el.dispatchEvent(ev);
    return ev;
  };
  fire(from, 'dragstart', fx, fy);
  fire(dst, 'dragenter', tx, ty);
  fire(dst, 'dragover', tx, ty);
  fire(dst, 'drop', tx, ty);
  fire(from, 'dragend', tx, ty);
  return 'html5';
}"#;

/// Writes text (or the current selection) to the clipboard, keeping focus
/// and selection where they were.
const CLIPBOARD_COPY_JS: &str = r#"async (text) => {
  const sel = window.getSelection();
  const value = (text === null || text === undefined || text === '') ? (sel ? sel.toString() : '') : String(text);
  let how = '';
  try { await navigator.clipboard.writeText(value); how = 'clipboard'; } catch (e) {}
  if (!how) {
    const active = document.activeElement;
    const ranges = [];
    if (sel) for (let i = 0; i < sel.rangeCount; i++) ranges.push(sel.getRangeAt(i));
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:-1000px;left:0;opacity:0';
    (document.body || document.documentElement).appendChild(ta);
    ta.select();
    try { if (document.execCommand('copy')) how = 'execCommand'; } catch (e) {}
    ta.remove();
    if (active && typeof active.focus === 'function') active.focus();
    if (sel) { sel.removeAllRanges(); ranges.forEach((r) => sel.addRange(r)); }
  }
  return { text: value, how };
}"#;

/// A paste into the focused element: a real `paste` event first (sites that
/// handle it themselves get the text), then the default insertion.
const CLIPBOARD_PASTE_JS: &str = r#"(text) => {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  if (!el || el === document.body || el === document.documentElement) return 'no-focus';
  const dt = new DataTransfer();
  dt.setData('text/plain', text);
  const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, composed: true, clipboardData: dt });
  if (!el.dispatchEvent(ev)) return 'handled';
  try { if (document.execCommand('insertText', false, text)) return 'inserted'; } catch (e) {}
  if ('value' in el && typeof el.setRangeText === 'function') {
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    el.setRangeText(text, start, end, 'end');
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: text }));
    return 'value';
  }
  return 'failed';
}"#;

impl Executor {
  async fn all_cookies(&self) -> Result<Vec<Value>, String> {
    let result = self.bidi("storage.getCookies", json!({})).await?;
    Ok(
      result
        .get("cookies")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default(),
    )
  }

  /// Cookies (filtered) in `format`, plus how many there were.
  pub(super) async fn cookies_text(
    &self,
    domain: Option<&str>,
    name: Option<&str>,
    format: &str,
  ) -> Result<(String, usize), String> {
    let list = filter_cookies(self.all_cookies().await?, domain, name);
    let text = export_cookies(&list, format)?;
    Ok((text, list.len()))
  }

  /// Put cookies from a JSON export, a Netscape cookies.txt or a
  /// `name=value; ...` line (with `site`) into the browser. Returns how many
  /// the browser took and how many it refused.
  pub(super) async fn import_cookies(
    &self,
    input: &str,
    site: Option<&str>,
  ) -> Result<(usize, usize), String> {
    let parsed = crate::cookie_paste::parse_paste(input, site);
    if parsed.site_required {
      return Err(
        "These cookies are plain name=value pairs: fill in the site to attach them to".to_string(),
      );
    }
    if parsed.cookies.is_empty() {
      let codes: Vec<String> = parsed
        .issues
        .iter()
        .filter(|i| matches!(i.severity, crate::cookie_paste::IssueSeverity::Error))
        .map(|i| i.code.clone())
        .collect();
      return Err(if codes.is_empty() {
        "No cookies found in the text".to_string()
      } else {
        format!("No cookies imported: {}", codes.join(", "))
      });
    }
    let now = now_secs();
    let mut set = 0usize;
    let mut refused = 0usize;
    for c in &parsed.cookies {
      if c.expires != 0 && c.expires <= now {
        continue;
      }
      let path = if c.path.is_empty() {
        "/"
      } else {
        c.path.as_str()
      };
      let mut cookie = json!({
        "name": c.name,
        "value": { "type": "string", "value": c.value },
        "domain": c.domain,
        "path": path,
        "httpOnly": c.is_http_only,
        "secure": c.is_secure,
      });
      match c.same_site {
        2 => cookie["sameSite"] = json!("strict"),
        1 => cookie["sameSite"] = json!("lax"),
        0 => cookie["sameSite"] = json!("none"),
        _ => {}
      }
      if c.expires > 0 {
        cookie["expiry"] = json!(c.expires);
      }
      match self
        .bidi("storage.setCookie", json!({ "cookie": cookie }))
        .await
      {
        Ok(_) => set += 1,
        Err(error) if error == "Cancelled" => return Err(error),
        Err(error) => {
          refused += 1;
          if refused <= 3 {
            self.reporter.log(
              "warn",
              format!(
                "Cookie {} for {} was not accepted: {}",
                c.name,
                c.domain,
                short(&error, 160)
              ),
            );
          }
        }
      }
    }
    Ok((set, refused))
  }

  /// Delete cookies of a site and/or by name (all of them with neither).
  pub(super) async fn delete_cookies(
    &self,
    domain: Option<&str>,
    name: Option<&str>,
  ) -> Result<usize, String> {
    let list = filter_cookies(self.all_cookies().await?, domain, name);
    if domain.is_none() && name.is_none() {
      self.bidi("storage.deleteCookies", json!({})).await?;
      return Ok(list.len());
    }
    for c in &list {
      self
        .bidi(
          "storage.deleteCookies",
          json!({
            "filter": {
              "name": cookie_str(c, "name"),
              "domain": cookie_str(c, "domain"),
              "path": match cookie_str(c, "path") { "" => "/", p => p },
            }
          }),
        )
        .await?;
    }
    Ok(list.len())
  }

  async fn click_selector(
    &mut self,
    selector: &str,
    selector_type: SelectorType,
  ) -> Result<(), String> {
    self.approach(selector, selector_type, None, None).await?;
    self.click_here(0, false).await
  }

  /// `session.subscribe`, returning the subscription id when the browser
  /// hands one out (needed to unsubscribe precisely).
  async fn subscribe_events(&self, events: &[&str]) -> Result<Option<String>, String> {
    let result = self
      .bidi("session.subscribe", json!({ "events": events }))
      .await?;
    Ok(
      result
        .get("subscription")
        .and_then(Value::as_str)
        .map(str::to_string),
    )
  }

  async fn unsubscribe_events(&self, id: Option<String>, events: &[&str]) {
    let params = match id {
      Some(id) => json!({ "subscriptions": [id] }),
      None => json!({ "events": events }),
    };
    let _ = self.client.send("session.unsubscribe", params).await;
  }

  async fn next_event(
    &self,
    events: &mut tokio::sync::mpsc::UnboundedReceiver<Value>,
    deadline: tokio::time::Instant,
  ) -> Wake {
    tokio::select! {
      _ = self.cancel.cancelled() => Wake::Cancelled,
      _ = tokio::time::sleep_until(deadline) => Wake::Timeout,
      event = events.recv() => match event {
        Some(event) => Wake::Event(event),
        None => Wake::Closed,
      },
    }
  }

  /// Wait for a network response whose address contains `needle` (and with
  /// `status`). With `click` the element is clicked once the listener is on,
  /// so a fast response cannot slip by. Returns (url, status, body).
  pub(super) async fn wait_for_response(
    &mut self,
    needle: &str,
    status: Option<u16>,
    click: Option<(&str, SelectorType)>,
    timeout_ms: u64,
    save_body: bool,
  ) -> Result<(String, u16, Option<String>), String> {
    let needle = needle.trim().to_string();
    if click.is_none() {
      let recent = self
        .js(
          RECENT_RESPONSE_JS,
          json!([needle, status.unwrap_or(0), RECENT_RESPONSE_MS]),
          false,
        )
        .await
        .ok()
        .filter(|v| v.is_object());
      if let Some(hit) = recent {
        let url = hit
          .get("url")
          .and_then(Value::as_str)
          .unwrap_or("")
          .to_string();
        let code = hit.get("status").and_then(Value::as_u64).unwrap_or(0) as u16;
        if save_body {
          self.reporter.log(
            "info",
            "The response came before this step, so its body is not available: set an element to click in the step to catch it".to_string(),
          );
        }
        return Ok((url, code, None));
      }
    }

    let names = ["network.responseCompleted"];
    let mut events = self.client.events();
    let subscription = self.subscribe_events(&names).await.map_err(|e| {
      format!(
        "This browser does not report network responses ({})",
        short(&e, 160)
      )
    })?;
    let collector = if save_body {
      let added = self
        .client
        .send(
          "network.addDataCollector",
          json!({ "dataTypes": ["response"], "maxEncodedDataSize": 20_000_000 }),
        )
        .await;
      match added {
        Ok(result) => result
          .get("collector")
          .and_then(Value::as_str)
          .map(str::to_string),
        Err(_) => {
          self.reporter.log(
            "info",
            "This browser does not hand out response bodies: only the address and status are saved"
              .to_string(),
          );
          None
        }
      }
    } else {
      None
    };

    let clicked = match click {
      Some((selector, selector_type)) => self.click_selector(selector, selector_type).await,
      None => Ok(()),
    };

    let found = match clicked {
      Err(error) => Err(error),
      Ok(()) => {
        let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
        loop {
          match self.next_event(&mut events, deadline).await {
            Wake::Event(event) => {
              if event.get("method").and_then(Value::as_str) != Some("network.responseCompleted") {
                continue;
              }
              let params = &event["params"];
              let url = params
                .pointer("/response/url")
                .and_then(Value::as_str)
                .or_else(|| params.pointer("/request/url").and_then(Value::as_str))
                .unwrap_or("")
                .to_string();
              if !needle.is_empty() && !url.contains(&needle) {
                continue;
              }
              let code = params
                .pointer("/response/status")
                .and_then(Value::as_u64)
                .unwrap_or(0) as u16;
              if let Some(want) = status {
                if code != want {
                  continue;
                }
              }
              let request = params
                .pointer("/request/request")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
              break Ok((url, code, request));
            }
            Wake::Timeout => {
              break Err(format!(
                "No response matching \"{needle}\" within {} s",
                timeout_ms / 1000
              ))
            }
            Wake::Cancelled => break Err("Cancelled".to_string()),
            Wake::Closed => break Err("The browser stopped sending events".to_string()),
          }
        }
      }
    };

    let body = match (&found, &collector) {
      (Ok((_, _, request)), Some(collector)) if !request.is_empty() => {
        match self
          .client
          .send(
            "network.getData",
            json!({ "dataType": "response", "request": request, "collector": collector }),
          )
          .await
        {
          Ok(data) => decode_bytes(&data["bytes"]),
          Err(error) => {
            self.reporter.log(
              "info",
              format!("Response body unavailable: {}", short(&error, 160)),
            );
            None
          }
        }
      }
      _ => None,
    };
    if let Some(collector) = collector {
      let _ = self
        .client
        .send(
          "network.removeDataCollector",
          json!({ "collector": collector }),
        )
        .await;
    }
    self.unsubscribe_events(subscription, &names).await;
    let (url, code, _) = found?;
    Ok((url, code, body))
  }

  /// Wait for a download to finish (or, where the browser only reports the
  /// start, to begin). With `click` the element is clicked once the
  /// listener is on. Returns (file path or name, url).
  pub(super) async fn wait_for_download(
    &mut self,
    click: Option<(&str, SelectorType)>,
    timeout_ms: u64,
  ) -> Result<(String, String), String> {
    let both = [
      "browsingContext.downloadWillBegin",
      "browsingContext.downloadEnd",
    ];
    let mut events = self.client.events();
    let (subscription, names): (Option<String>, &[&str]) = match self.subscribe_events(&both).await
    {
      Ok(id) => (id, &both[..]),
      Err(error) if error == "Cancelled" => return Err(error),
      Err(_) => {
        let id = self.subscribe_events(&both[..1]).await.map_err(|e| {
          format!(
            "This browser does not report downloads ({})",
            short(&e, 160)
          )
        })?;
        (id, &both[..1])
      }
    };
    let end_reported = names.len() == 2;

    let clicked = match click {
      Some((selector, selector_type)) => self.click_selector(selector, selector_type).await,
      None => Ok(()),
    };

    let result = match clicked {
      Err(error) => Err(error),
      Ok(()) => {
        let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
        // (navigation id, suggested file name, url) of the download seen starting.
        let mut started: Option<(String, String, String)> = None;
        loop {
          match self.next_event(&mut events, deadline).await {
            Wake::Event(event) => {
              let method = event.get("method").and_then(Value::as_str).unwrap_or("");
              let params = &event["params"];
              let navigation = params
                .get("navigation")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
              let url = params
                .get("url")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
              if method == "browsingContext.downloadWillBegin" {
                let name = params
                  .get("suggestedFilename")
                  .and_then(Value::as_str)
                  .unwrap_or("")
                  .to_string();
                self
                  .reporter
                  .log("info", format!("Download started: {name}"));
                if !end_reported {
                  break Ok((name, url));
                }
                started = Some((navigation, name, url));
              } else if method == "browsingContext.downloadEnd" {
                if let Some((id, _, _)) = &started {
                  if !id.is_empty() && !navigation.is_empty() && *id != navigation {
                    continue;
                  }
                }
                if params.get("status").and_then(Value::as_str) == Some("canceled") {
                  break Err("The download was cancelled".to_string());
                }
                let path = params
                  .get("filepath")
                  .and_then(Value::as_str)
                  .map(str::to_string)
                  .filter(|p| !p.is_empty())
                  .or_else(|| started.as_ref().map(|(_, name, _)| name.clone()))
                  .unwrap_or_default();
                let url = if url.is_empty() {
                  started
                    .as_ref()
                    .map(|(_, _, u)| u.clone())
                    .unwrap_or_default()
                } else {
                  url
                };
                break Ok((path, url));
              }
            }
            Wake::Timeout => {
              break Err(match &started {
                Some((_, name, _)) => format!(
                  "The download {name} started but did not finish within {} s",
                  timeout_ms / 1000
                ),
                None => format!("No download started within {} s", timeout_ms / 1000),
              })
            }
            Wake::Cancelled => break Err("Cancelled".to_string()),
            Wake::Closed => break Err("The browser stopped sending events".to_string()),
          }
        }
      }
    };
    self.unsubscribe_events(subscription, names).await;
    result
  }

  /// Press on `source`, carry it along a human path and release it over
  /// `target`. Mode "auto" adds HTML5 drag events when the page's
  /// `draggable` element did not react to the pointer, "html5" always adds
  /// them, "pointer" never does.
  #[allow(clippy::too_many_arguments)]
  pub(super) async fn drag_and_drop(
    &mut self,
    source: &str,
    source_type: SelectorType,
    target: &str,
    target_type: SelectorType,
    timeout_ms: Option<u64>,
    mode: &str,
  ) -> Result<(), String> {
    let timeout = timeout_ms.unwrap_or(DEFAULT_ELEMENT_TIMEOUT_MS);
    // Both ends must be there before the button goes down.
    self
      .wait_element(target, target_type, None, "visible", timeout)
      .await?;
    let from = self.approach(source, source_type, None, timeout_ms).await?;
    let rect = self.scroll_into_view(target, target_type, None).await?;
    let to = (rect.x + rect.w / 2.0, rect.y + rect.h / 2.0);
    let start = self.mouse.unwrap_or(from);
    if mode != "pointer" {
      let _ = self.js(DRAG_WATCH_JS, json!(["arm"]), false).await;
    }
    let actions = {
      let mut rng = rand::rng();
      let nudge = (
        (start.0 + rng.random_range(4.0..9.0)).clamp(0.0, self.viewport.0 - 1.0),
        (start.1 + rng.random_range(3.0..7.0)).clamp(0.0, self.viewport.1 - 1.0),
      );
      let mut actions = vec![
        json!({ "type": "pointerDown", "button": 0 }),
        json!({ "type": "pause", "duration": rng.random_range(90..220) }),
        // Many drag libraries only start after the pointer moved a few pixels.
        json!({ "type": "pointerMove", "x": nudge.0.round() as i64, "y": nudge.1.round() as i64, "duration": rng.random_range(40..90) }),
      ];
      actions.extend(mouse_path(
        nudge,
        to,
        self.viewport,
        rect.w.min(rect.h).max(1.0),
        self.tempo,
      ));
      actions.push(json!({ "type": "pause", "duration": rng.random_range(120..280) }));
      actions.push(json!({ "type": "pointerUp", "button": 0 }));
      actions
    };
    self
      .perform(json!({
        "type": "pointer",
        "id": "mouse",
        "parameters": { "pointerType": "mouse" },
        "actions": actions,
      }))
      .await?;
    self.mouse = Some((
      to.0.clamp(0.0, self.viewport.0 - 1.0),
      to.1.clamp(0.0, self.viewport.1 - 1.0),
    ));
    if mode == "pointer" {
      return Ok(());
    }
    let native = self
      .js(DRAG_WATCH_JS, json!(["check"]), false)
      .await
      .ok()
      .and_then(|v| v.as_bool())
      .unwrap_or(false);
    if mode == "html5" || !native {
      let how = self
        .js(
          HTML5_DRAG_JS,
          json!([start.0, start.1, to.0, to.1, mode == "html5"]),
          false,
        )
        .await?;
      if how.as_str() == Some("missing") {
        return Err("Nothing to drag or drop at the element's position".to_string());
      }
    }
    Ok(())
  }

  /// Copy `text` (or the page's current selection when empty) to the
  /// clipboard. The text is also kept in `{{clipboard}}`, which is private:
  /// it never reaches run results.
  pub(super) async fn clipboard_copy(&mut self, text: Option<&str>) -> Result<String, String> {
    let result = self
      .js(CLIPBOARD_COPY_JS, json!([text.unwrap_or("")]), false)
      .await?;
    let copied = result
      .get("text")
      .and_then(Value::as_str)
      .unwrap_or("")
      .to_string();
    let how = result.get("how").and_then(Value::as_str).unwrap_or("");
    if how.is_empty() {
      self.reporter.log(
        "info",
        "The page refused the system clipboard; the text is kept for clipboard_paste".to_string(),
      );
    }
    self.vars.insert("clipboard".to_string(), copied.clone());
    self.private_inputs.insert("clipboard".to_string());
    Ok(copied)
  }

  /// Paste into `selector` (clicked first) or the focused element. Without
  /// `keyboard` the text (default `{{clipboard}}`) arrives as a real `paste`
  /// event, so parallel runs never take each other's clipboard; with it the
  /// system shortcut pastes whatever the system clipboard holds.
  pub(super) async fn clipboard_paste(
    &mut self,
    selector: Option<(&str, SelectorType)>,
    text: Option<String>,
    keyboard: bool,
  ) -> Result<(), String> {
    if let Some((selector, selector_type)) = selector {
      self.click_selector(selector, selector_type).await?;
      self.human_pause(80, 200).await?;
    }
    if keyboard {
      if let Some(text) = text.as_deref() {
        self.clipboard_copy(Some(text)).await?;
      }
      let modifier = if cfg!(target_os = "macos") {
        "\u{E03D}"
      } else {
        "\u{E009}"
      };
      return self
        .press_keys(&[modifier.to_string(), "v".to_string()], 70)
        .await;
    }
    let text = text
      .or_else(|| self.vars.get("clipboard").cloned())
      .unwrap_or_default();
    if text.is_empty() {
      return Err("Nothing to paste: copy something first or fill in the text".to_string());
    }
    let how = self.js(CLIPBOARD_PASTE_JS, json!([text]), false).await?;
    match how.as_str() {
      Some("no-focus") => Err("Nothing is focused: set the field to paste into".to_string()),
      Some("failed") => Err("The focused element does not take text".to_string()),
      _ => Ok(()),
    }
  }

  /// Ask the profile's proxy provider for a new exit IP (the proxy's
  /// rotation link) and give the new address a moment to come up.
  pub(super) async fn rotate_ip(&mut self, wait_ms: u64) -> Result<(), String> {
    let profile_id = self.profile_id.clone();
    let proxy_id = tauri::async_runtime::spawn_blocking(move || {
      crate::profile::ProfileManager::instance()
        .list_profiles()
        .ok()
        .and_then(|all| all.into_iter().find(|p| p.id.to_string() == profile_id))
        .and_then(|p| p.proxy_id)
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(proxy_id) = proxy_id else {
      return Err("This profile has no saved proxy to rotate".to_string());
    };
    let result = tokio::select! {
      _ = self.cancel.cancelled() => return Err("Cancelled".to_string()),
      r = crate::proxy_rotation::rotate(&proxy_id) => r?,
    };
    if let Some(error) = result.error.as_deref().filter(|e| !e.is_empty()) {
      return Err(format!("The proxy did not confirm a new IP: {error}"));
    }
    self.reporter.log(
      "info",
      format!("New IP requested ({} ms)", result.elapsed_ms),
    );
    if wait_ms > 0 {
      self.sleep_ms(wait_ms).await?;
    }
    Ok(())
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn cookie(name: &str, domain: &str, http_only: bool) -> Value {
    json!({
      "name": name,
      "value": { "type": "string", "value": "v" },
      "domain": domain,
      "path": "/",
      "secure": true,
      "httpOnly": http_only,
      "sameSite": "lax",
      "expiry": 2_000_000_000i64,
    })
  }

  #[test]
  fn filters_by_site_and_name() {
    let list = vec![
      cookie("a", ".example.com", false),
      cookie("b", "shop.example.com", false),
      cookie("a", "other.org", false),
    ];
    assert_eq!(
      filter_cookies(list.clone(), Some("https://example.com/x"), None).len(),
      2
    );
    assert_eq!(filter_cookies(list.clone(), None, Some("a")).len(), 2);
    assert_eq!(
      filter_cookies(list, Some("example.com"), Some("a")).len(),
      1
    );
  }

  #[test]
  fn exports_every_format() {
    let list = vec![
      cookie("a", ".example.com", true),
      cookie("b", "example.com", false),
    ];
    assert_eq!(export_cookies(&list, "header").unwrap(), "a=v; b=v");
    assert_eq!(export_cookies(&list, "value").unwrap(), "v");
    let txt = export_cookies(&list, "netscape").unwrap();
    assert!(txt.contains("#HttpOnly_.example.com\tTRUE\t/\tTRUE\t2000000000\ta\tv"));
    assert!(txt.contains("\nexample.com\tFALSE\t/\tTRUE"));
    let parsed: Vec<Value> = serde_json::from_str(&export_cookies(&list, "json").unwrap()).unwrap();
    assert_eq!(parsed[0]["sameSite"], "lax");
    assert_eq!(parsed[0]["session"], false);
  }

  #[test]
  fn decodes_response_bytes() {
    assert_eq!(
      decode_bytes(&json!({ "type": "string", "value": "ok" })).as_deref(),
      Some("ok")
    );
    assert_eq!(
      decode_bytes(&json!({ "type": "base64", "value": "b2s=" })).as_deref(),
      Some("ok")
    );
  }
}
