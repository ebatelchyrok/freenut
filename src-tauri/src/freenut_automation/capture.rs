//! Watches what a person does in a Camoufox window: clicks, keys, typing,
//! scrolling, page changes and tabs. Shared by the synchronizer (mirrors it
//! to other profiles live) and the recorder (turns it into scenario steps).
//!
//! A preload script in an isolated sandbox reports trusted DOM events over a
//! WebDriver BiDi channel, so page scripts can neither see the listeners nor
//! fake the events.

use super::bidi::{remote_to_json, BidiClient};
use serde_json::{json, Value};

pub const SANDBOX: &str = "freenut-capture";

const CAPTURE_JS: &str = r##"(send) => {
  try { if (window.top !== window) return; } catch (e) { return; }
  if (window.__freenutCapture) return;
  window.__freenutCapture = true;
  const MODE = "__MODE__";
  const post = (msg) => { try { send(JSON.stringify(msg)); } catch (e) {} };
  const esc = (v) => (window.CSS && CSS.escape) ? CSS.escape(v) : String(v).replace(/[^a-zA-Z0-9_-]/g, (c) => "\\" + c);
  const quote = (v) => '"' + String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  const unique = (sel) => { try { return document.querySelectorAll(sel).length === 1; } catch (e) { return false; } };
  const stableId = (id) => !!id && id.length < 60 && !/\d{4,}|[0-9a-f]{10,}|^:|^(ember|react|mui|radix|headlessui)/i.test(id);
  const ATTRS = ["data-testid", "data-test", "data-qa", "data-cy", "name", "aria-label", "placeholder", "title", "alt"];
  const selectorFor = (el) => {
    if (!el || el.nodeType !== 1) return "";
    const tag = el.tagName.toLowerCase();
    if (stableId(el.id) && unique("#" + esc(el.id))) return "#" + esc(el.id);
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (v && v.length < 80) { const s = tag + "[" + a + "=" + quote(v) + "]"; if (unique(s)) return s; }
    }
    if (tag === "a") {
      const href = el.getAttribute("href");
      if (href && href.length < 150 && !/^javascript:/i.test(href)) { const s = "a[href=" + quote(href) + "]"; if (unique(s)) return s; }
    }
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      if (node !== el && stableId(node.id) && unique("#" + esc(node.id))) { parts.unshift("#" + esc(node.id)); break; }
      let part = node.tagName.toLowerCase();
      const parent = node.parentElement;
      if (parent) {
        const same = Array.prototype.filter.call(parent.children, (c) => c.tagName === node.tagName);
        if (same.length > 1) part += ":nth-of-type(" + (same.indexOf(node) + 1) + ")";
      }
      parts.unshift(part);
      if (node === document.body) break;
      const sel = parts.join(" > ");
      if (parts.length > 1 && unique(sel)) return sel;
      node = parent;
    }
    return parts.join(" > ") || tag;
  };
  const INTERACTIVE = 'a,button,input,textarea,select,label,summary,[role="button"],[role="link"],[role="menuitem"],[role="tab"],[role="checkbox"],[role="radio"],[role="option"],[role="switch"],[onclick],[contenteditable="true"],[contenteditable=""]';
  const targetOf = (node) => {
    let el = node && node.nodeType === 1 ? node : node && node.parentElement;
    const hit = el && el.closest ? el.closest(INTERACTIVE) : null;
    return hit || el;
  };
  const isField = (el) => !!el && el.nodeType === 1 && (el.isContentEditable || el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !/^(button|submit|reset|checkbox|radio|file|image|range|color)$/i.test(el.type || "")));
  const label = (el) => ((el.innerText || el.value || el.getAttribute("aria-label") || el.getAttribute("title") || "") + "").trim().replace(/\s+/g, " ").slice(0, 60);
  let lastKeyAt = 0, lastLabel = null, lastLabelAt = 0;

  document.addEventListener("click", (e) => {
    if (!e.isTrusted || e.button !== 0) return;
    const el = targetOf(e.target);
    if (!el || el.tagName === "SELECT" || el.tagName === "OPTION" || el.tagName === "HTML") return;
    const now = Date.now();
    if (e.detail === 0 && now - lastKeyAt < 150) return;
    if (lastLabel && now - lastLabelAt < 150 && lastLabel.control === el) return;
    if (el.tagName === "LABEL") { lastLabel = el; lastLabelAt = now; }
    const r = el.getBoundingClientRect();
    post({ t: "click", sel: selectorFor(el), rx: r.width ? (e.clientX - r.left) / r.width : 0.5,
      ry: r.height ? (e.clientY - r.top) / r.height : 0.5, vx: e.clientX / innerWidth, vy: e.clientY / innerHeight,
      text: label(el), tag: el.tagName.toLowerCase(), field: isField(el), url: location.href });
  }, true);

  document.addEventListener("keydown", (e) => {
    if (!e.isTrusted || e.isComposing || /^(Dead|Process|Unidentified|Control|Shift|Alt|AltGraph|Meta|CapsLock|NumLock|OS)$/.test(e.key)) return;
    lastKeyAt = Date.now();
    const el = document.activeElement;
    const altGr = e.ctrlKey && e.altKey && e.key.length === 1;
    post({ t: "key", key: e.key, ctrl: e.ctrlKey && !altGr, alt: e.altKey && !altGr, shift: e.shiftKey, meta: e.metaKey,
      field: isField(el), sel: el && el !== document.body ? selectorFor(el) : "" });
  }, true);

  if (MODE === "record") {
    document.addEventListener("input", (e) => {
      const el = e.target;
      if (!e.isTrusted || !isField(el)) return;
      post({ t: "input", sel: selectorFor(el), value: el.isContentEditable ? el.innerText : el.value, secret: el.type === "password" });
    }, true);
  }

  document.addEventListener("change", (e) => {
    const el = e.target;
    if (!e.isTrusted || !el || el.tagName !== "SELECT") return;
    const opt = el.selectedOptions && el.selectedOptions[0];
    post({ t: "select", sel: selectorFor(el), value: el.value, label: opt ? opt.text.trim() : "" });
  }, true);

  let scrollTimer = 0, scrollNode = null;
  const flushScroll = () => {
    scrollTimer = 0;
    const node = scrollNode; scrollNode = null;
    const root = document.scrollingElement || document.documentElement;
    if (!node || node === document || node === root || node === document.body) {
      const mx = root.scrollWidth - innerWidth, my = root.scrollHeight - innerHeight;
      post({ t: "scroll", sel: "", x: mx > 0 ? scrollX / mx : 0, y: my > 0 ? scrollY / my : 0, px: Math.round(scrollY) });
    } else if (node.nodeType === 1) {
      const mx = node.scrollWidth - node.clientWidth, my = node.scrollHeight - node.clientHeight;
      post({ t: "scroll", sel: selectorFor(node), x: mx > 0 ? node.scrollLeft / mx : 0, y: my > 0 ? node.scrollTop / my : 0, px: Math.round(node.scrollTop) });
    }
  };
  document.addEventListener("scroll", (e) => {
    if (!e.isTrusted) return;
    scrollNode = e.target;
    if (!scrollTimer) scrollTimer = setTimeout(flushScroll, 150);
  }, true);

  window.addEventListener("popstate", () => post({ t: "nav", url: location.href, history: true }), true);
  post({ t: "nav", url: location.href });
}"##;

/// One thing the person did, with the leader tab it happened in.
#[derive(Debug, Clone)]
pub enum Captured {
  Click {
    sel: String,
    rx: f64,
    ry: f64,
    vx: f64,
    vy: f64,
    text: String,
    field: bool,
  },
  Key {
    key: String,
    ctrl: bool,
    alt: bool,
    shift: bool,
    meta: bool,
    field: bool,
    sel: String,
  },
  Input {
    sel: String,
    value: String,
    secret: bool,
  },
  Select {
    sel: String,
    value: String,
  },
  Scroll {
    sel: String,
    x: f64,
    y: f64,
    px: i64,
  },
  Nav {
    url: String,
  },
  TabOpened,
  TabClosed,
}

#[derive(Debug, Clone)]
pub struct CapturedEvent {
  pub context: String,
  pub event: Captured,
}

fn num(v: &Value, key: &str) -> f64 {
  v.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

fn text(v: &Value, key: &str) -> String {
  v.get(key)
    .and_then(Value::as_str)
    .unwrap_or_default()
    .to_string()
}

fn flag(v: &Value, key: &str) -> bool {
  v.get(key).and_then(Value::as_bool).unwrap_or(false)
}

/// Parse a capture message (the JSON the script posts).
pub fn parse_message(data: &Value) -> Option<Captured> {
  let event = match data.get("t")?.as_str()? {
    "click" => Captured::Click {
      sel: text(data, "sel"),
      rx: num(data, "rx"),
      ry: num(data, "ry"),
      vx: num(data, "vx"),
      vy: num(data, "vy"),
      text: text(data, "text"),
      field: flag(data, "field"),
    },
    "key" => Captured::Key {
      key: text(data, "key"),
      ctrl: flag(data, "ctrl"),
      alt: flag(data, "alt"),
      shift: flag(data, "shift"),
      meta: flag(data, "meta"),
      field: flag(data, "field"),
      sel: text(data, "sel"),
    },
    "input" => Captured::Input {
      sel: text(data, "sel"),
      value: text(data, "value"),
      secret: flag(data, "secret"),
    },
    "select" => Captured::Select {
      sel: text(data, "sel"),
      value: text(data, "value"),
    },
    "scroll" => Captured::Scroll {
      sel: text(data, "sel"),
      x: num(data, "x"),
      y: num(data, "y"),
      px: data.get("px").and_then(Value::as_i64).unwrap_or(0),
    },
    "nav" => Captured::Nav {
      url: text(data, "url"),
    },
    _ => return None,
  };
  Some(event)
}

/// Turn a raw BiDi event into a captured one, if it is ours.
pub fn parse_event(event: &Value, channel: &str) -> Option<CapturedEvent> {
  let method = event.get("method")?.as_str()?;
  let params = event.get("params")?;
  match method {
    "script.message" => {
      if params.get("channel").and_then(Value::as_str) != Some(channel) {
        return None;
      }
      let context = params.get("source")?.get("context")?.as_str()?.to_string();
      let raw = remote_to_json(params.get("data")?);
      let data: Value = serde_json::from_str(raw.as_str()?).ok()?;
      Some(CapturedEvent {
        context,
        event: parse_message(&data)?,
      })
    }
    "browsingContext.contextCreated" | "browsingContext.contextDestroyed" => {
      if params.get("parent").is_some_and(|p| !p.is_null()) {
        return None;
      }
      Some(CapturedEvent {
        context: params.get("context")?.as_str()?.to_string(),
        event: if method.ends_with("Created") {
          Captured::TabOpened
        } else {
          Captured::TabClosed
        },
      })
    }
    _ => None,
  }
}

/// Start watching every tab of the browser behind `client`. `mode` is
/// "sync" or "record" (the recorder also wants field values).
pub async fn install(client: &BidiClient, channel: &str, mode: &str) -> Result<(), String> {
  client
    .subscribe(&[
      "script.message",
      "browsingContext.contextCreated",
      "browsingContext.contextDestroyed",
    ])
    .await?;
  let function = CAPTURE_JS.replace("__MODE__", mode);
  let channel_arg = json!({ "type": "channel", "value": { "channel": channel } });
  client
    .send(
      "script.addPreloadScript",
      json!({
        "functionDeclaration": function,
        "arguments": [channel_arg],
        "sandbox": SANDBOX,
      }),
    )
    .await?;
  // Pages that are already open get the same script now.
  for (context, _) in client.top_level_contexts().await.unwrap_or_default() {
    let _ = client
      .send(
        "script.callFunction",
        json!({
          "functionDeclaration": function,
          "arguments": [channel_arg],
          "awaitPromise": false,
          "target": { "context": context, "sandbox": SANDBOX },
        }),
      )
      .await;
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn messages_parse_into_events() {
    let click = parse_message(
      &json!({"t":"click","sel":"#go","rx":0.5,"ry":0.25,"vx":0.1,"vy":0.2,"text":"Go"}),
    );
    assert!(matches!(click, Some(Captured::Click { ref sel, .. }) if sel == "#go"));
    let key = parse_message(&json!({"t":"key","key":"Enter","ctrl":false}));
    assert!(matches!(key, Some(Captured::Key { ref key, .. }) if key == "Enter"));
    assert!(parse_message(&json!({"t":"nope"})).is_none());
  }

  #[test]
  fn only_our_channel_and_top_level_tabs_count() {
    let message = json!({
      "type": "event",
      "method": "script.message",
      "params": {
        "channel": "c1",
        "data": { "type": "string", "value": "{\"t\":\"nav\",\"url\":\"https://a.test/\"}" },
        "source": { "realm": "r", "context": "ctx-1" }
      }
    });
    let parsed = parse_event(&message, "c1").unwrap();
    assert_eq!(parsed.context, "ctx-1");
    assert!(matches!(parsed.event, Captured::Nav { ref url } if url == "https://a.test/"));
    assert!(parse_event(&message, "other").is_none());

    let frame = json!({
      "type": "event",
      "method": "browsingContext.contextCreated",
      "params": { "context": "f", "parent": "ctx-1", "url": "about:blank" }
    });
    assert!(parse_event(&frame, "c1").is_none());
    let tab = json!({
      "type": "event",
      "method": "browsingContext.contextDestroyed",
      "params": { "context": "t2", "parent": null, "url": "about:blank" }
    });
    assert!(matches!(
      parse_event(&tab, "c1").unwrap().event,
      Captured::TabClosed
    ));
  }

  #[test]
  fn the_script_is_specialised_per_mode() {
    assert!(CAPTURE_JS.contains("__MODE__"));
    assert!(!CAPTURE_JS.replace("__MODE__", "sync").contains("__MODE__"));
  }
}
