//! "Pick an element": the person points at something in a running Camoufox
//! window and the editor gets a robust selector for it. Uses the same
//! selector rules as the recorder (ids, test attributes, names, labels,
//! short nth-of-type paths).

use super::bidi::{remote_to_json, BidiClient};
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;

const SANDBOX: &str = "freenut-picker";

/// The selector lab (ranked, verified CSS/XPath candidates), shared with the
/// browser extension.
const SELECTORS_JS: &str = include_str!("../accounts_ext/selectors.js");

const PICKER_JS: &str = r##"(banner) => new Promise((resolve) => {
  try { if (window.top !== window) { resolve(null); return; } } catch (e) { resolve(null); return; }
  if (window.__fnPicking) { window.__fnPicking(null); }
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
  const norm = (t) => String(t || "").replace(/\s+/g, " ").trim();
  const textOf = (el) => norm(el.innerText || el.value || el.getAttribute("aria-label") || el.getAttribute("title") || "").slice(0, 80);
  const layer = (css) => { const d = document.createElement("div"); d.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;" + css; return d; };
  const box = layer("border:2px solid #f97316;background:rgba(249,115,22,.14);border-radius:3px;left:0;top:0;width:0;height:0;display:none");
  const tip = layer("background:#111;color:#fff;font:12px/1.5 system-ui,sans-serif;padding:2px 8px;border-radius:4px;max-width:70vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:none");
  const top = layer("top:10px;left:50%;transform:translateX(-50%);background:#f97316;color:#fff;font:600 13px/1.4 system-ui,sans-serif;padding:6px 16px;border-radius:999px;box-shadow:0 2px 10px rgba(0,0,0,.3)");
  top.textContent = banner;
  (document.body || document.documentElement).append(box, tip, top);
  let current = null;
  const show = (el) => {
    const r = el.getBoundingClientRect();
    box.style.display = tip.style.display = "block";
    box.style.left = r.left - 2 + "px"; box.style.top = r.top - 2 + "px";
    box.style.width = r.width + 4 + "px"; box.style.height = r.height + 4 + "px";
    let best = "";
    try { const c = FreenutSelectors.candidates(el, { max: 1 }); best = c.length ? c[0].selector : ""; } catch (err) {}
    tip.textContent = best || selectorFor(el);
    tip.style.left = Math.max(4, Math.min(r.left, innerWidth - 300)) + "px";
    tip.style.top = (r.top > 34 ? r.top - 28 : r.bottom + 6) + "px";
  };
  const swallow = (e) => { if (e.isTrusted) { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); } };
  const move = (e) => { const el = targetOf(e.target); if (el && el !== current && el !== box) { current = el; show(el); } };
  const finish = (value) => {
    window.__fnPicking = null;
    document.removeEventListener("mousemove", move, true);
    document.removeEventListener("click", click, true);
    document.removeEventListener("keydown", key, true);
    for (const t of ["mousedown", "mouseup", "pointerdown", "pointerup", "auxclick", "dblclick"]) document.removeEventListener(t, swallow, true);
    box.remove(); tip.remove(); top.remove();
    resolve(value);
  };
  const click = (e) => {
    if (!e.isTrusted) return;
    swallow(e);
    const el = targetOf(e.target);
    if (!el || el.nodeType !== 1) return;
    const text = textOf(el);
    let textUnique = false;
    if (text.length >= 2 && text.length <= 40) {
      const same = Array.from(document.querySelectorAll(INTERACTIVE)).filter((x) => textOf(x).toLowerCase() === text.toLowerCase());
      textUnique = same.length === 1 && same[0] === el;
    }
    let candidates = [];
    let bundle = null;
    try { candidates = FreenutSelectors.candidates(el, { max: 8 }); bundle = FreenutSelectors.bundle(candidates); } catch (err) {}
    finish({ selector: selectorFor(el), text, text_unique: textUnique, tag: el.tagName.toLowerCase(), field: isField(el), url: location.href, candidates, bundle });
  };
  const key = (e) => { if (e.key === "Escape") { swallow(e); finish(null); } };
  for (const t of ["mousedown", "mouseup", "pointerdown", "pointerup", "auxclick", "dblclick"]) document.addEventListener(t, swallow, true);
  document.addEventListener("mousemove", move, true);
  document.addEventListener("click", click, true);
  document.addEventListener("keydown", key, true);
  window.__fnPicking = finish;
  setTimeout(() => { if (window.__fnPicking === finish) finish(null); }, 170000);
})"##;

/// One verified way to find the picked element.
#[derive(Debug, Clone, Serialize, Default)]
pub struct SelectorCandidate {
  /// "css" or "xpath".
  #[serde(rename = "type")]
  pub kind: String,
  pub selector: String,
  pub score: u32,
  pub note: String,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct SelectorBundle {
  /// The best selector followed by `css=`/`xpath=` fallbacks (` || `).
  pub selector: String,
  #[serde(rename = "type")]
  pub kind: String,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct PickedElement {
  pub selector: String,
  pub text: String,
  /// The visible text alone identifies the element (a "text" selector).
  pub text_unique: bool,
  pub tag: String,
  pub field: bool,
  pub url: String,
  /// Ranked, page-verified selectors (best first).
  pub candidates: Vec<SelectorCandidate>,
  /// The best selector with its fallbacks in one string.
  pub bundle: Option<SelectorBundle>,
}

/// The tab the person is looking at (falls back to the first one).
async fn visible_tab(client: &BidiClient) -> Result<String, String> {
  let tabs = client.top_level_contexts().await?;
  for (context, _) in &tabs {
    let result = client
      .send(
        "script.evaluate",
        json!({
          "expression": "document.visibilityState === 'visible' && document.hasFocus()",
          "target": { "context": context, "sandbox": SANDBOX },
          "awaitPromise": false,
        }),
      )
      .await;
    if let Ok(result) = result {
      if result.pointer("/result/value") == Some(&Value::Bool(true)) {
        return Ok(context.clone());
      }
    }
  }
  for (context, _) in &tabs {
    let result = client
      .send(
        "script.evaluate",
        json!({
          "expression": "document.visibilityState === 'visible'",
          "target": { "context": context, "sandbox": SANDBOX },
          "awaitPromise": false,
        }),
      )
      .await;
    if let Ok(result) = result {
      if result.pointer("/result/value") == Some(&Value::Bool(true)) {
        return Ok(context.clone());
      }
    }
  }
  tabs
    .first()
    .map(|(c, _)| c.clone())
    .ok_or_else(|| "The browser has no open tab".to_string())
}

pub async fn pick(
  app: tauri::AppHandle,
  profile_id: String,
  banner: String,
) -> Result<Option<PickedElement>, String> {
  let profile = crate::profile::manager::ProfileManager::instance()
    .list_profiles()
    .map_err(|e| format!("Failed to list profiles: {e}"))?
    .into_iter()
    .find(|p| p.id.to_string() == profile_id)
    .ok_or("Profile not found")?;
  if !super::supports_scenarios(&profile.browser) {
    return Err("Picking elements works with Camoufox and Walnut profiles".to_string());
  }
  if super::mirror::busy_profiles().contains(&profile_id) {
    return Err("This profile is part of a sync session".to_string());
  }
  let port = match crate::browser_tabs::local_port(&profile).await {
    Some(port) => port,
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
      port
    }
  };
  let client = BidiClient::connect(port, Duration::from_secs(45))
    .await
    .map_err(|e| {
      format!(
        "{e}. If a scenario, the recorder or a script is controlling this browser, stop it first."
      )
    })?;
  let outcome = async {
    let context = visible_tab(&client).await?;
    let _ = client
      .send("browsingContext.activate", json!({ "context": context }))
      .await;
    let banner = if banner.trim().is_empty() {
      "Click an element to pick it. Esc cancels.".to_string()
    } else {
      banner
    };
    let result = client
      .send_timeout(
        "script.callFunction",
        json!({
          "functionDeclaration": format!("(banner) => {{\n{SELECTORS_JS}\nreturn ({PICKER_JS})(banner);\n}}"),
          "target": { "context": context, "sandbox": SANDBOX },
          "arguments": [{ "type": "string", "value": banner }],
          "awaitPromise": true,
          "resultOwnership": "none",
        }),
        Duration::from_secs(180),
      )
      .await?;
    if result.get("type").and_then(Value::as_str) == Some("exception") {
      let text = result
        .pointer("/exceptionDetails/text")
        .and_then(Value::as_str)
        .unwrap_or("Script error");
      return Err(text.to_string());
    }
    let value = remote_to_json(result.get("result").unwrap_or(&Value::Null));
    if value.is_null() {
      return Ok(None);
    }
    let text = |k: &str| {
      value
        .get(k)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
    };
    let flag = |k: &str| value.get(k).and_then(Value::as_bool).unwrap_or(false);
    Ok(Some(PickedElement {
      selector: text("selector"),
      text: text("text"),
      text_unique: flag("text_unique"),
      tag: text("tag"),
      field: flag("field"),
      url: text("url"),
      candidates: value
        .get("candidates")
        .and_then(Value::as_array)
        .map(|list| {
          list
            .iter()
            .filter_map(|c| {
              Some(SelectorCandidate {
                kind: c.get("type")?.as_str()?.to_string(),
                selector: c.get("selector")?.as_str()?.to_string(),
                score: c.get("score").and_then(Value::as_u64).unwrap_or(0) as u32,
                note: c.get("note").and_then(Value::as_str).unwrap_or("").to_string(),
              })
            })
            .collect()
        })
        .unwrap_or_default(),
      bundle: value.get("bundle").and_then(|b| {
        Some(SelectorBundle {
          selector: b.get("selector")?.as_str()?.to_string(),
          kind: b.get("type")?.as_str()?.to_string(),
        })
      }),
    }))
  }
  .await;
  client.end().await;
  outcome
}

#[cfg(test)]
mod tests {
  #[test]
  fn picker_script_has_its_helpers() {
    assert!(super::PICKER_JS.contains("const selectorFor"));
    assert!(super::PICKER_JS.contains("const INTERACTIVE"));
    assert!(!super::PICKER_JS.contains("__HELPERS__"));
    assert!(super::SELECTORS_JS.contains("const FreenutSelectors"));
  }
}
