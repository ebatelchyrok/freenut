//! Runs scenario steps in one Camoufox browser over WebDriver BiDi.
//!
//! Everything that touches the page goes through real input events
//! (`input.performActions`): the mouse travels along curved paths with
//! easing, text is typed with a natural rhythm (and occasional corrected
//! typos), scrolling uses wheel ticks. DOM lookups run in an isolated
//! sandbox realm, so page scripts can't see or tamper with the helpers.

mod behaviors;
mod control;
mod object_vars;
mod steps_ext;

pub(crate) use control::{drop_gates, resume_run};

use object_vars::{json_path, resolve_json_var};

use super::bidi::BidiClient;
use super::scenario::{screenshots_dir, Action, Condition, SelectorType, Step};
use rand::RngExt;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;
use tokio_util::sync::CancellationToken;

const DEFAULT_ELEMENT_TIMEOUT_MS: u64 = 15_000;
const NAVIGATION_TIMEOUT: Duration = Duration::from_secs(90);
const POLL_INTERVAL_MS: u64 = 250;
const SANDBOX: &str = "freenut";

/// Receives progress of one profile run.
pub trait Reporter: Send + Sync {
  fn log(&self, level: &str, message: String);
  fn step(&self, step: &Step, depth: usize);
  fn step_done(&self);
  fn screenshot(&self, path: String);
}

/// What the caller should do after a step.
#[derive(Debug, Clone, PartialEq)]
pub enum Flow {
  Next,
  Break,
  Continue,
  Stop { fail: bool, message: Option<String> },
}

type StepFuture<'a> = Pin<Box<dyn Future<Output = Result<Flow, String>> + Send + 'a>>;

/// Shared helpers available to every function run in the page.
const PRELUDE: &str = r#"
const __fnText = (el) => {
  const parts = [el.innerText || el.textContent || ''];
  if (el.value && typeof el.value === 'string' && /^(button|submit|reset)$/i.test(el.type || '')) parts.push(el.value);
  const aria = el.getAttribute && el.getAttribute('aria-label');
  if (aria) parts.push(aria);
  const title = el.getAttribute && el.getAttribute('title');
  if (title) parts.push(title);
  const placeholder = el.getAttribute && el.getAttribute('placeholder');
  if (placeholder) parts.push(placeholder);
  return parts.join(' ').replace(/\s+/g, ' ').trim().toLowerCase();
};
const __fnFind1 = (sel, type, doc = document) => {
  if (type === 'xpath') {
    const snap = doc.evaluate(sel, doc, null, 7, null);
    const out = [];
    for (let i = 0; i < snap.snapshotLength; i++) out.push(snap.snapshotItem(i));
    return out;
  }
  if (type === 'text') {
    const needle = String(sel).replace(/\s+/g, ' ').trim().toLowerCase();
    if (!needle) return [];
    const root = doc.body || doc.documentElement;
    if (!root) return [];
    const walker = doc.createTreeWalker(root, 1);
    const hits = [];
    let node = walker.currentNode;
    while (node) {
      if (node.nodeType === 1 && !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HEAD)$/.test(node.tagName) && __fnText(node).includes(needle)) hits.push(node);
      node = walker.nextNode();
    }
    return hits.filter((el) => !hits.some((other) => other !== el && el.contains(other)));
  }
  return Array.from(doc.querySelectorAll(sel));
};
// Explicit same-origin frame chain: iframe#one >>> iframe.two >>> #target.
// Frame selectors are CSS; the final selector uses the step's selector type.
const __fnFindInFrames = (sel, type) => {
  const chain = String(sel).split(/\s+>>>\s+/);
  if (chain.length === 1) return __fnFind1(sel, type);
  let doc = document;
  for (const frameSelector of chain.slice(0, -1)) {
    const matches = doc.querySelectorAll(frameSelector);
    if (!matches.length) return [];
    if (matches.length !== 1) throw new Error('FRAME_AMBIGUOUS: iframe selector must match exactly one frame');
    const frame = matches[0];
    if (!/^(IFRAME|FRAME)$/.test(frame.tagName)) throw new Error('FRAME_INVALID: selector does not identify a frame');
    let child = null;
    try { child = frame.contentDocument; } catch (_) {}
    if (!child) throw new Error('FRAME_INACCESSIBLE: cross-origin or sandboxed iframe; use an accessible frame');
    doc = child;
  }
  return __fnFind1(chain[chain.length - 1], type, doc);
};
// "main || css=alt || xpath=alt2": the first alternative that finds something
// wins, so a step heals itself when the page changes one attribute.
const __fnFind = (sel, type) => {
  const text = String(sel);
  const parts = text.split(/\s*\|\|\s*|\n/);
  if (parts.length < 2 || !parts.slice(1).some((p) => /^(css|xpath|text)=/i.test(p.trim()))) return __fnFindInFrames(text, type);
  for (let i = 0; i < parts.length; i++) {
    let one = parts[i].trim();
    let kind = type;
    const m = /^(css|xpath|text)=([\s\S]*)$/i.exec(one);
    if (m && i > 0) { kind = m[1].toLowerCase(); one = m[2].trim(); }
    if (!one) continue;
    try { const hits = __fnFindInFrames(one, kind); if (hits.length) return hits; }
    catch (e) { if (String(e).includes('FRAME_')) throw e; }
  }
  return [];
};
const __fnVisible = (el) => {
  if (!el || !el.getBoundingClientRect) return false;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  let node = el;
  while (node) {
    const view = node.ownerDocument.defaultView;
    if (!view) return false;
    const s = view.getComputedStyle(node);
    if (s.visibility === 'hidden' || s.display === 'none' || parseFloat(s.opacity || '1') <= 0) return false;
    node = view.frameElement;
  }
  return true;
};
const __fnTopRect = (el) => {
  const r = el.getBoundingClientRect();
  let x = r.left, y = r.top, w = r.width, h = r.height;
  let view = el.ownerDocument.defaultView;
  while (view && view !== window) {
    const frame = view.frameElement;
    if (!frame) throw new Error('FRAME_INACCESSIBLE: frame detached');
    const f = frame.getBoundingClientRect();
    const sx = frame.offsetWidth ? f.width / frame.offsetWidth : 1;
    const sy = frame.offsetHeight ? f.height / frame.offsetHeight : 1;
    x = f.left + (frame.clientLeft + x) * sx;
    y = f.top + (frame.clientTop + y) * sy;
    w *= sx; h *= sy;
    view = frame.ownerDocument.defaultView;
  }
  return { x, y, w, h, vw: window.innerWidth, vh: window.innerHeight };
};
const __fnPick = (sel, type, index) => {
  const all = __fnFind(sel, type);
  if (!all.length) return null;
  if (index === null || index === undefined) {
    return all.find(__fnVisible) || all[0];
  }
  const i = index < 0 ? all.length + index : index;
  return all[i] || null;
};
"#;

/// Walks a `>>>` frame chain in one document. Returns null when every frame
/// is same-origin (the in-page path handles it) or the chain is invalid (the
/// in-page path reports the precise error). Otherwise returns the window
/// indices down to the first cross-origin frame, the rest of the chain, and
/// the transform from that frame's viewport to this document's viewport.
const FRAME_PROBE_JS: &str = r#"(sel) => {
  try {
    const text = String(sel);
    if (/\|\|/.test(text)) return null;
    const chain = text.split(/\s+>>>\s+/);
    if (chain.length < 2) return null;
    let doc = document, win = window;
    let ox = 0, oy = 0, sx = 1, sy = 1;
    const indices = [];
    for (let i = 0; i < chain.length - 1; i++) {
      const matches = doc.querySelectorAll(chain[i]);
      if (matches.length !== 1) return null;
      const frame = matches[0];
      if (!/^(IFRAME|FRAME)$/.test(frame.tagName)) return null;
      let idx = -1;
      for (let k = 0; k < win.frames.length; k++) {
        if (win.frames[k] === frame.contentWindow) { idx = k; break; }
      }
      const f = frame.getBoundingClientRect();
      const fsx = frame.offsetWidth ? f.width / frame.offsetWidth : 1;
      const fsy = frame.offsetHeight ? f.height / frame.offsetHeight : 1;
      ox = ox + sx * (f.left + frame.clientLeft * fsx);
      oy = oy + sy * (f.top + frame.clientTop * fsy);
      sx *= fsx; sy *= fsy;
      indices.push(idx);
      let child = null;
      try { child = frame.contentDocument; } catch (_) { child = null; }
      if (!child) {
        return { indices, rest: chain.slice(i + 1).join(' >>> '), ox, oy, sx, sy, vw: window.innerWidth, vh: window.innerHeight };
      }
      doc = child; win = frame.contentWindow;
    }
    return null;
  } catch (_) { return null; }
}"#;

/// Maps a rectangle measured inside a frame to the top-level viewport.
#[derive(Debug, Clone, Copy)]
struct FrameTransform {
  ox: f64,
  oy: f64,
  sx: f64,
  sy: f64,
  vw: f64,
  vh: f64,
}

impl FrameTransform {
  /// Rewrites `{x, y, w, h, vw, vh}` results in place; other values pass.
  fn apply(&self, value: &mut Value) {
    let Some(obj) = value.as_object_mut() else {
      return;
    };
    if !obj.contains_key("vw") {
      return;
    }
    let get = |obj: &serde_json::Map<String, Value>, k: &str| obj.get(k).and_then(Value::as_f64);
    let (Some(x), Some(y), Some(w), Some(h)) =
      (get(obj, "x"), get(obj, "y"), get(obj, "w"), get(obj, "h"))
    else {
      return;
    };
    obj.insert("x".into(), json!(self.ox + self.sx * x));
    obj.insert("y".into(), json!(self.oy + self.sy * y));
    obj.insert("w".into(), json!(w * self.sx));
    obj.insert("h".into(), json!(h * self.sy));
    obj.insert("vw".into(), json!(self.vw));
    obj.insert("vh".into(), json!(self.vh));
  }
}

#[derive(Debug, Clone, Copy)]
struct Rect {
  x: f64,
  y: f64,
  w: f64,
  h: f64,
  vw: f64,
  vh: f64,
}

impl Rect {
  fn from_json(value: &Value) -> Option<Self> {
    let n = |k: &str| value.get(k).and_then(Value::as_f64);
    Some(Self {
      x: n("x")?,
      y: n("y")?,
      w: n("w")?,
      h: n("h")?,
      vw: n("vw").unwrap_or(1280.0).max(1.0),
      vh: n("vh").unwrap_or(720.0).max(1.0),
    })
  }

  fn center(&self) -> (f64, f64) {
    (self.x + self.w / 2.0, self.y + self.h / 2.0)
  }

  fn in_view(&self) -> bool {
    let (cx, cy) = self.center();
    let margin = (self.vh * 0.08).min(60.0);
    cy >= margin && cy <= self.vh - margin && cx >= 0.0 && cx <= self.vw
  }
}

pub struct Executor {
  client: BidiClient,
  context: String,
  pub vars: HashMap<String, String>,
  profile_id: String,
  profile_name: String,
  run_id: String,
  cancel: CancellationToken,
  reporter: Arc<dyn Reporter>,
  mouse: Option<(f64, f64)>,
  viewport: (f64, f64),
  screenshot_count: u32,
  http: reqwest::Client,
  /// Values of the profile's linked account (`account.*`). Resolved in step
  /// text but kept out of `vars`, so they never reach run results/reports.
  secrets: HashMap<String, String>,
  account_totp: Option<crate::totp::TotpKey>,
  /// The profile's own 2FA keys, by label.
  totp_keys: Vec<(String, crate::totp::TotpKey)>,
  /// Variables whose defaults were filled from the account: left out of
  /// the run's reported variables.
  secret_vars: std::collections::HashSet<String>,
  /// Explicit run inputs and template-derived values are not exported in run
  /// results or substituted into public messages. Scripts still receive them.
  private_inputs: std::collections::HashSet<String>,
  /// Lines `{{pick_line:var}}` already gave out in this run.
  picked_lines: std::sync::Mutex<HashMap<String, Vec<String>>>,
  /// This profile's pace (see [`profile_tempo`]).
  tempo: f64,
  /// The made-up person of this run (`{{fake.*}}`).
  identity: super::identity::Identity,
  /// The run's real throwaway mailbox (`temp_mail` step).
  mailbox: Option<super::temp_mail::Mailbox>,
  /// How many `run_scenario` calls deep this run is.
  scenario_depth: usize,
  /// Failure screenshots taken in this run (capped).
  failure_shots: u32,
}

/// Serializes the document with same-origin frames and open shadow roots
/// inlined. Values of password inputs are never included (outerHTML only
/// carries attributes, and `value` attributes of password fields are masked).
const DOM_SNAPSHOT_JS: &str = r#"(limit) => {
  const out = [];
  let size = 0;
  const push = (s) => { if (size < limit) { out.push(s); size += s.length; } };
  const VOID = new Set(['area','base','br','col','embed','hr','img','input','link','meta','source','track','wbr']);
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const attr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const walk = (node, depth) => {
    if (size >= limit || depth > 60) return;
    if (node.nodeType === 3) { push(esc(node.nodeValue.length > 2000 ? node.nodeValue.slice(0, 2000) + '…' : node.nodeValue)); return; }
    if (node.nodeType === 8) return;
    if (node.nodeType === 11) { for (const c of node.childNodes) walk(c, depth + 1); return; }
    if (node.nodeType !== 1) return;
    const tag = node.localName;
    if (tag === 'script' || tag === 'style' || tag === 'noscript') { push('<' + tag + '>…</' + tag + '>'); return; }
    let open = '<' + tag;
    for (const a of node.attributes) {
      let v = a.value;
      if (a.name === 'value' && tag === 'input' && /password/i.test(node.type || '')) v = '[redacted]';
      if (v.length > 500) v = v.slice(0, 500) + '…';
      open += ' ' + a.name + '="' + attr(v) + '"';
    }
    push(open + '>');
    if (VOID.has(tag)) return;
    if (node.shadowRoot) {
      push('<!-- freenut:shadow -->');
      for (const c of node.shadowRoot.childNodes) walk(c, depth + 1);
      push('<!-- /freenut:shadow -->');
    }
    if (tag === 'iframe' || tag === 'frame') {
      let doc = null;
      try { doc = node.contentDocument; } catch (_) { doc = null; }
      if (doc && doc.documentElement) {
        push('<!-- freenut:frame -->');
        walk(doc.documentElement, depth + 1);
        push('<!-- /freenut:frame -->');
      } else {
        push('<!-- freenut:frame cross-origin or not loaded -->');
      }
    }
    const kids = tag === 'template' && node.content ? node.content.childNodes : node.childNodes;
    for (const c of kids) walk(c, depth + 1);
    push('</' + tag + '>');
  };
  push('<!-- url: ' + esc(location.href) + ' | title: ' + esc(document.title) + ' -->
');
  if (document.documentElement) walk(document.documentElement, 0);
  if (size >= limit) push('
<!-- freenut: truncated at ' + limit + ' characters -->');
  return out.join('');
}"#;

/// Flatten child browsing contexts (frames) below the given tree, with URLs.
fn collect_child_contexts(contexts: &Value, out: &mut Vec<(String, String)>, depth: usize) {
  let Some(list) = contexts.as_array() else {
    return;
  };
  for ctx in list {
    if let Some(children) = ctx.get("children").and_then(Value::as_array) {
      for child in children {
        if let Some(id) = child.get("context").and_then(Value::as_str) {
          let url = child
            .get("url")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
          out.push((id.to_string(), url));
        }
      }
      if depth < 4 {
        collect_child_contexts(&Value::Array(children.clone()), out, depth + 1);
      }
    }
  }
}

fn sel_type(t: SelectorType) -> &'static str {
  t.as_str()
}

fn is_mac() -> bool {
  cfg!(target_os = "macos")
}

/// WebDriver key value for a key name ("Enter", "Control", "a"...).
pub fn key_value(name: &str) -> Option<String> {
  let lower = name.trim().to_ascii_lowercase();
  let special = match lower.as_str() {
    "enter" | "return" => "\u{E007}",
    "tab" => "\u{E004}",
    "escape" | "esc" => "\u{E00C}",
    "backspace" => "\u{E003}",
    "delete" | "del" => "\u{E017}",
    "space" | "spacebar" => " ",
    "arrowleft" | "left" => "\u{E012}",
    "arrowup" | "up" => "\u{E013}",
    "arrowright" | "right" => "\u{E014}",
    "arrowdown" | "down" => "\u{E015}",
    "home" => "\u{E011}",
    "end" => "\u{E010}",
    "pageup" => "\u{E00E}",
    "pagedown" => "\u{E00F}",
    "insert" => "\u{E016}",
    "shift" => "\u{E008}",
    "control" | "ctrl" => "\u{E009}",
    "alt" | "option" => "\u{E00A}",
    "meta" | "cmd" | "command" | "super" | "win" => "\u{E03D}",
    "mod" => {
      if is_mac() {
        "\u{E03D}"
      } else {
        "\u{E009}"
      }
    }
    "f1" => "\u{E031}",
    "f2" => "\u{E032}",
    "f3" => "\u{E033}",
    "f4" => "\u{E034}",
    "f5" => "\u{E035}",
    "f6" => "\u{E036}",
    "f7" => "\u{E037}",
    "f8" => "\u{E038}",
    "f9" => "\u{E039}",
    "f10" => "\u{E03A}",
    "f11" => "\u{E03B}",
    "f12" => "\u{E03C}",
    _ => "",
  };
  if !special.is_empty() {
    return Some(special.to_string());
  }
  let mut chars = name.chars();
  match (chars.next(), chars.next()) {
    (Some(c), None) => Some(c.to_string()),
    _ => None,
  }
}

/// Split "Control+Shift+A" into its keys. A lone "+" is the plus key.
pub fn parse_combo(combo: &str) -> Result<Vec<String>, String> {
  let combo = combo.trim();
  if combo == "+" {
    return Ok(vec!["+".to_string()]);
  }
  let mut parts: Vec<&str> = combo.split('+').collect();
  // "Control++" means Control and the plus key.
  if combo.ends_with("++") {
    parts.retain(|p| !p.is_empty());
    parts.push("+");
  }
  parts
    .into_iter()
    .filter(|p| !p.trim().is_empty())
    .map(|p| key_value(p).ok_or_else(|| format!("Unknown key \"{p}\"")))
    .collect()
}

/// Replace `{{...}}` placeholders.
pub fn render_template(
  text: &str,
  vars: &HashMap<String, String>,
  builtins: &HashMap<&str, String>,
) -> String {
  if !text.contains("{{") {
    return text.to_string();
  }
  let mut out = String::with_capacity(text.len());
  let mut rest = text;
  while let Some(start) = rest.find("{{") {
    out.push_str(&rest[..start]);
    let after = &rest[start + 2..];
    let Some(end) = after.find("}}") else {
      out.push_str(&rest[start..]);
      return out;
    };
    let key = after[..end].trim();
    let looks_like_placeholder = !key.is_empty()
      && key.len() <= 200
      && key
        .chars()
        .all(|c| c.is_alphanumeric() || "_.:|-, @/[]".contains(c));
    if looks_like_placeholder {
      out.push_str(&resolve_placeholder(key, vars, builtins));
    } else {
      out.push_str(&rest[start..start + 2 + end + 2]);
    }
    rest = &after[end + 2..];
  }
  out.push_str(rest);
  out
}

fn resolve_placeholder(
  key: &str,
  vars: &HashMap<String, String>,
  builtins: &HashMap<&str, String>,
) -> String {
  if let Some(value) = vars.get(key) {
    return value.clone();
  }
  if let Some(value) = builtins.get(key) {
    return value.clone();
  }
  if let Some(value) = resolve_json_var(vars, key) {
    return value;
  }
  // {{account.login|login}}: the first alternative that isn't empty.
  if key.contains('|') && !key.trim_start().starts_with("random_item") {
    return key
      .split('|')
      .map(str::trim)
      .filter(|alt| !alt.is_empty())
      .map(|alt| resolve_placeholder(alt, vars, builtins))
      .find(|value| !value.is_empty())
      .unwrap_or_default();
  }
  let mut rng = rand::rng();
  let (name, arg) = match key.split_once(':') {
    Some((n, a)) => (n.trim(), a.trim()),
    None => (key, ""),
  };
  match name {
    "timestamp" => chrono::Utc::now().timestamp().to_string(),
    "timestamp_ms" => chrono::Utc::now().timestamp_millis().to_string(),
    "date" => chrono::Local::now().format("%Y-%m-%d").to_string(),
    "time" => chrono::Local::now().format("%H:%M:%S").to_string(),
    "datetime" => chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
    "uuid" => uuid::Uuid::new_v4().to_string(),
    "random_int" => {
      let mut bounds = arg.split(':').filter_map(|v| v.trim().parse::<i64>().ok());
      let a = bounds.next().unwrap_or(0);
      let b = bounds
        .next()
        .unwrap_or(if arg.is_empty() { 100 } else { a });
      let (lo, hi) = if a <= b { (a, b) } else { (b, a) };
      rng.random_range(lo..=hi).to_string()
    }
    "random_string" => {
      let n = arg.parse::<usize>().unwrap_or(8).min(4096);
      const ALPHABET: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
      (0..n)
        .map(|_| ALPHABET[rng.random_range(0..ALPHABET.len())] as char)
        .collect()
    }
    "random_letters" => {
      let n = arg.parse::<usize>().unwrap_or(8).min(4096);
      (0..n)
        .map(|_| (b'a' + rng.random_range(0..26u8)) as char)
        .collect()
    }
    "random_digits" => {
      let n = arg.parse::<usize>().unwrap_or(6).min(4096);
      (0..n)
        .map(|_| (b'0' + rng.random_range(0..10u8)) as char)
        .collect()
    }
    "random_item" => {
      let items: Vec<&str> = arg.split('|').collect();
      if items.is_empty() {
        String::new()
      } else {
        items[rng.random_range(0..items.len())].to_string()
      }
    }
    "random_line" => {
      // {{random_line:var}} - a random non-empty line of a variable
      let lines: Vec<&str> = vars
        .get(arg)
        .map(|v| v.lines().filter(|l| !l.trim().is_empty()).collect())
        .unwrap_or_default();
      if lines.is_empty() {
        String::new()
      } else {
        lines[rng.random_range(0..lines.len())].to_string()
      }
    }
    _ => String::new(),
  }
}

/// The `transform` step: reshape one piece of text.
pub(crate) fn transform_text(
  op: &str,
  input: &str,
  pattern: Option<&str>,
  replacement: Option<&str>,
) -> Result<String, String> {
  use base64::Engine as _;
  let regex = || {
    let pattern = pattern
      .filter(|p| !p.is_empty())
      .ok_or_else(|| "A pattern is needed".to_string())?;
    regex_lite::Regex::new(pattern).map_err(|e| format!("Bad pattern: {e}"))
  };
  Ok(match op {
    "trim" => input.trim().to_string(),
    "lower" => input.to_lowercase(),
    "upper" => input.to_uppercase(),
    "length" => input.chars().count().to_string(),
    "regex_extract" => {
      let re = regex()?;
      let caps = re
        .captures(input)
        .ok_or_else(|| "The pattern did not match".to_string())?;
      caps
        .get(1)
        .or_else(|| caps.get(0))
        .map(|m| m.as_str().to_string())
        .unwrap_or_default()
    }
    "regex_extract_all" => {
      let re = regex()?;
      re.captures_iter(input)
        .filter_map(|c| {
          c.get(1)
            .or_else(|| c.get(0))
            .map(|m| m.as_str().to_string())
        })
        .collect::<Vec<_>>()
        .join("\n")
    }
    "regex_replace" => regex()?
      .replace_all(input, replacement.unwrap_or(""))
      .into_owned(),
    "split" => {
      let sep = pattern.filter(|p| !p.is_empty()).unwrap_or(",");
      let parts: Vec<&str> = input.split(sep).map(str::trim).collect();
      let index: i64 = replacement.and_then(|r| r.trim().parse().ok()).unwrap_or(0);
      let at = if index < 0 {
        (parts.len() as i64 + index).max(0) as usize
      } else {
        index as usize
      };
      parts
        .get(at)
        .map(|p| p.to_string())
        .ok_or_else(|| "No such part".to_string())?
    }
    "json_path" => {
      let json: Value = serde_json::from_str(input).map_err(|e| format!("Not JSON: {e}"))?;
      let found = json_path(&json, pattern.unwrap_or(""))
        .ok_or_else(|| "Path not found in the JSON".to_string())?;
      value_to_text(found)
    }
    "url_encode" => urlencoding::encode(input).into_owned(),
    "url_decode" => urlencoding::decode(input)
      .map_err(|e| e.to_string())?
      .into_owned(),
    "base64_encode" => base64::engine::general_purpose::STANDARD.encode(input.as_bytes()),
    "base64_decode" => {
      let bytes = base64::engine::general_purpose::STANDARD
        .decode(input.trim().as_bytes())
        .map_err(|e| e.to_string())?;
      String::from_utf8_lossy(&bytes).into_owned()
    }
    other => return Err(format!("Unknown operation \"{other}\"")),
  })
}

fn truthy(value: &Value) -> bool {
  match value {
    Value::Null => false,
    Value::Bool(b) => *b,
    Value::Number(n) => n.as_f64().map(|f| f != 0.0 && !f.is_nan()).unwrap_or(false),
    Value::String(s) => !s.is_empty(),
    _ => true,
  }
}

/// Folder the file steps are confined to: `<FreeNut data>/automation-files`.
pub fn automation_files_dir() -> std::path::PathBuf {
  crate::app_dirs::data_dir().join("automation-files")
}

const MAX_AUTOMATION_FILE_BYTES: usize = 5 * 1024 * 1024;

/// Serialises pops so two profiles never take the same line.
static POP_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn is_variable_name(name: &str) -> bool {
  !name.is_empty()
    && name.len() <= 64
    && name
      .chars()
      .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
}

/// A path inside the automation folder: relative, no `..`, no drive or root.
pub fn resolve_automation_path(relative: &str) -> Result<std::path::PathBuf, String> {
  let relative = relative.trim().replace('\\', "/");
  if relative.is_empty() || relative.len() > 200 {
    return Err("File path is empty or too long".to_string());
  }
  // A leading slash (or "\\server\share") is the root of a drive or a
  // network share, never a place inside the automation folder.
  if relative.starts_with('/') {
    return Err(format!(
      "\"{relative}\" must stay inside the automation folder"
    ));
  }
  let mut out = automation_files_dir();
  for part in relative.split('/').filter(|p| !p.is_empty()) {
    if part == "." || part == ".." || part.contains(':') || part.starts_with('.') {
      return Err(format!(
        "\"{relative}\" must stay inside the automation folder"
      ));
    }
    if part
      .chars()
      .any(|c| c.is_control() || matches!(c, '<' | '>' | '"' | '|' | '?' | '*'))
    {
      return Err(format!("\"{part}\" is not a valid file name"));
    }
    // Windows device names (CON, NUL, COM1…) would open a device, not a file.
    let stem = part
      .split('.')
      .next()
      .unwrap_or("")
      .trim_end()
      .to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
      || ((stem.starts_with("COM") || stem.starts_with("LPT"))
        && stem.len() == 4
        && stem.as_bytes()[3].is_ascii_digit());
    if reserved || part.ends_with(' ') || part.ends_with('.') {
      return Err(format!("\"{part}\" is not a valid file name"));
    }
    out.push(part);
  }
  if out == automation_files_dir() {
    return Err("File path is empty".to_string());
  }
  Ok(out)
}

async fn read_automation_file(relative: &str) -> Result<String, String> {
  let path = resolve_automation_path(relative)?;
  let bytes = tokio::fs::read(&path)
    .await
    .map_err(|e| format!("Cannot read {}: {e}", relative.trim()))?;
  if bytes.len() > MAX_AUTOMATION_FILE_BYTES {
    return Err(format!("{} is larger than 5 MB", relative.trim()));
  }
  Ok(String::from_utf8_lossy(&bytes).into_owned())
}

async fn write_automation_file(relative: &str, content: &str, append: bool) -> Result<(), String> {
  let path = resolve_automation_path(relative)?;
  if content.len() > MAX_AUTOMATION_FILE_BYTES {
    return Err("Content is larger than 5 MB".to_string());
  }
  if let Some(parent) = path.parent() {
    tokio::fs::create_dir_all(parent)
      .await
      .map_err(|e| e.to_string())?;
  }
  let _guard = POP_LOCK.lock().await;
  if append {
    let existing = tokio::fs::metadata(&path)
      .await
      .map(|m| m.len())
      .unwrap_or(0);
    if existing as usize + content.len() > 4 * MAX_AUTOMATION_FILE_BYTES {
      return Err(format!("{} would grow past 20 MB", relative.trim()));
    }
    use tokio::io::AsyncWriteExt;
    let mut file = tokio::fs::OpenOptions::new()
      .create(true)
      .append(true)
      .open(&path)
      .await
      .map_err(|e| format!("Cannot write {}: {e}", relative.trim()))?;
    file
      .write_all(content.as_bytes())
      .await
      .map_err(|e| e.to_string())
  } else {
    tokio::fs::write(&path, content.as_bytes())
      .await
      .map_err(|e| format!("Cannot write {}: {e}", relative.trim()))
  }
}

/// Splits `text` into its first non-blank line and the rest, or `None`.
fn split_first_line(text: &str) -> Option<(String, String)> {
  let mut rest = text;
  while !rest.is_empty() {
    let (line, tail) = match rest.find('\n') {
      Some(i) => (&rest[..i], &rest[i + 1..]),
      None => (rest, ""),
    };
    let line = line.trim_end_matches('\r');
    if !line.trim().is_empty() {
      return Some((line.to_string(), tail.to_string()));
    }
    rest = tail;
  }
  None
}

async fn pop_automation_line(relative: &str) -> Result<String, String> {
  let path = resolve_automation_path(relative)?;
  let _guard = POP_LOCK.lock().await;
  let text = tokio::fs::read_to_string(&path)
    .await
    .map_err(|e| format!("Cannot read {}: {e}", relative.trim()))?;
  let (line, rest) =
    split_first_line(&text).ok_or_else(|| format!("{} has no lines left", relative.trim()))?;
  let tmp = path.with_extension("tmp-pop");
  tokio::fs::write(&tmp, rest.as_bytes())
    .await
    .map_err(|e| e.to_string())?;
  tokio::fs::rename(&tmp, &path)
    .await
    .map_err(|e| e.to_string())?;
  Ok(line)
}

fn value_to_text(value: &Value) -> String {
  match value {
    Value::Null => String::new(),
    Value::String(s) => s.clone(),
    other => other.to_string(),
  }
}

fn short(text: &str, max: usize) -> String {
  let single: String = text
    .chars()
    .map(|c| if c == '\n' { ' ' } else { c })
    .collect();
  if single.chars().count() <= max {
    single
  } else {
    format!("{}…", single.chars().take(max).collect::<String>())
  }
}

fn sanitize_file_part(text: &str) -> String {
  let cleaned: String = text
    .chars()
    .map(|c| {
      if c.is_alphanumeric() || c == '-' || c == '_' {
        c
      } else {
        '_'
      }
    })
    .collect();
  cleaned.chars().take(60).collect()
}

/// Cubic bezier point.
fn bezier(p0: f64, p1: f64, p2: f64, p3: f64, t: f64) -> f64 {
  let u = 1.0 - t;
  u * u * u * p0 + 3.0 * u * u * t * p1 + 3.0 * u * t * t * p2 + t * t * t * p3
}

fn ease_in_out(t: f64) -> f64 {
  if t < 0.5 {
    4.0 * t * t * t
  } else {
    1.0 - (-2.0 * t + 2.0).powi(3) / 2.0
  }
}

/// How quickly this "person" moves and types: a stable factor per profile
/// (0.8 brisk to 1.3 unhurried). One identity keeps its pace from session to
/// session, while different profiles don't share a single machine rhythm.
pub(crate) fn profile_tempo(profile_id: &str) -> f64 {
  // FNV-1a: the same on every build and platform, unlike DefaultHasher.
  let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
  for byte in profile_id.as_bytes() {
    hash ^= u64::from(*byte);
    hash = hash.wrapping_mul(0x0100_0000_01b3);
  }
  0.8 + (hash % 501) as f64 / 1000.0
}

/// Local (year, month, day).
fn today() -> (i32, u32, u32) {
  use chrono::Datelike;
  let now = chrono::Local::now();
  (now.year(), now.month(), now.day())
}

/// Movement time by Fitts' law: far and small targets take longer.
fn fitts_ms(distance: f64, target_size: f64, tempo: f64) -> f64 {
  let difficulty = (distance / target_size.max(8.0) + 1.0).log2();
  ((110.0 + 135.0 * difficulty) * tempo).clamp(90.0, 1500.0)
}

/// One curved stroke from `from` to `to` lasting about `total_ms`.
fn stroke(
  from: (f64, f64),
  to: (f64, f64),
  viewport: (f64, f64),
  total_ms: f64,
  bend_scale: f64,
) -> Vec<Value> {
  let mut rng = rand::rng();
  let (dx, dy) = (to.0 - from.0, to.1 - from.1);
  let distance = (dx * dx + dy * dy).sqrt();
  let clamp = |x: f64, y: f64| -> (i64, i64) {
    (
      x.round().clamp(0.0, (viewport.0 - 1.0).max(0.0)) as i64,
      y.round().clamp(0.0, (viewport.1 - 1.0).max(0.0)) as i64,
    )
  };
  if distance < 3.0 {
    let (x, y) = clamp(to.0, to.1);
    return vec![json!({ "type": "pointerMove", "x": x, "y": y, "duration": 0 })];
  }
  // Perpendicular offset for the control points gives a gentle arc.
  let (nx, ny) = (-dy / distance, dx / distance);
  let bend = distance
    * rng.random_range(0.05..0.25)
    * bend_scale
    * if rng.random_bool(0.5) { 1.0 } else { -1.0 };
  let c1 = (
    from.0 + dx * rng.random_range(0.2..0.4) + nx * bend,
    from.1 + dy * rng.random_range(0.2..0.4) + ny * bend,
  );
  let c2 = (
    from.0 + dx * rng.random_range(0.6..0.85) + nx * bend * rng.random_range(0.3..0.9),
    from.1 + dy * rng.random_range(0.6..0.85) + ny * bend * rng.random_range(0.3..0.9),
  );
  let steps = ((distance / 22.0) as usize).clamp(8, 40);
  let mut actions = Vec::with_capacity(steps + 1);
  let mut previous_t = 0.0;
  for i in 1..=steps {
    let t = ease_in_out(i as f64 / steps as f64);
    let jitter = if i < steps {
      rng.random_range(-1.2..1.2)
    } else {
      0.0
    };
    let x = bezier(from.0, c1.0, c2.0, to.0, t) + jitter;
    let y = bezier(from.1, c1.1, c2.1, to.1, t) + jitter;
    let (x, y) = clamp(x, y);
    let duration = ((t - previous_t) * total_ms).max(4.0) as u64;
    previous_t = t;
    actions.push(json!({ "type": "pointerMove", "x": x, "y": y, "duration": duration }));
  }
  actions
}

/// A human-looking mouse path from `from` to `to` as BiDi pointer actions,
/// clamped to the viewport: a curved stroke timed by Fitts' law and, on
/// long moves, sometimes a slight overshoot and a short correction back,
/// the way a hand lands on a target.
fn mouse_path(
  from: (f64, f64),
  to: (f64, f64),
  viewport: (f64, f64),
  target_size: f64,
  tempo: f64,
) -> Vec<Value> {
  let (dx, dy) = (to.0 - from.0, to.1 - from.1);
  let distance = (dx * dx + dy * dy).sqrt();
  let total_ms = fitts_ms(distance, target_size, tempo) * rand::rng().random_range(0.85..1.2);
  let overshoot = distance > 220.0 && rand::rng().random_bool(0.3);
  if !overshoot {
    return stroke(from, to, viewport, total_ms, 1.0);
  }
  let (ux, uy) = (dx / distance, dy / distance);
  let (beyond, aside, pause, correction_ms) = {
    let mut rng = rand::rng();
    (
      distance * rng.random_range(0.03..0.08),
      rng.random_range(-6.0..6.0),
      rng.random_range(30..110u64),
      rng.random_range(110.0..240.0) * tempo,
    )
  };
  let past = (
    to.0 + ux * beyond - uy * aside,
    to.1 + uy * beyond + ux * aside,
  );
  let mut actions = stroke(from, past, viewport, total_ms * 0.9, 1.0);
  actions.push(json!({ "type": "pause", "duration": pause }));
  actions.extend(stroke(past, to, viewport, correction_ms, 0.4));
  actions
}

impl Executor {
  pub async fn new(
    client: BidiClient,
    profile_id: String,
    profile_name: String,
    run_id: String,
    vars: HashMap<String, String>,
    cancel: CancellationToken,
    reporter: Arc<dyn Reporter>,
  ) -> Result<Self, String> {
    let contexts = client.top_level_contexts().await?;
    let context = match contexts.first() {
      Some((id, _)) => id.clone(),
      None => client
        .send("browsingContext.create", json!({ "type": "tab" }))
        .await?
        .get("context")
        .and_then(Value::as_str)
        .ok_or("Could not open a tab")?
        .to_string(),
    };
    let http = reqwest::Client::builder()
      .timeout(Duration::from_secs(60))
      .build()
      .map_err(|e| e.to_string())?;
    let profile_id_for_tempo = profile_id.clone();
    let mut executor = Self {
      client,
      context,
      vars,
      profile_id,
      profile_name,
      run_id,
      cancel,
      reporter,
      mouse: None,
      viewport: (1280.0, 720.0),
      screenshot_count: 0,
      http,
      secrets: HashMap::new(),
      account_totp: None,
      totp_keys: Vec::new(),
      secret_vars: std::collections::HashSet::new(),
      private_inputs: std::collections::HashSet::new(),
      picked_lines: std::sync::Mutex::new(HashMap::new()),
      tempo: profile_tempo(&profile_id_for_tempo),
      identity: super::identity::Identity::generate("en", today(), None),

      mailbox: None,
      scenario_depth: 0,
      failure_shots: 0,
    };
    // The run's made-up person speaks the browser's language (or the
    // `fake_locale` variable's).
    let locale = match executor
      .vars
      .get("fake_locale")
      .map(|v| v.trim().to_string())
      .filter(|v| !v.is_empty())
    {
      Some(locale) => locale,
      None => executor
        .js("() => navigator.language || ''", json!([]), false)
        .await
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_default(),
    };
    let domain = executor.vars.get("fake_email_domain").cloned();
    executor.identity = super::identity::Identity::generate(&locale, today(), domain.as_deref());
    // Variable defaults may hold placeholders ("user{{random_digits:4}}",
    // "{{fake.email}}"): resolve them once, so every step sees the same value.
    let snapshot = executor.vars.clone();
    let builtins = executor.builtins();
    for value in executor.vars.values_mut() {
      // Account placeholders wait for `set_account`.
      if value.contains("{{") && !value.contains("account") {
        *value = render_template(value, &snapshot, &builtins);
      }
    }
    Ok(executor)
  }

  /// Give the run the profile's linked account and 2FA keys.
  pub fn set_account(
    &mut self,
    secrets: HashMap<String, String>,
    account_totp: Option<crate::totp::TotpKey>,
  ) {
    self.secrets = secrets;
    self.account_totp = account_totp;
    // Preserve secrecy through chains of scenario defaults as well as direct references.
    self.secret_vars = super::privacy::private_input_names(&self.vars, self.secret_vars.clone());
    self.totp_keys = crate::profile_totp::keys(&self.profile_id);
    // Defaults like "login" = "{{account.login|}}" resolve once, now.
    let pending: Vec<String> = self
      .vars
      .iter()
      .filter(|(_, v)| v.contains("{{") && v.contains("account"))
      .map(|(k, _)| k.clone())
      .collect();
    for key in pending {
      let mut context = self.secrets.clone();
      context.extend(
        self
          .vars
          .iter()
          .filter(|(k, _)| **k != key)
          .map(|(k, v)| (k.clone(), v.clone())),
      );
      let raw = self.vars.get(&key).cloned().unwrap_or_default();
      let value = render_template(&raw, &context, &self.builtins());
      self.secret_vars.insert(key.clone());
      self.vars.insert(key, value);
    }
  }

  pub fn set_private_inputs(&mut self, names: std::collections::HashSet<String>) {
    self.private_inputs = names;
  }

  fn references_private(&self, text: &str) -> bool {
    super::privacy::references_private(text, &self.private_inputs)
      || super::privacy::references_private(text, &self.secret_vars)
  }

  /// The run's variables without account data or explicit per-run inputs.
  pub fn public_vars(&self) -> HashMap<String, String> {
    self
      .vars
      .iter()
      .filter(|(k, _)| !self.secret_vars.contains(*k) && !self.private_inputs.contains(*k))
      .map(|(k, v)| (k.clone(), v.clone()))
      .collect()
  }

  pub(crate) fn has_account(&self) -> bool {
    !self.secrets.is_empty() || self.account_totp.is_some() || !self.totp_keys.is_empty()
  }

  /// Account values and current 2FA codes, computed only when the text asks.
  fn secret_values(&self, text: &str) -> Option<HashMap<String, String>> {
    let wants_account = text.contains("account");
    let wants_totp = text.contains("totp");
    if !(wants_account && !self.secrets.is_empty())
      && !(wants_totp && (self.account_totp.is_some() || !self.totp_keys.is_empty()))
    {
      return None;
    }
    let mut map = HashMap::new();
    if wants_account {
      map.extend(self.secrets.clone());
    }
    if wants_totp {
      if let Some(key) = &self.account_totp {
        let code = key.code_now().code;
        map.insert("account.totp".to_string(), code.clone());
        map.insert("totp".to_string(), code);
      }
      for (label, key) in &self.totp_keys {
        let code = key.code_now().code;
        map
          .entry("totp".to_string())
          .or_insert_with(|| code.clone());
        let label = label.trim();
        map.insert(format!("totp:{label}"), code.clone());
        map.insert(format!("totp:{}", label.to_lowercase()), code);
      }
    }
    Some(map)
  }

  /// The current code of the key labelled `label`, else the account's key,
  /// else the profile's first key.
  fn totp_now(&self, label: Option<&str>) -> Option<crate::totp::TotpCode> {
    let label = label.map(str::trim).filter(|l| !l.is_empty());
    let key = match label {
      Some(label) => self
        .totp_keys
        .iter()
        .find(|(k, _)| k.trim().eq_ignore_ascii_case(label))
        .map(|(_, key)| key),
      None => self
        .account_totp
        .as_ref()
        .or_else(|| self.totp_keys.first().map(|(_, key)| key)),
    }?;
    Some(key.code_now())
  }

  /// Render step text without the account's secrets (for text that leaves
  /// the machine, like an AI prompt).
  fn t_public(&self, text: &str) -> String {
    let mut vars = self.vars.clone();
    for key in self.private_inputs.iter().chain(self.secret_vars.iter()) {
      if let Some(value) = vars.get_mut(key) {
        *value = "[redacted]".to_string();
      }
    }
    render_template(text, &vars, &self.builtins())
  }

  /// Opt-in: bounded console events are retained in memory only.
  pub async fn start_diagnostics_console(
    &self,
  ) -> (
    Option<(
      std::sync::Arc<std::sync::Mutex<std::collections::VecDeque<String>>>,
      tokio::task::JoinHandle<()>,
    )>,
    String,
  ) {
    let mut events = self.client.events();
    if let Err(error) = self.client.subscribe(&["log.entryAdded"]).await {
      return (
        None,
        format!(
          "Unavailable: {}",
          error.chars().take(300).collect::<String>()
        ),
      );
    }
    let lines = std::sync::Arc::new(std::sync::Mutex::new(std::collections::VecDeque::new()));
    let sink = lines.clone();
    let task = tokio::spawn(async move {
      while let Some(event) = events.recv().await {
        if event.get("method").and_then(Value::as_str) != Some("log.entryAdded") {
          continue;
        }
        let params = &event["params"];
        let level = params["level"].as_str().unwrap_or("log");
        let message = params["text"].as_str().unwrap_or("");
        let line: String = format!("[{level}] {message}").chars().take(2000).collect();
        if let Ok(mut list) = sink.lock() {
          list.push_back(line);
          while list.len() > 100 {
            list.pop_front();
          }
        }
      }
    });
    (Some((lines, task)), "Captured after opt-in, potentially from all attached tabs of this profile; last 100 events only. Coverage depends on engine and frames; earlier console events may be missing.".to_string())
  }

  /// Snapshot before closing; raw DOM may contain secrets, so it stays in memory.
  pub async fn diagnostic_dom(&self) -> Result<String, String> {
    let data = self
      .call_function_in(
        &self.context,
        &format!(
          "function(__fnArgs) {{
const __fnSnapshot = ({DOM_SNAPSHOT_JS});
return JSON.stringify(__fnSnapshot(150000));
}}"
        ),
        json!([]),
        false,
      )
      .await?;
    let mut text = data
      .get("value")
      .and_then(Value::as_str)
      .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
      .and_then(|v| v.as_str().map(str::to_string))
      .ok_or_else(|| "Document unavailable".to_string())?;
    // Cross-origin frames cannot be read from the parent document; read each
    // child browsing context directly (best effort, bounded).
    if let Ok(tree) = self
      .bidi_timeout(
        "browsingContext.getTree",
        json!({ "root": self.context }),
        Duration::from_secs(5),
      )
      .await
    {
      let mut children = Vec::new();
      collect_child_contexts(&tree["contexts"], &mut children, 0);
      for (context, url) in children.into_iter().take(12) {
        if text.len() > 300_000 {
          break;
        }
        let declaration = format!(
          "function(__fnArgs) {{
const __fnSnapshot = ({DOM_SNAPSHOT_JS});
return JSON.stringify(__fnSnapshot(40000));
}}"
        );
        let body = match self
          .call_function_in(&context, &declaration, json!([]), false)
          .await
        {
          Ok(v) => v
            .get("value")
            .and_then(Value::as_str)
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
            .and_then(|v| v.as_str().map(str::to_string))
            .unwrap_or_else(|| "(unreadable)".to_string()),
          Err(e) => format!("(unavailable: {})", short(&e, 200)),
        };
        text.push_str(&format!(
          "
<!-- freenut:context {} -->
{}
<!-- /freenut:context -->",
          short(&url, 300),
          body
        ));
      }
    }
    Ok(text.chars().take(300_000).collect())
  }

  /// Address of the active page, for diagnostics.
  pub async fn diagnostic_url(&self) -> Option<String> {
    self.current_url().await.ok()
  }

  /// End the BiDi session so other clients can attach.
  pub async fn finish(&self) {
    let _ = self
      .client
      .send_timeout(
        "input.releaseActions",
        json!({ "context": self.context }),
        Duration::from_secs(5),
      )
      .await;
    self.client.end().await;
  }

  fn builtins(&self) -> HashMap<&'static str, String> {
    let mut map = HashMap::new();
    map.insert("profile.name", self.profile_name.clone());
    map.insert("profile.id", self.profile_id.clone());
    map.insert("run.id", self.run_id.clone());
    map.extend(self.identity.fields(today()));
    // After `temp_mail`, the made-up person's e-mail is the real mailbox.
    if let Some(mailbox) = &self.mailbox {
      map.insert("fake.email", mailbox.address.clone());
    }
    map
  }

  /// A client for the mail service that leaves through the profile's
  /// proxy while its browser runs (so the service sees the site's IP).
  fn mail_client(&self) -> (reqwest::Client, bool) {
    let proxy = crate::proxy_manager::PROXY_MANAGER
      .local_proxy_url_for_profile(&self.profile_id)
      .and_then(|url| reqwest::Proxy::all(url.as_str()).ok());
    let builder = reqwest::Client::builder().timeout(Duration::from_secs(30));
    let proxied = proxy.is_some();
    let builder = match proxy {
      Some(proxy) => builder.no_proxy().proxy(proxy),
      None => builder,
    };
    match builder.build() {
      Ok(client) => (client, proxied),
      Err(_) => (self.http.clone(), false),
    }
  }

  async fn wait_mail(
    &mut self,
    want: &str,
    filters: (&str, &str),
    link_contains: &str,
    pattern: &str,
    timeout: Duration,
  ) -> Result<super::temp_mail::Letter, String> {
    use super::temp_mail;
    let mut mailbox = self
      .mailbox
      .clone()
      .ok_or("Add a “Temporary mailbox” step before waiting for a letter")?;
    // Check the pattern before waiting minutes for a letter.
    temp_mail::extract_code(&temp_mail::Letter::default(), pattern)?;
    let (client, _) = self.mail_client();
    let deadline = tokio::time::Instant::now() + timeout;
    let mut warned = false;
    loop {
      self.check_cancel()?;
      match temp_mail::inbox(&client, &mailbox).await {
        Ok(list) => {
          for summary in list {
            let id = summary
              .get("id")
              .and_then(Value::as_str)
              .unwrap_or("")
              .to_string();
            if id.is_empty() || mailbox.seen.contains(&id) {
              continue;
            }
            let quick = temp_mail::letter_from(&summary, None);
            if !temp_mail::matches(&quick, filters.0, filters.1) {
              continue;
            }
            let full = temp_mail::open(&client, &mailbox, &id).await?;
            let letter = temp_mail::letter_from(&summary, Some(&full));
            let code = temp_mail::extract_code(&letter, pattern)?;
            let link = temp_mail::extract_link(&letter, link_contains);
            let wanted = match want {
              "code" => code.is_some(),
              "link" => link.is_some(),
              "text" => true,
              _ => code.is_some() || link.is_some(),
            };
            if !wanted {
              continue;
            }
            mailbox.seen.push(id);
            self.mailbox = Some(mailbox);
            self
              .vars
              .insert("mail.code".into(), code.unwrap_or_default());
            self
              .vars
              .insert("mail.link".into(), link.unwrap_or_default());
            self
              .vars
              .insert("mail.subject".into(), letter.subject.clone());
            self.vars.insert("mail.from".into(), letter.from.clone());
            self
              .vars
              .insert("mail.text".into(), short(&letter.text, 4000));
            self.private_inputs.extend(
              [
                "mail.code",
                "mail.link",
                "mail.subject",
                "mail.from",
                "mail.text",
              ]
              .into_iter()
              .map(str::to_string),
            );
            return Ok(letter);
          }
        }
        Err(e) if !warned => {
          warned = true;
          self.reporter.log("warn", format!("{e}; still waiting"));
        }
        Err(_) => {}
      }
      if tokio::time::Instant::now() >= deadline {
        return Err(format!(
          "No matching letter came to {} in {} s",
          mailbox.address,
          timeout.as_secs()
        ));
      }
      let pause = rand::rng().random_range(4_000..6_500u64);
      self.sleep_ms(pause).await?;
    }
  }

  /// `{{pick_line:var}}`: a random line of the variable that this run
  /// hasn't used yet (starts over when all were used).
  fn pick_lines(&self, text: &str) -> String {
    const OPEN: &str = "{{pick_line:";
    if !text.contains(OPEN) {
      return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find(OPEN) {
      out.push_str(&rest[..start]);
      let after = &rest[start + OPEN.len()..];
      let Some(end) = after.find("}}") else {
        out.push_str(&rest[start..]);
        return out;
      };
      let name = after[..end].trim();
      let lines: Vec<String> = self
        .vars
        .get(name)
        .map(|v| {
          v.lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(str::to_string)
            .collect()
        })
        .unwrap_or_default();
      if !lines.is_empty() {
        let mut used = self.picked_lines.lock().unwrap_or_else(|e| e.into_inner());
        let taken = used.entry(name.to_string()).or_default();
        let mut fresh: Vec<&String> = lines.iter().filter(|l| !taken.contains(l)).collect();
        if fresh.is_empty() {
          taken.clear();
          fresh = lines.iter().collect();
        }
        let choice = fresh[rand::rng().random_range(0..fresh.len())].clone();
        taken.push(choice.clone());
        out.push_str(&choice);
      }
      rest = &after[end + 2..];
    }
    out.push_str(rest);
    out
  }

  fn t(&self, text: &str) -> String {
    let picked;
    let text = if text.contains("{{pick_line:") {
      picked = self.pick_lines(text);
      picked.as_str()
    } else {
      text
    };
    match self.secret_values(text) {
      None => render_template(text, &self.vars, &self.builtins()),
      Some(mut values) => {
        // Run variables (CSV rows, scenario defaults) win over the account.
        values.extend(self.vars.iter().map(|(k, v)| (k.clone(), v.clone())));
        render_template(text, &values, &self.builtins())
      }
    }
  }

  fn check_cancel(&self) -> Result<(), String> {
    if self.cancel.is_cancelled() {
      Err("Cancelled".to_string())
    } else {
      Ok(())
    }
  }

  async fn sleep_ms(&self, ms: u64) -> Result<(), String> {
    if ms == 0 {
      return self.check_cancel();
    }
    tokio::select! {
      _ = self.cancel.cancelled() => Err("Cancelled".to_string()),
      _ = tokio::time::sleep(Duration::from_millis(ms)) => Ok(()),
    }
  }

  async fn human_pause(&self, min: u64, max: u64) -> Result<(), String> {
    let ms = rand::rng().random_range(min..=max.max(min));
    self.sleep_ms((ms as f64 * self.tempo) as u64).await
  }

  /// A wait with a living hand on the mouse: every second or two the
  /// cursor shifts by a few pixels (never enough to leave what it hovers).
  async fn idle(&mut self, ms: u64) -> Result<(), String> {
    let Some(start) = self.mouse else {
      return self.sleep_ms(ms).await;
    };
    let deadline = tokio::time::Instant::now() + Duration::from_millis(ms);
    loop {
      let remaining = deadline
        .saturating_duration_since(tokio::time::Instant::now())
        .as_millis() as u64;
      let (chunk, drift) = {
        let mut rng = rand::rng();
        (
          rng.random_range(900..2600u64),
          (rng.random_range(-4.0..4.0), rng.random_range(-4.0..4.0)),
        )
      };
      if remaining <= chunk + 300 {
        return self.sleep_ms(remaining).await;
      }
      self.sleep_ms(chunk).await?;
      let x = (start.0 + drift.0).clamp(0.0, self.viewport.0 - 1.0);
      let y = (start.1 + drift.1).clamp(0.0, self.viewport.1 - 1.0);
      let duration = rand::rng().random_range(120..400u64);
      self
        .perform(json!({
          "type": "pointer",
          "id": "mouse",
          "parameters": { "pointerType": "mouse" },
          "actions": [{ "type": "pointerMove", "x": x.round() as i64, "y": y.round() as i64, "duration": duration }],
        }))
        .await?;
    }
  }

  async fn bidi(&self, method: &str, params: Value) -> Result<Value, String> {
    self.check_cancel()?;
    tokio::select! {
      _ = self.cancel.cancelled() => Err("Cancelled".to_string()),
      result = self.client.send(method, params) => result,
    }
  }

  async fn bidi_timeout(
    &self,
    method: &str,
    params: Value,
    timeout: Duration,
  ) -> Result<Value, String> {
    self.check_cancel()?;
    tokio::select! {
      _ = self.cancel.cancelled() => Err("Cancelled".to_string()),
      result = self.client.send_timeout(method, params, timeout) => result,
    }
  }

  /// Call `func` (a JS function expression) with `args` in the page and
  /// return its JSON-serialised result.
  async fn js(&self, func: &str, args: Value, page_world: bool) -> Result<Value, String> {
    let (context, args, transform) = self.frame_target(args).await?;
    let mut value = self.js_in(&context, func, args, page_world).await?;
    if let Some(transform) = transform {
      transform.apply(&mut value);
    }
    Ok(value)
  }

  /// When the first argument is a frame chain (`iframe >>> iframe >>> #el`)
  /// that crosses an origin boundary, resolve the cross-origin frames to
  /// their own BiDi browsing contexts. Returns the context to evaluate in,
  /// the arguments with the remaining in-frame selector, and the transform
  /// from frame coordinates to the top-level viewport. Same-origin chains
  /// keep the in-page path (`__fnFindInFrames`).
  async fn frame_target(
    &self,
    args: Value,
  ) -> Result<(String, Value, Option<FrameTransform>), String> {
    let top = self.context.clone();
    let Some(selector) = args.get(0).and_then(Value::as_str).map(str::to_string) else {
      return Ok((top, args, None));
    };
    if !selector.contains(">>>") {
      return Ok((top, args, None));
    }
    let mut context = top.clone();
    let mut rest = selector;
    let mut transform: Option<FrameTransform> = None;
    for _ in 0..6 {
      let probe = self
        .js_in(&context, FRAME_PROBE_JS, json!([rest]), false)
        .await?;
      if probe.is_null() {
        break;
      }
      let indices: Vec<i64> = probe["indices"]
        .as_array()
        .map(|list| list.iter().filter_map(Value::as_i64).collect())
        .unwrap_or_default();
      if indices.is_empty() || indices.iter().any(|i| *i < 0) {
        return Err(
          "FRAME_INACCESSIBLE: could not map the cross-origin frame to a browsing context"
            .to_string(),
        );
      }
      let tree = self
        .bidi_timeout(
          "browsingContext.getTree",
          json!({ "root": context }),
          Duration::from_secs(5),
        )
        .await?;
      let mut node = tree["contexts"].get(0).cloned().unwrap_or(Value::Null);
      for index in &indices {
        node = node["children"]
          .get(*index as usize)
          .cloned()
          .ok_or_else(|| {
            format!(
              "FRAME_INACCESSIBLE: frame #{index} has no browsing context yet (still loading?)"
            )
          })?;
      }
      let child = node["context"]
        .as_str()
        .ok_or_else(|| "FRAME_INACCESSIBLE: frame context unavailable".to_string())?
        .to_string();
      let num = |key: &str, default: f64| probe[key].as_f64().unwrap_or(default);
      let step = FrameTransform {
        ox: num("ox", 0.0),
        oy: num("oy", 0.0),
        sx: num("sx", 1.0),
        sy: num("sy", 1.0),
        vw: num("vw", 1280.0),
        vh: num("vh", 720.0),
      };
      transform = Some(match transform {
        None => step,
        Some(outer) => FrameTransform {
          ox: outer.ox + outer.sx * step.ox,
          oy: outer.oy + outer.sy * step.oy,
          sx: outer.sx * step.sx,
          sy: outer.sy * step.sy,
          vw: outer.vw,
          vh: outer.vh,
        },
      });
      context = child;
      rest = probe["rest"].as_str().unwrap_or("").to_string();
      if !rest.contains(">>>") {
        break;
      }
    }
    if transform.is_none() {
      return Ok((top, args, None));
    }
    let mut args = args;
    args[0] = Value::String(rest);
    Ok((context, args, transform))
  }

  /// Evaluate `func` in an explicit browsing context.
  async fn js_in(
    &self,
    context: &str,
    func: &str,
    args: Value,
    page_world: bool,
  ) -> Result<Value, String> {
    let declaration = format!(
      "async function(__fnArgs) {{\n{PRELUDE}\nconst __fn = ({func});\nconst __r = await __fn(...JSON.parse(__fnArgs));\ntry {{ return JSON.stringify(__r === undefined ? null : __r); }} catch (e) {{ return JSON.stringify(String(__r)); }}\n}}"
    );
    let raw = self
      .call_function_in(context, &declaration, args, page_world)
      .await?;
    let text = raw.get("value").and_then(Value::as_str).unwrap_or("null");
    Ok(serde_json::from_str(text).unwrap_or(Value::String(text.to_string())))
  }

  async fn call_function(
    &self,
    declaration: &str,
    args: Value,
    page_world: bool,
  ) -> Result<Value, String> {
    self
      .call_function_in(&self.context, declaration, args, page_world)
      .await
  }

  /// Like [`call_function`], but in an explicit browsing context (frame).
  async fn call_function_in(
    &self,
    context: &str,
    declaration: &str,
    args: Value,
    page_world: bool,
  ) -> Result<Value, String> {
    let mut target = json!({ "context": context });
    if !page_world {
      target["sandbox"] = json!(SANDBOX);
    }
    let result = self
      .bidi(
        "script.callFunction",
        json!({
          "functionDeclaration": declaration,
          "target": target,
          "arguments": [{ "type": "string", "value": args.to_string() }],
          "awaitPromise": true,
          "resultOwnership": "none",
          "userActivation": true,
        }),
      )
      .await?;
    match result.get("type").and_then(Value::as_str) {
      Some("exception") => {
        let details = result.get("exceptionDetails");
        let text = details
          .and_then(|d| d.get("text"))
          .and_then(Value::as_str)
          .unwrap_or("Script error");
        Err(text.to_string())
      }
      _ => Ok(result.get("result").cloned().unwrap_or(Value::Null)),
    }
  }

  /// Shared reference to an element, for BiDi commands that need one.
  async fn element_ref(
    &self,
    selector: &str,
    selector_type: SelectorType,
    index: Option<u32>,
  ) -> Result<Value, String> {
    let declaration = format!(
      "function(__fnArgs) {{\n{PRELUDE}\nconst a = JSON.parse(__fnArgs);\nreturn __fnPick(a[0], a[1], a[2]);\n}}"
    );
    let result = self
      .call_function(
        &declaration,
        json!([selector, sel_type(selector_type), index]),
        false,
      )
      .await?;
    match result.get("sharedId").and_then(Value::as_str) {
      Some(id) => Ok(json!({ "sharedId": id })),
      None => Err(format!("Element not found: {selector}")),
    }
  }

  async fn element_state(
    &self,
    selector: &str,
    selector_type: SelectorType,
    index: Option<u32>,
  ) -> Result<(u64, bool), String> {
    let state = self
      .js(
        "(sel, type, index) => { const all = __fnFind(sel, type); const el = __fnPick(sel, type, index); return { count: all.length, visible: __fnVisible(el) }; }",
        json!([selector, sel_type(selector_type), index]),
        false,
      )
      .await?;
    Ok((
      state.get("count").and_then(Value::as_u64).unwrap_or(0),
      state
        .get("visible")
        .and_then(Value::as_bool)
        .unwrap_or(false),
    ))
  }

  async fn rect(
    &mut self,
    selector: &str,
    selector_type: SelectorType,
    index: Option<u32>,
  ) -> Result<Option<Rect>, String> {
    let value = self
      .js(
        "(sel, type, index) => { const el = __fnPick(sel, type, index); return el ? __fnTopRect(el) : null; }",
        json!([selector, sel_type(selector_type), index]),
        false,
      )
      .await?;
    let rect = Rect::from_json(&value);
    if let Some(r) = rect {
      self.viewport = (r.vw, r.vh);
    }
    Ok(rect)
  }

  /// Wait until the element is in the wanted state. Errors while the page
  /// navigates count as "not yet".
  async fn wait_element(
    &self,
    selector: &str,
    selector_type: SelectorType,
    index: Option<u32>,
    state: &str,
    timeout_ms: u64,
  ) -> Result<(), String> {
    let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
    let mut last_error = None;
    loop {
      match self.element_state(selector, selector_type, index).await {
        Ok((count, visible)) => {
          let ok = match state {
            "attached" => count > 0,
            "hidden" | "detached" => count == 0 || !visible,
            _ => visible,
          };
          if ok {
            return Ok(());
          }
        }
        Err(e) if e == "Cancelled" || e.contains("FRAME_") => return Err(e),
        Err(e) => last_error = Some(e),
      }
      if tokio::time::Instant::now() >= deadline {
        let what = match state {
          "attached" => "did not appear",
          "hidden" | "detached" => "did not disappear",
          _ => "is not visible",
        };
        return Err(match last_error {
          Some(e) => format!(
            "Element \"{selector}\" {what} within {} s ({e})",
            timeout_ms / 1000
          ),
          None => format!(
            "Element \"{selector}\" {what} within {} s",
            timeout_ms / 1000
          ),
        });
      }
      self.sleep_ms(POLL_INTERVAL_MS).await?;
    }
  }

  async fn current_url(&self) -> Result<String, String> {
    let tree = self
      .bidi(
        "browsingContext.getTree",
        json!({ "root": self.context, "maxDepth": 0 }),
      )
      .await?;
    Ok(
      tree
        .get("contexts")
        .and_then(Value::as_array)
        .and_then(|c| c.first())
        .and_then(|c| c.get("url"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string(),
    )
  }

  async fn wait_ready(&self, timeout: Duration) -> Result<(), String> {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
      if let Ok(Value::String(state)) = self.js("() => document.readyState", json!([]), false).await
      {
        if state == "complete" || state == "interactive" {
          return Ok(());
        }
      }
      if tokio::time::Instant::now() >= deadline {
        return Ok(());
      }
      self.sleep_ms(POLL_INTERVAL_MS).await?;
    }
  }

  async fn perform(&self, source: Value) -> Result<(), String> {
    self
      .bidi_timeout(
        "input.performActions",
        json!({ "context": self.context, "actions": [source] }),
        Duration::from_secs(120),
      )
      .await
      .map(|_| ())
  }

  /// Move the mouse along a human path.
  async fn move_mouse_to(&mut self, target: (f64, f64)) -> Result<(), String> {
    self.move_mouse_onto(target, 40.0).await
  }

  /// Move the mouse along a human path onto a target about `size` pixels
  /// across (smaller targets are approached more carefully).
  async fn move_mouse_onto(&mut self, target: (f64, f64), size: f64) -> Result<(), String> {
    let start = match self.mouse {
      Some(p) => p,
      None => {
        let mut rng = rand::rng();
        (
          (target.0 + rng.random_range(-260.0..260.0)).clamp(0.0, self.viewport.0 - 1.0),
          (target.1 + rng.random_range(-200.0..200.0)).clamp(0.0, self.viewport.1 - 1.0),
        )
      }
    };
    let mut actions = Vec::new();
    if self.mouse.is_none() {
      actions.push(json!({ "type": "pointerMove", "x": start.0.round() as i64, "y": start.1.round() as i64, "duration": 0 }));
    }
    actions.extend(mouse_path(start, target, self.viewport, size, self.tempo));
    self
      .perform(json!({
        "type": "pointer",
        "id": "mouse",
        "parameters": { "pointerType": "mouse" },
        "actions": actions,
      }))
      .await?;
    self.mouse = Some((
      target.0.clamp(0.0, self.viewport.0 - 1.0),
      target.1.clamp(0.0, self.viewport.1 - 1.0),
    ));
    Ok(())
  }

  /// Wheel-scroll by `dy` (and `dx`) in small, uneven ticks.
  async fn wheel(&mut self, dx: f64, dy: f64) -> Result<(), String> {
    let (px, py) = self
      .mouse
      .unwrap_or((self.viewport.0 / 2.0, self.viewport.1 / 2.0));
    let (px, py) = (
      px.clamp(0.0, self.viewport.0 - 1.0).round() as i64,
      py.clamp(0.0, self.viewport.1 - 1.0).round() as i64,
    );
    let total = dx.abs().max(dy.abs());
    if total < 1.0 {
      return Ok(());
    }
    let actions = {
      let mut rng = rand::rng();
      let tick = rng.random_range(90.0..140.0_f64).max(total / 60.0);
      let ticks = (total / tick).ceil().max(1.0) as usize;
      let mut actions = Vec::with_capacity(ticks * 2);
      let mut done_x = 0.0;
      let mut done_y = 0.0;
      for i in 1..=ticks {
        // A flick: big ticks first, slowing down towards the end.
        let linear = i as f64 / ticks as f64;
        let fraction = 1.0 - (1.0 - linear) * (1.0 - linear);
        let step_x = (dx * fraction - done_x).round();
        let step_y = (dy * fraction - done_y).round();
        done_x += step_x;
        done_y += step_y;
        if step_x == 0.0 && step_y == 0.0 {
          continue;
        }
        actions.push(json!({
          "type": "scroll",
          "x": px,
          "y": py,
          "deltaX": step_x as i64,
          "deltaY": step_y as i64,
          "duration": rng.random_range(15..50),
        }));
        let pause = rng.random_range(20..110) as f64 * (1.0 + linear) * self.tempo;
        actions.push(json!({ "type": "pause", "duration": pause as u64 }));
      }
      // Now and then a long scroll goes a little too far and comes back.
      if dy.abs() > 300.0 && rng.random_bool(0.12) {
        let back = -dy.signum() * rng.random_range(30.0..90.0_f64);
        actions.push(json!({ "type": "pause", "duration": rng.random_range(150..400) }));
        actions.push(json!({
          "type": "scroll",
          "x": px,
          "y": py,
          "deltaX": 0,
          "deltaY": back.round() as i64,
          "duration": rng.random_range(20..60),
        }));
      }
      actions
    };
    self
      .perform(json!({ "type": "wheel", "id": "wheel", "actions": actions }))
      .await
  }

  /// Bring the element into view with wheel scrolling (falls back to
  /// scrollIntoView for nested scroll containers) and return its box.
  async fn scroll_into_view(
    &mut self,
    selector: &str,
    selector_type: SelectorType,
    index: Option<u32>,
  ) -> Result<Rect, String> {
    if selector.contains(">>>") {
      self
        .js(
          "(sel, type, index) => { const el = __fnPick(sel, type, index); if (el) el.scrollIntoView({ block: 'center', inline: 'center' }); return true; }",
          json!([selector, sel_type(selector_type), index]),
          false,
        )
        .await?;
      self.sleep_ms(120).await?;
    }
    let mut previous: Option<Rect> = None;
    for attempt in 0..6 {
      let rect = self
        .rect(selector, selector_type, index)
        .await?
        .ok_or_else(|| format!("Element not found: {selector}"))?;
      if rect.in_view() {
        return Ok(rect);
      }
      let stuck = previous
        .map(|p| (p.y - rect.y).abs() < 1.0 && (p.x - rect.x).abs() < 1.0)
        .unwrap_or(false);
      if stuck || attempt >= 3 {
        self
          .js(
            "(sel, type, index) => { const el = __fnPick(sel, type, index); if (el) el.scrollIntoView({ block: 'center', inline: 'center' }); return true; }",
            json!([selector, sel_type(selector_type), index]),
            false,
          )
          .await?;
        self.sleep_ms(120).await?;
      } else {
        let (cx, cy) = rect.center();
        let dy = cy - rect.vh / 2.0 + rand::rng().random_range(-40.0..40.0);
        let dx = if cx < 0.0 || cx > rect.vw {
          cx - rect.vw / 2.0
        } else {
          0.0
        };
        self.wheel(dx, dy).await?;
        self.human_pause(150, 350).await?;
      }
      previous = Some(rect);
    }
    self
      .rect(selector, selector_type, index)
      .await?
      .ok_or_else(|| format!("Element not found: {selector}"))
  }

  /// Wait for, scroll to and move the mouse onto an element. Returns the
  /// point under the cursor.
  async fn approach(
    &mut self,
    selector: &str,
    selector_type: SelectorType,
    index: Option<u32>,
    timeout_ms: Option<u64>,
  ) -> Result<(f64, f64), String> {
    self
      .wait_element(
        selector,
        selector_type,
        index,
        "visible",
        timeout_ms.unwrap_or(DEFAULT_ELEMENT_TIMEOUT_MS),
      )
      .await?;
    let rect = self
      .scroll_into_view(selector, selector_type, index)
      .await?;
    // A random point in the inner part of the element, biased to the centre.
    let point = {
      let mut rng = rand::rng();
      let fx = 0.5 + (rng.random_range(-0.3..0.3) + rng.random_range(-0.3..0.3)) / 2.0;
      let fy = 0.5 + (rng.random_range(-0.3..0.3) + rng.random_range(-0.3..0.3)) / 2.0;
      (rect.x + rect.w * fx, rect.y + rect.h * fy)
    };
    self
      .move_mouse_onto(point, rect.w.min(rect.h).max(1.0))
      .await?;
    Ok(point)
  }

  async fn click_here(&mut self, button: u8, double: bool) -> Result<(), String> {
    let actions = {
      let mut rng = rand::rng();
      let mut actions = vec![json!({ "type": "pause", "duration": rng.random_range(40..140) })];
      let clicks = if double { 2 } else { 1 };
      for i in 0..clicks {
        if i > 0 {
          actions.push(json!({ "type": "pause", "duration": rng.random_range(70..140) }));
        }
        actions.push(json!({ "type": "pointerDown", "button": button }));
        actions.push(json!({ "type": "pause", "duration": rng.random_range(45..120) }));
        actions.push(json!({ "type": "pointerUp", "button": button }));
      }
      actions
    };
    self
      .perform(json!({
        "type": "pointer",
        "id": "mouse",
        "parameters": { "pointerType": "mouse" },
        "actions": actions,
      }))
      .await
  }

  async fn press_keys(&self, keys: &[String], hold_ms: u64) -> Result<(), String> {
    let mut actions = Vec::new();
    for key in keys {
      actions.push(json!({ "type": "keyDown", "value": key }));
    }
    actions.push(json!({ "type": "pause", "duration": hold_ms }));
    for key in keys.iter().rev() {
      actions.push(json!({ "type": "keyUp", "value": key }));
    }
    self
      .perform(json!({ "type": "key", "id": "keyboard", "actions": actions }))
      .await
  }

  fn key_for_char(c: char) -> String {
    match c {
      '\n' => "\u{E007}".to_string(),
      '\t' => "\u{E004}".to_string(),
      other => other.to_string(),
    }
  }

  /// Type text with real key events.
  async fn type_text(
    &self,
    text: &str,
    human: bool,
    wpm: Option<f64>,
    delay: (u64, u64),
  ) -> Result<(), String> {
    // (pause before, key) pairs.
    let mut keys: Vec<(u64, String)> = Vec::new();
    {
      let mut rng = rand::rng();
      if human {
        let events =
          crate::human_typing::MarkovTyper::new(text, Some(wpm.unwrap_or(70.0 / self.tempo))).run();
        let mut previous = 0.0;
        for event in events {
          let pause = ((event.time - previous) * 1000.0).max(0.0) as u64;
          previous = event.time;
          let key = match event.action {
            crate::human_typing::TypingAction::Char(c) => Self::key_for_char(c),
            crate::human_typing::TypingAction::Backspace => "\u{E003}".to_string(),
          };
          keys.push((pause.min(3000), key));
        }
      } else {
        let (lo, hi) = (delay.0.min(delay.1), delay.0.max(delay.1));
        for c in text.chars() {
          keys.push((rng.random_range(lo..=hi), Self::key_for_char(c)));
        }
      }
    }
    for chunk in keys.chunks(30) {
      self.check_cancel()?;
      let mut actions = Vec::with_capacity(chunk.len() * 4);
      {
        let mut rng = rand::rng();
        for (pause, key) in chunk {
          let hold = rng.random_range(18..65).min((*pause / 2).max(8));
          let before = pause.saturating_sub(hold);
          if before > 0 {
            actions.push(json!({ "type": "pause", "duration": before }));
          }
          actions.push(json!({ "type": "keyDown", "value": key }));
          actions.push(json!({ "type": "pause", "duration": hold }));
          actions.push(json!({ "type": "keyUp", "value": key }));
        }
      }
      self
        .perform(json!({ "type": "key", "id": "keyboard", "actions": actions }))
        .await?;
    }
    Ok(())
  }

  async fn navigate(&mut self, url: &str, wait_until: Option<&str>) -> Result<(), String> {
    let mut url = url.trim().to_string();
    if !url.contains("://") && !url.starts_with("about:") && !url.starts_with("data:") {
      url = format!("https://{url}");
    }
    let wait = match wait_until.unwrap_or("complete") {
      "none" => "none",
      "interactive" | "domcontentloaded" => "interactive",
      _ => "complete",
    };
    self
      .bidi_timeout(
        "browsingContext.navigate",
        json!({ "context": self.context, "url": url, "wait": wait }),
        NAVIGATION_TIMEOUT,
      )
      .await?;
    Ok(())
  }

  async fn user_script(&self, script: &str, page_world: bool) -> Result<Value, String> {
    let trimmed = script.trim().trim_end_matches(';').trim();
    if trimmed.is_empty() {
      return Ok(Value::Null);
    }
    let as_expression = format!("async () => ({trimmed}\n)");
    match self.js(&as_expression, json!([]), page_world).await {
      Err(e) if e.contains("SyntaxError") => {
        let as_body = format!("async () => {{\n{script}\n}}");
        self.js(&as_body, json!([]), page_world).await
      }
      other => other,
    }
  }

  /// Scenario variables are strings in `vars` for compatibility; parsed
  /// JSON objects and arrays are also available separately as `objects`.
  async fn user_script_with_vars(
    &self,
    script: &str,
    page_world: bool,
    vars: Value,
    objects: Value,
  ) -> Result<Value, String> {
    let trimmed = script.trim().trim_end_matches(';').trim();
    if trimmed.is_empty() {
      return Ok(Value::Null);
    }
    let as_expression = format!("async (vars, objects) => ({trimmed}\n)");
    match self
      .js(
        &as_expression,
        json!([vars.clone(), objects.clone()]),
        page_world,
      )
      .await
    {
      Err(e) if e.contains("SyntaxError") => {
        let as_body = format!("async (vars, objects) => {{\n{script}\n}}");
        self.js(&as_body, json!([vars, objects]), page_world).await
      }
      other => other,
    }
  }

  async fn eval_condition(&mut self, condition: &Condition) -> Result<bool, String> {
    Ok(match condition {
      Condition::ElementExists {
        selector,
        selector_type,
      } => {
        let selector = self.t(selector);
        self.element_state(&selector, *selector_type, None).await?.0 > 0
      }
      Condition::ElementVisible {
        selector,
        selector_type,
      } => {
        let selector = self.t(selector);
        self.element_state(&selector, *selector_type, None).await?.1
      }
      Condition::TextOnPage { text } => {
        let text = self.t(text);
        truthy(
          &self
            .js(
              "(t) => ((document.body && document.body.innerText) || '').toLowerCase().includes(String(t).toLowerCase())",
              json!([text]),
              false,
            )
            .await?,
        )
      }
      Condition::UrlContains { value } => {
        let value = self.t(value);
        self.current_url().await?.contains(&value)
      }
      Condition::VariableEquals { variable, value } => {
        let value = self.t(value);
        self
          .vars
          .get(variable)
          .map(|v| v == &value)
          .unwrap_or(value.is_empty())
      }
      Condition::VariableContains { variable, value } => {
        let value = self.t(value);
        self
          .vars
          .get(variable)
          .map(|v| v.contains(&value))
          .unwrap_or(false)
      }
      Condition::VariableNotEmpty { variable } => self
        .vars
        .get(variable)
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false),
      Condition::VariableMatches { variable, pattern } => {
        let pattern = self.t(pattern);
        let re = regex_lite::Regex::new(&pattern).map_err(|e| format!("Bad pattern: {e}"))?;
        self
          .vars
          .get(variable)
          .map(|v| re.is_match(v))
          .unwrap_or(false)
      }
      Condition::Script { script } => {
        let script = self.t(script);
        truthy(&self.user_script(&script, false).await?)
      }
    })
  }

  /// Run a list of steps.
  pub fn run_steps<'a>(&'a mut self, steps: &'a [Step], depth: usize) -> StepFuture<'a> {
    Box::pin(async move {
      for step in steps {
        if !step.enabled {
          continue;
        }
        self.check_cancel()?;
        self.pause_point(step).await?;
        self.reporter.step(step, depth);
        let attempts = step.retries.min(10) + 1;
        let mut attempt = 1;
        let result = loop {
          match self.run_action_timed(step, depth).await {
            Err(e) if e != "Cancelled" && attempt < attempts => {
              self.reporter.log(
                "warn",
                format!("Attempt {attempt}/{attempts} failed: {e}. Retrying"),
              );
              attempt += 1;
              self
                .sleep_ms(step.retry_delay_ms.unwrap_or(1000).min(120_000))
                .await?;
            }
            other => break other,
          }
        };
        match result {
          Ok(Flow::Next) => self.reporter.step_done(),
          Ok(flow) => return Ok(flow),
          Err(e) if e == "Cancelled" => return Err(e),
          Err(e) if step.continue_on_error => {
            self
              .reporter
              .log("warn", format!("Step failed, continuing: {e}"));
          }
          Err(e) => {
            self.capture_failure(step).await;
            let name = step
              .label
              .clone()
              .unwrap_or_else(|| step.action.kind().to_string());
            return Err(format!("{name}: {e}"));
          }
        }
      }
      Ok(Flow::Next)
    })
  }

  /// Hold the probe's facts against the exit IP and the profile's claims.
  async fn assess_leaks(&self, facts: &Value) -> super::leak_check::LeakReport {
    use super::leak_check::{assess, ExitGeo, Expectations};
    let ip = facts.get("ip").and_then(Value::as_str).map(str::to_string);
    let profile_id = self.profile_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
      let geo = ExitGeo::lookup(ip.as_deref());
      let profile = crate::profile::ProfileManager::instance()
        .list_profiles()
        .ok()
        .and_then(|all| all.into_iter().find(|p| p.id.to_string() == profile_id));
      let config = profile.as_ref().and_then(|p| p.camoufox_config.clone());
      let expect = Expectations {
        os: config.as_ref().and_then(|c| c.os.clone()),
        refresh_geo_on_launch: config
          .as_ref()
          .and_then(|c| c.refresh_geo_on_launch)
          .unwrap_or(true),
      };
      (geo, expect)
    })
    .await
    .map(|(geo, expect)| {
      let speaks = |region: &str, language: &str| {
        crate::geolocation::locale_selector().and_then(|s| s.region_speaks(region, language))
      };
      assess(facts, &geo, &expect, &speaks)
    })
    .unwrap_or_else(|_| {
      assess(
        facts,
        &ExitGeo::default(),
        &Expectations::default(),
        &|_, _| None,
      )
    })
  }

  async fn run_action(&mut self, action: &Action, depth: usize) -> Result<Flow, String> {
    match action {
      Action::Navigate { url, wait_until } => {
        let url = self.t(url);
        self.navigate(&url, wait_until.as_deref()).await?;
        self.mouse = None;
      }
      Action::Click {
        selector,
        selector_type,
        index,
        button,
        double,
        timeout_ms,
      } => {
        let selector = self.t(selector);
        self
          .approach(&selector, *selector_type, *index, *timeout_ms)
          .await?;
        let button = match button.as_deref() {
          Some("right") => 2,
          Some("middle") => 1,
          _ => 0,
        };
        self.click_here(button, *double).await?;
        self.human_pause(120, 350).await?;
      }
      Action::Hover {
        selector,
        selector_type,
        index,
        timeout_ms,
      } => {
        let selector = self.t(selector);
        self
          .approach(&selector, *selector_type, *index, *timeout_ms)
          .await?;
        self.human_pause(200, 500).await?;
      }
      Action::Type {
        selector,
        selector_type,
        index,
        text,
        clear,
        human,
        wpm,
        delay_min_ms,
        delay_max_ms,
        press_enter,
        timeout_ms,
      } => {
        let selector = self.t(selector);
        let text = self.t(text);
        if !selector.trim().is_empty() {
          self
            .approach(&selector, *selector_type, *index, *timeout_ms)
            .await?;
          self.click_here(0, false).await?;
          self.human_pause(150, 400).await?;
        }
        if *clear {
          self
            .press_keys(&[key_value("mod").unwrap_or_default(), "a".to_string()], 60)
            .await?;
          self.human_pause(60, 160).await?;
          self.press_keys(&["\u{E003}".to_string()], 50).await?;
          self.human_pause(100, 250).await?;
        }
        self
          .type_text(
            &text,
            *human,
            *wpm,
            (delay_min_ms.unwrap_or(40), delay_max_ms.unwrap_or(110)),
          )
          .await?;
        if *press_enter {
          self.human_pause(200, 600).await?;
          self.press_keys(&["\u{E007}".to_string()], 70).await?;
        }
      }
      Action::PressKey { key, times } => {
        let keys = parse_combo(&self.t(key))?;
        for i in 0..times.unwrap_or(1).max(1) {
          if i > 0 {
            self.human_pause(80, 220).await?;
          }
          let hold = rand::rng().random_range(50..110);
          self.press_keys(&keys, hold).await?;
        }
      }
      Action::SelectOption {
        selector,
        selector_type,
        value,
        timeout_ms,
      } => {
        let selector = self.t(selector);
        let value = self.t(value);
        self
          .approach(&selector, *selector_type, None, *timeout_ms)
          .await?;
        let chosen = self
          .js(
            r#"(sel, type, wanted) => {
              const el = __fnPick(sel, type, null);
              if (!el || !el.options) throw new Error('Not a <select> element');
              const w = String(wanted).trim().toLowerCase();
              const opts = Array.from(el.options);
              const opt = opts.find((o) => o.value === wanted) || opts.find((o) => o.text.trim().toLowerCase() === w) || opts.find((o) => o.text.trim().toLowerCase().includes(w));
              if (!opt) throw new Error('No option "' + wanted + '"');
              el.focus();
              el.value = opt.value;
              opt.selected = true;
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
              return opt.text;
            }"#,
            json!([selector, sel_type(*selector_type), value]),
            false,
          )
          .await?;
        self
          .reporter
          .log("info", format!("Selected \"{}\"", value_to_text(&chosen)));
      }
      Action::UploadFile {
        selector,
        selector_type,
        files,
        timeout_ms,
      } => {
        let selector = self.t(selector);
        let files: Vec<String> = self
          .t(files)
          .lines()
          .map(|l| l.trim().to_string())
          .filter(|l| !l.is_empty())
          .collect();
        for file in &files {
          if !std::path::Path::new(file).exists() {
            return Err(format!("File not found: {file}"));
          }
        }
        self
          .wait_element(
            &selector,
            *selector_type,
            None,
            "attached",
            timeout_ms.unwrap_or(DEFAULT_ELEMENT_TIMEOUT_MS),
          )
          .await?;
        if selector.contains(">>>") {
          return Err("FRAME_UNSUPPORTED: file upload and element screenshots inside frames are not supported; use the full-page screenshot or a top-level element".into());
        }
        let element = self.element_ref(&selector, *selector_type, None).await?;
        self
          .bidi(
            "input.setFiles",
            json!({ "context": self.context, "element": element, "files": files }),
          )
          .await?;
      }
      Action::Wait { ms, max_ms } => {
        let ms = match max_ms {
          Some(max) if *max > *ms => rand::rng().random_range(*ms..=*max),
          _ => *ms,
        };
        if ms >= 2000 {
          self.idle(ms).await?;
        } else {
          self.sleep_ms(ms).await?;
        }
      }
      Action::WaitForElement {
        selector,
        selector_type,
        state,
        timeout_ms,
      } => {
        let selector = self.t(selector);
        self
          .wait_element(
            &selector,
            *selector_type,
            None,
            state.as_deref().unwrap_or("visible"),
            timeout_ms.unwrap_or(30_000),
          )
          .await?;
      }
      Action::WaitForUrl {
        contains,
        timeout_ms,
      } => {
        let wanted = self.t(contains);
        let deadline =
          tokio::time::Instant::now() + Duration::from_millis(timeout_ms.unwrap_or(30_000));
        loop {
          if self
            .current_url()
            .await
            .map(|u| u.contains(&wanted))
            .unwrap_or(false)
          {
            break;
          }
          if tokio::time::Instant::now() >= deadline {
            return Err(format!("URL did not contain \"{wanted}\" in time"));
          }
          self.sleep_ms(POLL_INTERVAL_MS).await?;
        }
      }
      Action::Scroll {
        selector,
        selector_type,
        pixels,
        to,
      } => {
        if let Some(selector) = selector.as_deref().filter(|s| !s.trim().is_empty()) {
          let selector = self.t(selector);
          self
            .wait_element(
              &selector,
              *selector_type,
              None,
              "attached",
              DEFAULT_ELEMENT_TIMEOUT_MS,
            )
            .await?;
          self
            .scroll_into_view(&selector, *selector_type, None)
            .await?;
        } else {
          let metrics = self
            .js(
              "() => ({ y: window.scrollY, max: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0) - window.innerHeight, vw: window.innerWidth, vh: window.innerHeight })",
              json!([]),
              false,
            )
            .await?;
          let y = metrics.get("y").and_then(Value::as_f64).unwrap_or(0.0);
          let max = metrics
            .get("max")
            .and_then(Value::as_f64)
            .unwrap_or(0.0)
            .max(0.0);
          self.viewport = (
            metrics
              .get("vw")
              .and_then(Value::as_f64)
              .unwrap_or(self.viewport.0)
              .max(1.0),
            metrics
              .get("vh")
              .and_then(Value::as_f64)
              .unwrap_or(self.viewport.1)
              .max(1.0),
          );
          let delta = match to.as_deref() {
            Some("top") => -y,
            Some("bottom") => max - y,
            _ => pixels.unwrap_or(600) as f64,
          };
          self.wheel(0.0, delta).await?;
          self.human_pause(150, 300).await?;
          let after = self.js("() => window.scrollY", json!([]), false).await?;
          if (after.as_f64().unwrap_or(y) - y).abs() < 1.0
            && delta.abs() >= 1.0
            && !(delta > 0.0 && y >= max)
            && !(delta < 0.0 && y <= 0.0)
          {
            // Wheel events didn't reach the page (e.g. headless without a
            // focused window); scroll programmatically.
            self
              .js(
                "(d) => { window.scrollBy({ top: d, behavior: 'smooth' }); return true; }",
                json!([delta]),
                false,
              )
              .await?;
            self.sleep_ms(400).await?;
          }
        }
      }
      Action::Screenshot {
        name,
        full_page,
        selector,
        selector_type,
      } => {
        let mut params = json!({
          "context": self.context,
          "origin": if *full_page { "document" } else { "viewport" },
        });
        if let Some(selector) = selector.as_deref().filter(|s| !s.trim().is_empty()) {
          let selector = self.t(selector);
          self
            .wait_element(
              &selector,
              *selector_type,
              None,
              "visible",
              DEFAULT_ELEMENT_TIMEOUT_MS,
            )
            .await?;
          if selector.contains(">>>") {
            return Err("FRAME_UNSUPPORTED: file upload and element screenshots inside frames are not supported; use the full-page screenshot or a top-level element".into());
          }
          let element = self.element_ref(&selector, *selector_type, None).await?;
          params["clip"] = json!({ "type": "element", "element": element });
        }
        let shot = self
          .bidi_timeout(
            "browsingContext.captureScreenshot",
            params,
            Duration::from_secs(60),
          )
          .await?;
        let data = shot
          .get("data")
          .and_then(Value::as_str)
          .ok_or("No screenshot data")?;
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD
          .decode(data)
          .map_err(|e| e.to_string())?;
        self.screenshot_count += 1;
        let base = name
          .as_deref()
          .map(|n| self.t(n))
          .filter(|n| !n.trim().is_empty())
          .unwrap_or_else(|| format!("shot-{}", self.screenshot_count));
        let dir = screenshots_dir().join(sanitize_file_part(&self.run_id));
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = dir.join(format!(
          "{}-{}-{}.png",
          sanitize_file_part(&self.profile_name),
          sanitize_file_part(&base),
          self.screenshot_count
        ));
        std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
        let path = path.to_string_lossy().to_string();
        self
          .vars
          .insert("last_screenshot".to_string(), path.clone());
        self.reporter.screenshot(path);
      }
      Action::Evaluate {
        script,
        save_as,
        page_world,
      } => {
        let script = self.t(script);
        let result = self.user_script(&script, *page_world).await?;
        let text = value_to_text(&result);
        if let Some(name) = save_as.as_deref().filter(|n| !n.trim().is_empty()) {
          let name = name.trim().to_string();
          self.private_inputs.insert(name.clone());
          self.vars.insert(name, text);
          self
            .reporter
            .log("info", "Script result saved (private)".into());
        }
      }
      Action::Extract {
        selector,
        selector_type,
        attribute,
        save_as,
        all,
        timeout_ms,
      } => {
        let selector = self.t(selector);
        self
          .wait_element(
            &selector,
            *selector_type,
            None,
            "attached",
            timeout_ms.unwrap_or(10_000),
          )
          .await?;
        let values = self
          .js(
            r#"(sel, type, attr, all) => {
              const read = (el) => {
                if (!attr || attr === 'text') return (el.innerText || el.textContent || '').trim();
                if (attr === 'html') return el.innerHTML;
                if (attr === 'outer_html') return el.outerHTML;
                if (attr === 'value') return el.value == null ? '' : String(el.value);
                if (attr === 'href' || attr === 'src') return el[attr] || el.getAttribute(attr) || '';
                const v = el.getAttribute(attr);
                return v == null ? '' : v;
              };
              const els = all ? __fnFind(sel, type) : [__fnPick(sel, type, null)].filter(Boolean);
              return els.map(read);
            }"#,
            json!([selector, sel_type(*selector_type), attribute.clone().unwrap_or_default(), all]),
            false,
          )
          .await?;
        let list: Vec<String> = values
          .as_array()
          .map(|a| a.iter().map(value_to_text).collect())
          .unwrap_or_default();
        let joined = list.join("\n");
        let name = save_as.trim().to_string();
        self.private_inputs.insert(name.clone());
        self.vars.insert(name, joined);
        self
          .reporter
          .log("info", "Extracted value saved (private)".into());
      }
      Action::SetVariable { name, value } => {
        let secret = super::privacy::references_private(value, &self.secret_vars);
        let private = self.references_private(value);
        let value = self.t(value);
        let name = name.trim().to_string();
        if secret {
          self.secret_vars.insert(name.clone());
        } else if private {
          self.private_inputs.insert(name.clone());
        }
        self.vars.insert(name, value);
      }
      Action::If {
        condition,
        negate,
        then,
        otherwise,
      } => {
        let result = self.eval_condition(condition).await? != *negate;
        self.reporter.log(
          "info",
          format!("Condition is {}", if result { "true" } else { "false" }),
        );
        let branch = if result { then } else { otherwise };
        return self.run_steps(branch, depth + 1).await;
      }
      Action::Loop {
        times,
        over,
        item_variable,
        condition,
        max_iterations,
        steps,
      } => {
        let item_variable = item_variable
          .clone()
          .filter(|v| !v.trim().is_empty())
          .unwrap_or_else(|| "item".to_string());
        let items: Option<Vec<String>> =
          over
            .as_deref()
            .filter(|o| !o.trim().is_empty())
            .map(|name| {
              self
                .vars
                .get(name.trim())
                .map(|v| {
                  v.lines()
                    .map(|l| l.trim_end_matches('\r').to_string())
                    .filter(|l| !l.trim().is_empty())
                    .collect()
                })
                .unwrap_or_default()
            });
        let limit = match (&items, times, condition) {
          (Some(items), _, _) => items.len() as u64,
          (None, Some(n), None) => *n as u64,
          (None, Some(n), Some(_)) => (*n as u64).min(max_iterations.unwrap_or(u32::MAX) as u64),
          (None, None, Some(_)) => max_iterations.unwrap_or(1000) as u64,
          (None, None, None) => max_iterations.unwrap_or(1) as u64,
        };
        let mut iteration = 0u64;
        while iteration < limit {
          self.check_cancel()?;
          if let Some(condition) = condition {
            if !self.eval_condition(condition).await? {
              break;
            }
          }
          self
            .vars
            .insert("loop_index".to_string(), iteration.to_string());
          self
            .vars
            .insert("loop_number".to_string(), (iteration + 1).to_string());
          if let Some(items) = &items {
            self
              .vars
              .insert(item_variable.clone(), items[iteration as usize].clone());
          }
          match self.run_steps(steps, depth + 1).await? {
            Flow::Next | Flow::Continue => {}
            Flow::Break => break,
            stop @ Flow::Stop { .. } => return Ok(stop),
          }
          iteration += 1;
        }
      }
      Action::Switch { value, steps } => return self.run_switch(value, steps, depth).await,
      Action::Case { .. } => {
        return Err("A case block only works inside a switch block".to_string())
      }
      Action::Break => return Ok(Flow::Break),
      Action::Continue => return Ok(Flow::Continue),
      Action::Try {
        steps,
        catch,
        finally,
        error_variable,
      } => {
        let mut outcome = self.run_steps(steps, depth + 1).await;
        let failed = match &outcome {
          Err(e) if e != "Cancelled" => Some(e.clone()),
          _ => None,
        };
        if let Some(message) = failed {
          let name = error_variable
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .unwrap_or("error");
          self
            .reporter
            .log("warn", format!("Caught: {}", short(&message, 300)));
          self.vars.insert(name.to_string(), message);
          outcome = self.run_steps(catch, depth + 1).await;
        }
        if !matches!(&outcome, Err(e) if e == "Cancelled") && !finally.is_empty() {
          let cleanup = self.run_steps(finally, depth + 1).await;
          if outcome.is_ok() {
            if let Err(e) = cleanup {
              outcome = Err(e);
            }
          }
        }
        return outcome;
      }
      Action::Assert {
        condition,
        negate,
        message,
      } => {
        if self.eval_condition(condition).await? == *negate {
          let message = message
            .as_deref()
            .map(|m| self.t_public(m))
            .filter(|m| !m.trim().is_empty())
            .unwrap_or_else(|| "Assertion failed".to_string());
          return Err(message);
        }
      }
      Action::Transform {
        op,
        input,
        pattern,
        replacement,
        save_as,
      } => {
        let secret = [
          Some(input.as_str()),
          pattern.as_deref(),
          replacement.as_deref(),
        ]
        .into_iter()
        .flatten()
        .any(|v| super::privacy::references_private(v, &self.secret_vars));
        let private = [
          Some(input.as_str()),
          pattern.as_deref(),
          replacement.as_deref(),
        ]
        .into_iter()
        .flatten()
        .any(|v| self.references_private(v));
        let input = self.t(input);
        let pattern = pattern.as_deref().map(|p| self.t(p));
        let replacement = replacement.as_deref().map(|r| self.t(r));
        let out = transform_text(op, &input, pattern.as_deref(), replacement.as_deref())?;
        let name = save_as.trim().to_string();
        if secret {
          self.secret_vars.insert(name.clone());
        } else if private {
          self.private_inputs.insert(name.clone());
        } else {
          self
            .reporter
            .log("info", format!("{name} = {}", short(&out, 200)));
        }
        self.vars.insert(name, out);
      }
      Action::TotpCode {
        label,
        min_seconds,
        save_as,
      } => {
        let mut code = self
          .totp_now(label.as_deref())
          .ok_or("No 2FA key for this profile")?;
        let min = min_seconds.unwrap_or(0).min(25);
        let now = std::time::SystemTime::now()
          .duration_since(std::time::UNIX_EPOCH)
          .map(|d| d.as_secs())
          .unwrap_or(0);
        if min > 0 && code.valid_until.saturating_sub(now) < min {
          let wait = code.valid_until.saturating_sub(now) * 1000 + 800;
          self
            .reporter
            .log("info", "Waiting for a fresh 2FA code".to_string());
          self.sleep_ms(wait).await?;
          code = self
            .totp_now(label.as_deref())
            .ok_or("No 2FA key for this profile")?;
        }
        let name = save_as.trim().to_string();
        self.secret_vars.insert(name.clone());
        self.vars.insert(name, code.code);
      }
      Action::Script {
        script,
        save_as,
        prefix,
        page_world,
      } => {
        let visible: serde_json::Map<String, Value> = self
          .vars
          .iter()
          .filter(|(name, _)| !self.secret_vars.contains(*name))
          .map(|(name, value)| (name.clone(), Value::String(value.clone())))
          .collect();
        let objects: serde_json::Map<String, Value> = visible
          .iter()
          .filter_map(|(name, value)| {
            let parsed = serde_json::from_str::<Value>(value.as_str()?).ok()?;
            if parsed.is_object() || parsed.is_array() {
              Some((name.clone(), parsed))
            } else {
              None
            }
          })
          .collect();
        let result = self
          .user_script_with_vars(
            script,
            *page_world,
            Value::Object(visible),
            Value::Object(objects),
          )
          .await?;
        let prefix = prefix.as_deref().map(str::trim).unwrap_or("");
        let target = save_as.as_deref().map(str::trim).filter(|n| !n.is_empty());
        // Preserve the historic expansion of object fields, even when save_as
        // is present. Validate everything before updating any variables.
        if let Some(name) = target {
          if !is_variable_name(name) {
            return Err(format!("\"{name}\" is not a valid variable name"));
          }
        }
        if let Value::Object(map) = &result {
          if map.len() > 200 {
            return Err("Script returned more than 200 variables".to_string());
          }
          for key in map.keys() {
            let name = format!("{prefix}{key}");
            if !is_variable_name(&name) {
              return Err(format!("\"{name}\" is not a valid variable name"));
            }
            if target == Some(name.as_str()) {
              return Err(format!(
                "Script result variable \"{name}\" conflicts with an object field"
              ));
            }
          }
          for (key, value) in map {
            let name = format!("{prefix}{key}");
            self.private_inputs.insert(name.clone());
            self.vars.insert(name, value_to_text(value));
          }
        }
        if let Some(name) = target {
          self.private_inputs.insert(name.to_string());
          self.vars.insert(name.to_string(), value_to_text(&result));
        }
        self
          .reporter
          .log("info", "Script finished (result values are private)".into());
      }
      Action::FileRead { path, save_as } => {
        let path = self.t(path);
        let text = read_automation_file(&path).await?;
        self.reporter.log(
          "info",
          format!("Read {} ({} bytes)", path.trim(), text.len()),
        );
        self.vars.insert(save_as.trim().to_string(), text);
      }
      Action::FileWrite {
        path,
        content,
        append,
      } => {
        let path = self.t(path);
        let content = self.t(content);
        write_automation_file(&path, &content, *append).await?;
        self.reporter.log(
          "info",
          format!(
            "{} {} ({} bytes)",
            if *append { "Appended to" } else { "Wrote" },
            path.trim(),
            content.len()
          ),
        );
      }
      Action::FilePopLine { path, save_as } => {
        let path = self.t(path);
        let line = pop_automation_line(&path).await?;
        let name = save_as.trim().to_string();
        // Lines are usually credentials: keep them out of the run log.
        self.secret_vars.insert(name.clone());
        self.vars.insert(name, line);
        self
          .reporter
          .log("info", format!("Took a line from {}", path.trim()));
      }
      Action::RunScenario { scenario_id, set } => {
        if self.scenario_depth >= 5 {
          return Err("Scenarios are nested too deep".to_string());
        }
        let scenario = super::scenario::get_scenario(scenario_id.trim())?;
        for line in set.as_deref().unwrap_or("").lines() {
          if let Some((key, value)) = line.split_once('=') {
            let secret = super::privacy::references_private(value, &self.secret_vars);
            let private = self.references_private(value);
            let value = self.t(value.trim());
            let key = key.trim().to_string();
            if secret {
              self.secret_vars.insert(key.clone());
            } else if private {
              self.private_inputs.insert(key.clone());
            }
            self.vars.insert(key, value);
          }
        }
        for (key, value) in &scenario.variables {
          if !self.vars.contains_key(key) {
            let secret = super::privacy::references_private(value, &self.secret_vars);
            let private = self.references_private(value);
            let value = self.t(value);
            if secret {
              self.secret_vars.insert(key.clone());
            } else if private {
              self.private_inputs.insert(key.clone());
            }
            self.vars.insert(key.clone(), value);
          }
        }
        self
          .reporter
          .log("info", format!("Running scenario \"{}\"", scenario.name));
        self.scenario_depth += 1;
        let flow = self.run_steps(&scenario.steps, depth + 1).await;
        self.scenario_depth -= 1;
        if let stop @ Flow::Stop { .. } = flow? {
          return Ok(stop);
        }
      }
      Action::Stop { message, fail } => {
        return Ok(Flow::Stop {
          fail: *fail,
          message: message.as_deref().map(|m| self.t_public(m)),
        })
      }
      Action::NewTab { url } => {
        let created = self
          .bidi("browsingContext.create", json!({ "type": "tab" }))
          .await?;
        self.context = created
          .get("context")
          .and_then(Value::as_str)
          .ok_or("Could not open a tab")?
          .to_string();
        self.mouse = None;
        if let Some(url) = url.as_deref().filter(|u| !u.trim().is_empty()) {
          let url = self.t(url);
          self.navigate(&url, None).await?;
        }
      }
      Action::SwitchTab { index } => {
        let tabs = self.client.top_level_contexts().await?;
        if tabs.is_empty() {
          return Err("No tabs".to_string());
        }
        let i = if *index < 0 {
          tabs.len() as i64 + *index as i64
        } else {
          *index as i64
        };
        let (id, _) = tabs
          .get(i.max(0) as usize)
          .ok_or_else(|| format!("No tab #{index} (open tabs: {})", tabs.len()))?;
        self.context = id.clone();
        self.mouse = None;
        let _ = self
          .bidi(
            "browsingContext.activate",
            json!({ "context": self.context }),
          )
          .await;
      }
      Action::CloseTab => {
        let tabs = self.client.top_level_contexts().await?;
        if tabs.len() <= 1 {
          // Keep the browser alive: blank the last tab instead.
          self.navigate("about:blank", Some("none")).await?;
        } else {
          self
            .bidi("browsingContext.close", json!({ "context": self.context }))
            .await?;
          let remaining = self.client.top_level_contexts().await?;
          if let Some((id, _)) = remaining.last() {
            self.context = id.clone();
            let _ = self
              .bidi(
                "browsingContext.activate",
                json!({ "context": self.context }),
              )
              .await;
          }
        }
        self.mouse = None;
      }
      Action::GoBack | Action::GoForward => {
        let delta = if matches!(action, Action::GoBack) {
          -1
        } else {
          1
        };
        self
          .bidi(
            "browsingContext.traverseHistory",
            json!({ "context": self.context, "delta": delta }),
          )
          .await?;
        self.sleep_ms(300).await?;
        self.wait_ready(Duration::from_secs(30)).await?;
        self.mouse = None;
      }
      Action::Reload => {
        self
          .bidi_timeout(
            "browsingContext.reload",
            json!({ "context": self.context, "wait": "complete" }),
            NAVIGATION_TIMEOUT,
          )
          .await?;
        self.mouse = None;
      }
      Action::HttpRequest {
        url,
        method,
        headers,
        body,
        save_as,
      } => {
        let url = self.t(url);
        let method = method.as_deref().unwrap_or("GET").to_uppercase();
        let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?;
        let mut request = self.http.request(method, &url);
        if let Some(headers) = headers {
          for (k, v) in headers {
            request = request.header(k.as_str(), self.t(v));
          }
        }
        if let Some(body) = body.as_deref().filter(|b| !b.is_empty()) {
          request = request.body(self.t(body));
        }
        let response = tokio::select! {
          _ = self.cancel.cancelled() => return Err("Cancelled".to_string()),
          r = request.send() => r.map_err(|e| e.to_string())?,
        };
        let status = response.status().as_u16();
        let text = response.text().await.map_err(|e| e.to_string())?;
        self
          .reporter
          .log("info", format!("HTTP {status}: {}", short(&text, 200)));
        if let Some(name) = save_as.as_deref().filter(|n| !n.trim().is_empty()) {
          self
            .vars
            .insert(format!("{}_status", name.trim()), status.to_string());
          self.vars.insert(name.trim().to_string(), text);
        }
      }
      Action::ClearCookies => {
        self.bidi("storage.deleteCookies", json!({})).await?;
      }
      Action::Log { message } => {
        let message = self.t_public(message);
        self.reporter.log("info", message);
      }
      Action::AcceptCookies { timeout_ms } => {
        let found = self.accept_cookies(timeout_ms.unwrap_or(4_000)).await?;
        if !found {
          self
            .reporter
            .log("info", "No cookie banner found".to_string());
        }
      }
      Action::BrowseSite {
        url,
        min_seconds,
        max_seconds,
        clicks,
        accept_cookies,
      } => {
        let url = url.as_deref().map(|u| self.t(u));
        let min = min_seconds.unwrap_or(15);
        let max = max_seconds.unwrap_or(min.max(40));
        self
          .browse_site(url, (min, max), clicks.unwrap_or(2), *accept_cookies)
          .await?;
      }
      Action::SearchWeb {
        engine,
        query,
        open_result,
        result_contains,
        min_seconds,
        max_seconds,
      } => {
        let query = self.t(query);
        let contains = result_contains.as_deref().map(|c| self.t(c));
        let min = min_seconds.unwrap_or(15);
        let max = max_seconds.unwrap_or(min.max(40));
        let engine = engine
          .as_deref()
          .map(|e| self.t(e).trim().to_ascii_lowercase())
          .filter(|e| !e.is_empty())
          .unwrap_or_else(|| "google".to_string());
        let engine = if engine == "random" {
          ["google", "bing", "duckduckgo"][rand::rng().random_range(0..3usize)].to_string()
        } else {
          engine
        };
        self
          .search_web(
            &engine,
            &query,
            *open_result,
            contains.as_deref().filter(|c| !c.trim().is_empty()),
            (min, max),
          )
          .await?;
      }
      Action::CountCookies { domain, save_as } => {
        let domain = domain.as_deref().map(|d| self.t(d));
        let count = self
          .count_cookies(domain.as_deref().filter(|d| !d.trim().is_empty()))
          .await?;
        self.reporter.log("info", format!("Cookies: {count}"));
        let name = save_as.trim();
        if !name.is_empty() {
          self.vars.insert(name.to_string(), count.to_string());
        }
      }
      Action::SetCookies { cookies, site } => {
        let text = self.t(cookies);
        let site = site
          .as_deref()
          .map(|s| self.t(s))
          .filter(|s| !s.trim().is_empty());
        let (set, refused) = self.import_cookies(&text, site.as_deref()).await?;
        if set == 0 && refused > 0 {
          return Err(format!(
            "The browser accepted none of the {refused} cookies"
          ));
        }
        self.reporter.log(
          "info",
          if refused > 0 {
            format!("Cookies set: {set}, not accepted: {refused}")
          } else {
            format!("Cookies set: {set}")
          },
        );
      }
      Action::GetCookies {
        domain,
        name,
        format,
        save_as,
      } => {
        let domain = domain
          .as_deref()
          .map(|d| self.t(d))
          .filter(|d| !d.trim().is_empty());
        let cookie_name = name
          .as_deref()
          .map(|n| self.t(n))
          .filter(|n| !n.trim().is_empty());
        let format = format
          .as_deref()
          .unwrap_or("json")
          .trim()
          .to_ascii_lowercase();
        let (text, count) = self
          .cookies_text(domain.as_deref(), cookie_name.as_deref(), &format)
          .await?;
        self
          .reporter
          .log("info", format!("Cookies read: {count} ({format})"));
        let key = save_as.trim();
        if !key.is_empty() {
          // Cookies are credentials: usable in later steps, never exported.
          self.vars.insert(key.to_string(), text);
          self.private_inputs.insert(key.to_string());
        }
      }
      Action::DeleteCookies { domain, name } => {
        let domain = domain
          .as_deref()
          .map(|d| self.t(d))
          .filter(|d| !d.trim().is_empty());
        let cookie_name = name
          .as_deref()
          .map(|n| self.t(n))
          .filter(|n| !n.trim().is_empty());
        let removed = self
          .delete_cookies(domain.as_deref(), cookie_name.as_deref())
          .await?;
        self
          .reporter
          .log("info", format!("Cookies deleted: {removed}"));
      }
      Action::WaitForResponse {
        url_contains,
        status,
        click_selector,
        selector_type,
        save_body,
        save_as,
        timeout_ms,
      } => {
        let needle = self.t(url_contains);
        let click = click_selector
          .as_deref()
          .map(|s| self.t(s))
          .filter(|s| !s.trim().is_empty());
        let (url, code, body) = self
          .wait_for_response(
            &needle,
            *status,
            click.as_deref().map(|s| (s, *selector_type)),
            timeout_ms.unwrap_or(steps_ext::DEFAULT_NETWORK_TIMEOUT_MS),
            *save_body,
          )
          .await?;
        self
          .reporter
          .log("info", format!("Response {code}: {}", short(&url, 160)));
        if let Some(key) = save_as.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
          self.vars.insert(key.to_string(), body.unwrap_or_default());
          self.vars.insert(format!("{key}_status"), code.to_string());
          self.vars.insert(format!("{key}_url"), url);
        }
      }
      Action::WaitForDownload {
        click_selector,
        selector_type,
        save_as,
        timeout_ms,
      } => {
        let click = click_selector
          .as_deref()
          .map(|s| self.t(s))
          .filter(|s| !s.trim().is_empty());
        let (file, url) = self
          .wait_for_download(
            click.as_deref().map(|s| (s, *selector_type)),
            timeout_ms.unwrap_or(steps_ext::DEFAULT_DOWNLOAD_TIMEOUT_MS),
          )
          .await?;
        self
          .reporter
          .log("info", format!("Downloaded: {}", short(&file, 160)));
        if let Some(key) = save_as.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
          self.vars.insert(key.to_string(), file);
          self.vars.insert(format!("{key}_url"), url);
        }
      }
      Action::DragAndDrop {
        selector,
        selector_type,
        target,
        target_type,
        mode,
        timeout_ms,
      } => {
        let source = self.t(selector);
        let target = self.t(target);
        let mode = mode
          .as_deref()
          .unwrap_or("auto")
          .trim()
          .to_ascii_lowercase();
        self
          .drag_and_drop(
            &source,
            *selector_type,
            &target,
            *target_type,
            *timeout_ms,
            &mode,
          )
          .await?;
        self.human_pause(150, 400).await?;
      }
      Action::ClipboardCopy { text } => {
        let text = text.as_deref().map(|t| self.t(t));
        let copied = self.clipboard_copy(text.as_deref()).await?;
        self.reporter.log(
          "info",
          format!("Copied {} characters", copied.chars().count()),
        );
      }
      Action::ClipboardPaste {
        selector,
        selector_type,
        text,
        keyboard,
      } => {
        let selector = selector
          .as_deref()
          .map(|s| self.t(s))
          .filter(|s| !s.trim().is_empty());
        let text = text.as_deref().map(|t| self.t(t)).filter(|t| !t.is_empty());
        self
          .clipboard_paste(
            selector.as_deref().map(|s| (s, *selector_type)),
            text,
            *keyboard,
          )
          .await?;
        self.human_pause(120, 300).await?;
      }
      Action::RotateIp { wait_ms } => {
        self.rotate_ip(wait_ms.unwrap_or(5_000)).await?;
      }
      Action::TempMail { service } => {
        let service = service.as_deref().map(|v| self.t(v)).unwrap_or_default();
        let (client, proxied) = self.mail_client();
        let hint = self.identity.username.clone();
        let profile_id = self.profile_id.clone();
        let hub = tokio::select! {
          _ = self.cancel.cancelled() => return Err("Cancelled".to_string()),
          r = crate::mail_hub::step_mailbox(&service, &profile_id, &hint) => r?,
        };
        let mailbox = match hub {
          Some((mailbox, _alias)) => mailbox,
          None => {
            let mailbox = tokio::select! {
              _ = self.cancel.cancelled() => return Err("Cancelled".to_string()),
              r = super::temp_mail::create_at(&client, &service, &hint) => r?,
            };
            // Keep the box in the hub (linked to this profile) so its
            // address and password aren't lost with the run.
            crate::mail_hub::remember_temp(&service, &mailbox, &profile_id);
            mailbox
          }
        };
        self.reporter.log(
          "info",
          format!(
            "Mailbox {} ({})",
            mailbox.address,
            if proxied {
              "through the profile's proxy"
            } else {
              "directly: no proxy is running for this profile"
            }
          ),
        );
        self
          .vars
          .insert("mail.address".into(), mailbox.address.clone());
        self
          .vars
          .insert("mail.password".into(), mailbox.password.clone());
        self.secret_vars.insert("mail.password".into());
        self.mailbox = Some(mailbox);
      }
      Action::WaitMail {
        extract,
        from_contains,
        subject_contains,
        link_contains,
        pattern,
        timeout_seconds,
        save_as,
      } => {
        let text = |v: &Option<String>| v.as_deref().map(|s| self.t(s)).unwrap_or_default();
        let want = text(extract).trim().to_ascii_lowercase();
        let want = match want.as_str() {
          "code" | "link" | "text" => want,
          _ => "any".to_string(),
        };
        let (from, subject, link_contains) = (
          text(from_contains),
          text(subject_contains),
          text(link_contains),
        );
        let pattern = pattern.clone().unwrap_or_default();
        let timeout = Duration::from_secs(timeout_seconds.unwrap_or(120).clamp(10, 1800));
        let letter = self
          .wait_mail(&want, (&from, &subject), &link_contains, &pattern, timeout)
          .await?;
        let var = |name: &str| self.vars.get(name).cloned().unwrap_or_default();
        let value = match want.as_str() {
          "code" => var("mail.code"),
          "link" => var("mail.link"),
          "text" => var("mail.text"),
          // A code if the letter has one, else its link.
          _ => Some(var("mail.code"))
            .filter(|c| !c.is_empty())
            .unwrap_or_else(|| var("mail.link")),
        };
        let _ = letter;
        self.reporter.log(
          "info",
          format!("Matching letter received; extracted {want}"),
        );
        if let Some(name) = save_as.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
          self.private_inputs.insert(name.to_string());
          self.vars.insert(name.to_string(), value);
        }
      }
      Action::SaveAccount {
        site,
        login,
        password,
        email,
        email_password,
        phone,
        totp,
        seed,
        notes,
        status,
        tags,
        cookies,
      } => {
        let text = |v: &Option<String>| v.as_deref().map(|s| self.t(s)).unwrap_or_default();
        let mut account = crate::accounts::RunAccount {
          site: text(site),
          login: text(login),
          password: text(password),
          email: text(email),
          email_password: text(email_password),
          phone: text(phone),
          totp: text(totp),
          seed: text(seed),
          notes: text(notes),
          status: text(status),
          tags: text(tags)
            .split(',')
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .collect(),
          cookies: String::new(),
        };
        if account.site.trim().is_empty() {
          account.site = self.current_url().await.unwrap_or_default();
        }
        if cookies.unwrap_or(false) {
          account.cookies = self.cookies_json(&account.site).await?;
        }
        let profile_id = self.profile_id.clone();
        let saved =
          tokio::task::spawn_blocking(move || crate::accounts::save_from_run(&profile_id, account))
            .await
            .map_err(|e| e.to_string())??;
        self.reporter.log(
          "info",
          format!(
            "Account {}: {}",
            if saved.status == "created" {
              "saved"
            } else {
              "updated"
            },
            [saved.site.as_str(), saved.login.as_str()]
              .iter()
              .filter(|s| !s.is_empty())
              .copied()
              .collect::<Vec<_>>()
              .join(" · ")
          ),
        );
        self.vars.insert("saved_account_id".to_string(), saved.id);
      }
      Action::LeakCheck { url, save_as } => {
        let url = url
          .as_deref()
          .map(|u| self.t(u))
          .filter(|u| !u.trim().is_empty())
          .unwrap_or_else(|| "https://example.com/".to_string());
        self.navigate(&url, Some("complete")).await?;
        self.mouse = None;
        let facts = self
          .js(super::leak_check::PAGE_PROBE, json!([]), true)
          .await?;
        let report = self.assess_leaks(&facts).await;
        for line in super::leak_check::summary_lines(&report) {
          let level = if line.starts_with("FAIL") {
            "error"
          } else if line.starts_with("WARN") {
            "warn"
          } else {
            "info"
          };
          self.reporter.log(level, line);
        }
        let name = save_as.as_deref().map(str::trim).unwrap_or("leak_report");
        let name = if name.is_empty() { "leak_report" } else { name };
        self.vars.insert(
          name.to_string(),
          serde_json::to_string(&report).unwrap_or_default(),
        );
        self
          .vars
          .insert(format!("{name}_score"), report.score.to_string());
      }
      Action::AiStep {
        instruction,
        max_actions,
        save_as,
      } => {
        // The model gets placeholders, never the account's real values.
        let instruction = self.t_public(instruction);
        let result = self.ai_step(&instruction, max_actions.unwrap_or(8)).await?;
        if let Some(name) = save_as.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
          self.vars.insert(name.to_string(), result);
        }
      }
    }
    Ok(Flow::Next)
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn automation_paths_stay_inside_the_folder() {
    let base = automation_files_dir();
    assert_eq!(
      resolve_automation_path("accounts/list.txt").unwrap(),
      base.join("accounts").join("list.txt")
    );
    assert_eq!(
      resolve_automation_path("  a\\b.txt ").unwrap(),
      base.join("a").join("b.txt")
    );
    for bad in [
      "",
      "   ",
      "..",
      "../x",
      "a/../../x",
      "/etc/passwd",
      "C:/Windows/x",
      "C:\\x",
      ".hidden",
      "a/.ssh/x",
      "a/b?.txt",
      "a/b|c",
      "nul",
      "a/CON.txt",
      "com1",
      "LPT9.log",
      "a/name.",
      "/",
      "\\x",
      "//server/share/x",
      "\\\\server\\share\\x",
    ] {
      assert!(
        resolve_automation_path(bad).is_err(),
        "{bad:?} must be rejected"
      );
    }
  }

  #[test]
  fn first_line_is_split_off_and_blank_lines_are_skipped() {
    assert_eq!(
      split_first_line("a\nb\nc"),
      Some(("a".to_string(), "b\nc".to_string()))
    );
    assert_eq!(
      split_first_line("\n  \r\nx:y\r\nz\n"),
      Some(("x:y".to_string(), "z\n".to_string()))
    );
    assert_eq!(
      split_first_line("only"),
      Some(("only".to_string(), String::new()))
    );
    assert_eq!(split_first_line("\n \n"), None);
    assert_eq!(split_first_line(""), None);
  }

  #[test]
  fn variable_names_are_restricted() {
    assert!(is_variable_name("order.id-2_x"));
    for bad in ["", "a b", "a{b}", "x/y", &"a".repeat(65)] {
      assert!(!is_variable_name(bad), "{bad:?}");
    }
  }

  #[test]
  fn templates_resolve_variables_and_builtins() {
    let mut vars = HashMap::new();
    vars.insert("email".to_string(), "a@b.c".to_string());
    let mut builtins = HashMap::new();
    builtins.insert("profile.name", "P1".to_string());
    assert_eq!(
      render_template(
        "{{email}} / {{ profile.name }} / {{missing}}!",
        &vars,
        &builtins
      ),
      "a@b.c / P1 / !"
    );
    let n: i64 = render_template("{{random_int:5:7}}", &vars, &builtins)
      .parse()
      .unwrap();
    assert!((5..=7).contains(&n));
    assert_eq!(
      render_template("{{random_string:12}}", &vars, &builtins).len(),
      12
    );
    let item = render_template("{{random_item:x|y}}", &vars, &builtins);
    assert!(item == "x" || item == "y");
    // Fallback chains: the first non-empty alternative.
    assert_eq!(
      render_template("{{account.login|email}}", &vars, &builtins),
      "a@b.c"
    );
    assert_eq!(
      render_template("{{missing|profile.name}}", &vars, &builtins),
      "P1"
    );
    assert_eq!(render_template("{{missing|other}}", &vars, &builtins), "");
    // JS-looking braces stay untouched.
    assert_eq!(
      render_template("if (a) {{ return {x: 1}; }}", &vars, &builtins),
      "if (a) {{ return {x: 1}; }}"
    );
  }

  #[test]
  fn templates_resolve_nested_json_and_exact_name_precedence() {
    let mut vars = HashMap::from([(
      "card".to_string(),
      r#"{"number":"0042","items":[{"name":"first"}]}"#.to_string(),
    )]);
    let builtins = HashMap::new();
    assert_eq!(
      render_template(
        "{{card.number}}/{{card.items[0].name}}/{{card.missing|card.number}}",
        &vars,
        &builtins
      ),
      "0042/first/0042"
    );
    vars.insert("card.number".into(), "explicit".into());
    assert_eq!(
      render_template("{{card.number}}", &vars, &builtins),
      "explicit"
    );
  }

  #[test]
  fn transform_reshapes_text() {
    let t = transform_text;
    assert_eq!(t("trim", "  a ", None, None).unwrap(), "a");
    assert_eq!(
      t("regex_extract", "code: 482913.", Some(r"code: (\d+)"), None).unwrap(),
      "482913"
    );
    assert_eq!(
      t("regex_extract_all", "a1 b22 c3", Some(r"\d+"), None).unwrap(),
      "1\n22\n3"
    );
    assert_eq!(
      t("regex_replace", "a-b-c", Some("-"), Some("+")).unwrap(),
      "a+b+c"
    );
    assert_eq!(t("split", "x, y, z", Some(","), Some("-1")).unwrap(), "z");
    assert_eq!(
      t(
        "json_path",
        r#"{"a":{"b":[1,{"c":"hit"}]}}"#,
        Some("a.b[1].c"),
        None
      )
      .unwrap(),
      "hit"
    );
    assert_eq!(t("base64_decode", "aGk=", None, None).unwrap(), "hi");
    assert!(t("regex_extract", "x", Some("y"), None).is_err());
    assert!(t("nope", "x", None, None).is_err());
  }

  #[test]
  fn frame_transform_maps_rects_to_the_top_viewport() {
    let t = FrameTransform {
      ox: 100.0,
      oy: 50.0,
      sx: 0.5,
      sy: 0.5,
      vw: 1000.0,
      vh: 800.0,
    };
    let mut rect = json!({ "x": 10.0, "y": 20.0, "w": 40.0, "h": 30.0, "vw": 300.0, "vh": 200.0 });
    t.apply(&mut rect);
    assert_eq!(
      rect,
      json!({ "x": 105.0, "y": 60.0, "w": 20.0, "h": 15.0, "vw": 1000.0, "vh": 800.0 })
    );
    let mut other = json!({ "count": 2 });
    t.apply(&mut other);
    assert_eq!(other, json!({ "count": 2 }));
  }

  #[test]
  fn key_combos_parse() {
    assert_eq!(parse_combo("Enter").unwrap(), vec!["\u{E007}"]);
    assert_eq!(parse_combo("Control+a").unwrap(), vec!["\u{E009}", "a"]);
    assert_eq!(
      parse_combo("Shift+Tab").unwrap(),
      vec!["\u{E008}", "\u{E004}"]
    );
    assert_eq!(parse_combo("Control++").unwrap(), vec!["\u{E009}", "+"]);
    assert!(parse_combo("Hyper+x").is_err());
  }

  #[test]
  fn tempo_is_stable_per_profile() {
    let a = profile_tempo("00000000-0000-4000-8000-000000000001");
    assert_eq!(a, profile_tempo("00000000-0000-4000-8000-000000000001"));
    assert!((0.8..=1.3).contains(&a));
    let spread: std::collections::HashSet<u64> = (0..40)
      .map(|i| (profile_tempo(&format!("profile-{i}")) * 100.0) as u64)
      .collect();
    assert!(spread.len() > 10, "{spread:?}");
  }

  #[test]
  fn fitts_time_grows_with_distance_and_smaller_targets() {
    assert!(fitts_ms(800.0, 40.0, 1.0) > fitts_ms(100.0, 40.0, 1.0));
    assert!(fitts_ms(400.0, 10.0, 1.0) > fitts_ms(400.0, 200.0, 1.0));
    assert!(fitts_ms(400.0, 40.0, 1.3) > fitts_ms(400.0, 40.0, 0.8));
  }

  #[test]
  fn mouse_path_stays_in_viewport() {
    for _ in 0..80 {
      let path = mouse_path((5.0, 5.0), (1270.0, 710.0), (1280.0, 720.0), 30.0, 1.0);
      assert!(path.len() >= 8);
      for step in path.iter().filter(|s| s["type"] == "pointerMove") {
        let x = step["x"].as_i64().unwrap();
        let y = step["y"].as_i64().unwrap();
        assert!((0..1280).contains(&x) && (0..720).contains(&y));
      }
      let last = path.last().unwrap();
      assert_eq!(
        (last["x"].as_i64().unwrap(), last["y"].as_i64().unwrap()),
        (1270, 710)
      );
    }
  }
}
