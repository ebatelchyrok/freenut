//! Human-like behaviour on real sites for scenarios: cookie banners,
//! reading a site, web search, counting cookies and the AI step. Every
//! interaction goes through the same curved mouse paths, wheel ticks and
//! typing rhythm as the basic blocks.

use super::{parse_combo, short, truthy, value_to_text, Executor, Rect, POLL_INTERVAL_MS};
use crate::freenut_automation::scenario::SelectorType;
use rand::RngExt;
use serde_json::{json, Value};
use std::time::Duration;

/// Finds (and with "click" clicks) the accept button of a consent banner.
/// Modes: "find", "click", "still" (is the found button still shown?),
/// "again" (programmatic click on the found button).
const CONSENT_JS: &str = r##"(mode) => {
  const SELECTORS = [
    '#onetrust-accept-btn-handler', '#accept-recommended-btn-handler',
    '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll', '#CybotCookiebotDialogBodyButtonAccept',
    '#CybotCookiebotDialogBodyLevelButtonAccept', '#didomi-notice-agree-button',
    '.qc-cmp2-summary-buttons button[mode="primary"]', '#truste-consent-button',
    'button.fc-cta-consent', '.fc-button.fc-cta-consent', '[data-testid="uc-accept-all-button"]',
    '#uc-btn-accept-banner', '.cky-btn-accept', '#wt-cli-accept-all-btn', '#cookie_action_close_header',
    '.cmplz-btn.cmplz-accept', '#cookiescript_accept', '.osano-cm-accept-all', '#hs-eu-confirmation-button',
    '.iubenda-cs-accept-btn', '#axeptio_btn_acceptAll', '.cm-btn-accept-all', '.cmpboxbtnyes',
    '#BorlabsCookieBox a._brlbs-btn-accept-all', '.moove-gdpr-infobar-allow-all', '#cn-accept-cookie',
    '#ccc-notify-accept', '.sp_choice_type_11', 'button#L2AGLb', '[data-cookiebanner="accept_button"]',
    '[data-testid="cookie-policy-manage-dialog-accept-button"]', '#gdpr-cookie-accept', '.js-accept-cookies',
    '.cc-btn.cc-allow', '.cc-allow', '.cc-accept-all', '#tarteaucitronPersonalize2', '.termly-styles-root button[data-tid="banner-accept"]',
    '.gdpr-agree', '.t-acceptAllButton', '#acceptAllCookies', '#accept-all-cookies', '#cookie-accept', '#cookies-accept'
  ];
  const STRONG = [
    'accept all', 'accept all cookies', 'allow all', 'allow all cookies', 'accept cookies', 'accept and continue',
    'accept & continue', 'agree and continue', 'agree & continue', 'agree and close', 'accept and close', 'i accept',
    'i agree', 'yes, i agree', 'yes i agree', 'allow cookies', 'accept all and continue', 'ok, i agree', 'i accept all cookies',
    'принять все', 'принять всё', 'принять все cookie', 'принять cookie', 'принять файлы cookie', 'разрешить все',
    'я согласен', 'я согласна', 'согласен', 'принимаю', 'согласиться', 'принять и закрыть', 'разрешить все cookie',
    'alle akzeptieren', 'alle cookies akzeptieren', 'alle zulassen', 'akzeptieren und schließen', 'zustimmen',
    'einverstanden', 'ich stimme zu', 'alles akzeptieren', 'akzeptieren', 'alle annehmen', 'annehmen',
    'tout accepter', 'accepter tout', 'accepter et fermer', "j'accepte", 'j’accepte', 'accepter les cookies',
    'accepter et continuer', 'autoriser tous les cookies', 'tout autoriser', 'accepter',
    'aceptar todo', 'aceptar todas', 'aceptar cookies', 'aceptar y cerrar', 'acepto', 'aceptar', 'aceptar todas las cookies',
    'aceitar todos', 'aceitar tudo', 'aceitar cookies', 'aceito', 'aceitar', 'aceitar e fechar',
    'accetta tutto', 'accetta tutti', 'accetta i cookie', 'accetto', 'accetta', 'accetta e chiudi',
    'alles accepteren', 'alle cookies accepteren', 'akkoord', 'accepteren', 'alles toestaan',
    'zaakceptuj wszystkie', 'akceptuję', 'akceptuj wszystkie', 'zgadzam się', 'zaakceptuj', 'akceptuj',
    'tümünü kabul et', 'kabul et', 'kabul ediyorum', 'tümüne izin ver', 'çerezleri kabul et',
    'přijmout vše', 'souhlasím', 'prijať všetko', 'acceptă tot', 'accept toate', 'összes elfogadása', 'elfogadom',
    'hyväksy kaikki', 'godkänn alla', 'acceptera alla', 'accepter alle', 'godta alle', 'aksepter alle', 'tillad alle',
    'прийняти все', 'прийняти всі', 'прийняти', 'погоджуюсь', 'приемам', 'приеми всички', 'прихвати све',
    'αποδοχή όλων', 'αποδέχομαι', 'קבל הכל', 'אני מסכים', 'قبول الكل', 'قبول', 'موافق', 'स्वीकार करें',
    'すべて同意', 'すべて受け入れる', '同意する', '同意して閉じる', 'すべての cookie を受け入れる', '모두 동의', '모두 허용', '동의', '동의합니다',
    '全部接受', '接受全部', '接受所有', '同意并继续', '接受', '同意', '全部同意', '接受所有 cookie', '我同意',
    'chấp nhận tất cả', 'đồng ý', 'chấp nhận', 'terima semua', 'setuju', 'ยอมรับทั้งหมด', 'ยอมรับ'
  ];
  const WEAK = [
    'ok', 'okay', 'got it', 'accept', 'agree', 'allow', 'continue', 'understood', 'i understand', 'close', 'dismiss',
    'ок', 'хорошо', 'понятно', 'принять', 'продолжить', 'ясно', 'закрыть', 'verstanden', 'ok, verstanden',
    "d'accord", 'compris', 'entendido', 'capito', 'tamam', 'anladım', 'rozumiem', 'oké', 'oк', 'okey'
  ];
  const NEG = /reject|decline|deny|refuse|necessary only|only necessary|essential only|strictly necessary|settings|preferences|customi[sz]e|manage|more options|options|learn more|details|policy|отклон|отказ|только необходим|настро|подробн|управл|параметр|ablehnen|einstellungen|nur notwendige|nur essenzielle|refuser|paramètr|personnaliser|rechazar|configurar|rifiut|impostazioni|weiger|odrzuć|ustawienia|reddet|ayarlar|не принимать|не согласен/i;
  const CONTAINER = /cookie|consent|gdpr|privacy|cmp|onetrust|didomi|usercentrics|cookiebot|truste|qc-cmp|sp_message|fc-consent|cc-window|cc-banner|cookielaw|evidon|osano|iubenda|klaro|tarteaucitron|complianz|cmplz|borlabs|cky-|moove|axeptio|termly|quantcast|куки|notice-banner|banner-cookie/i;
  const COOKIE_TEXT = /cookie|consent|gdpr|куки|файл[а-я]* cookie|datenschutz|privacy|privacidad|confidentialit|personal data|персональн|çerez|ciasteczk|evästee|kakor|informativa|インフォメーション|クッキー|쿠키|隐私/i;
  const clean = (s) => String(s || '').replace(/[\s\u00a0]+/g, ' ').replace(/^[\s"'«»„“”.,:;!?✓✔×→\-–—]+|[\s"'«»„“”.,:;!?✓✔×→\-–—]+$/g, '').trim().toLowerCase();
  const vis = (el) => {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    if (r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && parseFloat(s.opacity || '1') > 0.05 && s.pointerEvents !== 'none';
  };
  const parentOf = (el) => el.parentElement || (el.getRootNode && el.getRootNode().host) || null;
  const inBanner = (el) => {
    let node = parentOf(el);
    for (let depth = 0; node && depth < 14; depth++, node = parentOf(node)) {
      if (node === document.body || node === document.documentElement) break;
      const tag = [node.id, typeof node.className === 'string' ? node.className : '', node.getAttribute && node.getAttribute('aria-label'), node.getAttribute && node.getAttribute('data-nosnippet') !== null ? 'nosnippet' : '', node.tagName].join(' ');
      if (CONTAINER.test(tag)) return true;
      const role = node.getAttribute && node.getAttribute('role');
      const s = getComputedStyle(node);
      if (role === 'dialog' || role === 'alertdialog' || s.position === 'fixed' || s.position === 'sticky' || node.tagName === 'DIALOG') {
        if (COOKIE_TEXT.test(String(node.innerText || node.textContent || '').slice(0, 3000))) return true;
      }
    }
    return false;
  };
  const report = (el, text, how) => {
    window.__fnConsent = el;
    const r = el.getBoundingClientRect();
    if (mode === 'click') { try { el.click(); } catch (e) {} }
    return { x: r.left, y: r.top, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight, text: String(text).slice(0, 60), how };
  };
  if (mode === 'still') {
    const el = window.__fnConsent;
    return !!(el && el.isConnected && vis(el));
  }
  if (mode === 'again') {
    const el = window.__fnConsent;
    if (el && el.isConnected && vis(el)) { try { el.click(); } catch (e) {} return true; }
    return false;
  }
  const roots = [document];
  try {
    for (let i = 0; i < roots.length && roots.length < 60; i++) {
      for (const el of roots[i].querySelectorAll('*')) {
        if (el.shadowRoot) roots.push(el.shadowRoot);
      }
    }
  } catch (e) {}
  for (const root of roots) {
    for (const sel of SELECTORS) {
      let el = null;
      try { el = root.querySelector(sel); } catch (e) { continue; }
      if (el && vis(el)) {
        const label = clean(el.innerText || el.value || el.getAttribute('aria-label') || sel);
        if (!NEG.test(label) || label === clean(sel)) return report(el, label, 'known');
      }
    }
  }
  let best = null;
  let pageMentionsCookies = null;
  const CANDS = 'button, a, [role="button"], input[type="button"], input[type="submit"], [tabindex]:not([tabindex="-1"])';
  for (const root of roots) {
    for (const el of root.querySelectorAll(CANDS)) {
      const raw = el.tagName === 'INPUT' ? el.value : (el.innerText || el.textContent || el.getAttribute('aria-label') || '');
      const label = clean(raw);
      if (!label || label.length > 60 || NEG.test(label)) continue;
      let score = 0;
      if (STRONG.includes(label)) score = 80;
      else if (STRONG.some((p) => p.length > 5 && (label.startsWith(p + ' ') || label.endsWith(' ' + p)))) score = 60;
      else if (WEAK.includes(label)) score = 40;
      else continue;
      if (!vis(el)) continue;
      if (inBanner(el)) score += 15;
      else if (score < 80) continue;
      else {
        if (pageMentionsCookies === null) pageMentionsCookies = COOKIE_TEXT.test(String(document.body ? document.body.innerText : '').slice(0, 50000));
        if (!pageMentionsCookies) continue;
      }
      if (!best || score > best.score) best = { el, label, score };
    }
  }
  return best ? report(best.el, best.label, 'text') : null;
}"##;

/// Internal links worth following, with weights (content > navigation).
const LINKS_JS: &str = r##"(visited) => {
  const here = location.hostname.replace(/^www\./, '');
  const parts = here.split('.');
  const base = parts.length > 2 && parts[parts.length - 2].length <= 3 ? parts.slice(-3).join('.') : parts.slice(-2).join('.');
  const BAD = /logout|log-out|signout|sign-out|log_out|exit|login|log-in|signin|sign-in|sign_in|auth|register|signup|sign-up|join|cart|basket|checkout|order|account|profile|password|unsubscribe|delete|remove|download|print|share|subscribe|feed|rss|\.(pdf|zip|rar|7z|gz|exe|dmg|apk|msi|iso|mp4|mp3|avi|mov|jpg|jpeg|png|gif|webp|svg|doc|docx|xls|xlsx|ppt|pptx|csv|xml|json)(\?|#|$)/i;
  const seen = new Set(visited || []);
  const out = [];
  const all = document.querySelectorAll('a[href]');
  for (let i = 0; i < all.length && out.length < 400; i++) {
    const a = all[i];
    let url;
    try { url = new URL(a.href, location.href); } catch (e) { continue; }
    if (!/^https?:$/.test(url.protocol)) continue;
    const host = url.hostname.replace(/^www\./, '');
    if (host !== here && host !== base && !host.endsWith('.' + base)) continue;
    const clean = url.origin + url.pathname + url.search;
    if (url.pathname === location.pathname && url.search === location.search) continue;
    if (seen.has(clean) || BAD.test(url.pathname + url.search)) continue;
    if (a.hasAttribute('download')) continue;
    const target = (a.getAttribute('target') || '').toLowerCase();
    if (target && target !== '_self' && target !== '_top' && target !== '_parent') continue;
    const r = a.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) continue;
    const s = getComputedStyle(a);
    if (s.visibility === 'hidden' || s.display === 'none' || parseFloat(s.opacity || '1') < 0.1) continue;
    const text = String(a.innerText || a.getAttribute('aria-label') || a.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
    if (text.length < 2 && !a.querySelector('img,picture,svg')) continue;
    if (/^(log ?in|sign ?in|войти|вход|регистрац|выйти|sign ?up|log ?out)$/i.test(text)) continue;
    const nav = !!a.closest('nav, header, footer, [role="navigation"], [role="banner"], [role="contentinfo"], aside');
    const words = text.split(' ').length;
    const weight = (nav ? 1 : 4) + (words >= 3 ? 3 : 0) + (r.top > 0 && r.top < innerHeight * 3 ? 1 : 0);
    out.push({ i, w: weight, url: clean });
  }
  return out;
}"##;

/// Organic results of a search engine page.
const RESULTS_JS: &str = r##"(sel, contains, engine) => {
  const ADS = /(^|\n)\s*(реклама|ad|ads|sponsored|спонсор|anzeige|annonce|anuncio|patrocinado|gesponsert|sponsorisé|sponsorizzato)\s*(\n|·|$)/i;
  const out = [];
  document.querySelectorAll(sel).forEach((a, i) => {
    const href = a.href || '';
    if (!/^https?:/i.test(href)) return;
    let host = '';
    try { host = new URL(href).hostname; } catch (e) { return; }
    if (engine === 'google' && /(^|\.)google\.[a-z.]+$/.test(host)) return;
    if (engine === 'duckduckgo' && /(^|\.)duckduckgo\.com$/.test(host)) return;
    const r = a.getBoundingClientRect();
    if (r.width < 5 || r.height < 5) return;
    if (a.closest('#tads, #bottomads, .b_ad, [data-text-ad], .commercial-unit-desktop-top, [data-testid="ad"]')) return;
    const item = a.closest('li, [data-hveid], .g, article, .serp-item') || a.parentElement;
    if (item && ADS.test(String(item.innerText || '').slice(0, 400))) return;
    const title = String(a.innerText || '').replace(/\s+/g, ' ').trim();
    const cite = item && item.querySelector('cite') ? String(item.querySelector('cite').innerText || '') : '';
    if (contains && !(href + ' ' + title + ' ' + cite).toLowerCase().includes(contains)) return;
    out.push({ i, href, title: title.slice(0, 100) });
  });
  return out;
}"##;

/// Numbered interactive elements and a text excerpt for the AI step.
const SNAPSHOT_JS: &str = r##"() => {
  const SEL = 'a[href], button, input:not([type="hidden"]), textarea, select, summary, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="tab"], [role="menuitem"], [role="option"], [role="switch"], [role="combobox"], [role="textbox"], [contenteditable=""], [contenteditable="true"], [onclick]';
  const clean = (t, n) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const box = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    const s = getComputedStyle(el);
    if (s.visibility === 'hidden' || s.display === 'none' || parseFloat(s.opacity || '1') < 0.05) return null;
    return r;
  };
  const found = [];
  for (const el of document.querySelectorAll(SEL)) {
    const r = box(el);
    if (!r) continue;
    const prev = found.length ? found[found.length - 1].el : null;
    if (prev && prev.contains(el) && !/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) continue;
    const where = r.bottom < 0 ? 'above' : r.top > innerHeight ? 'below' : '';
    found.push({ el, r, where });
  }
  const inView = found.filter((x) => !x.where);
  const below = found.filter((x) => x.where === 'below').slice(0, 60);
  const above = found.filter((x) => x.where === 'above').slice(-20);
  const list = inView.slice(0, 180).concat(below, above);
  window.__fnAi = list.map((x) => x.el);
  const lines = list.map((x, i) => {
    const el = x.el;
    const tag = el.tagName.toLowerCase();
    const parts = ['[' + i + ']', tag];
    const role = el.getAttribute('role');
    if (role) parts.push('role=' + role);
    if (tag === 'input') parts.push('type=' + (el.getAttribute('type') || 'text'));
    const field = tag === 'input' || tag === 'select' || tag === 'textarea';
    const text = field ? '' : clean(el.innerText || el.textContent, 80);
    if (text) parts.push('"' + text + '"');
    for (const a of ['name', 'placeholder', 'aria-label', 'title', 'alt']) {
      const v = el.getAttribute(a);
      if (v && clean(v, 50) !== text) parts.push(a + '="' + clean(v, 50) + '"');
    }
    if (tag === 'a') parts.push('href=' + clean(el.getAttribute('href'), 70));
    if (field && el.type !== 'password' && el.value) parts.push('value="' + clean(el.value, 40) + '"');
    if (el.type === 'password' && el.value) parts.push('value=<filled>');
    if (el.checked) parts.push('checked');
    if (el.disabled) parts.push('disabled');
    if (tag === 'select') parts.push('options=' + Array.from(el.options).slice(0, 20).map((o) => clean(o.text, 25)).join('|'));
    if (x.where) parts.push('(' + x.where + ')');
    return parts.join(' ');
  });
  const max = Math.max(0, document.documentElement.scrollHeight - innerHeight);
  return {
    url: location.href,
    title: document.title,
    scroll: Math.round(scrollY) + ' of ' + Math.round(max),
    elements: lines.join('\n'),
    text: clean(document.body ? document.body.innerText : '', 2500),
  };
}"##;

const AI_ELEMENT: &str = "(i) => (window.__fnAi || [])[i]";

const AI_STEP_SYSTEM: &str = r#"You operate a web browser to complete the user's task on the current website. Every turn you get the page address, title, scroll position, the numbered interactive elements and the beginning of the page text. Answer with ONE JSON object for the next action:
{"thought": "...", "action": "click", "index": 5}
{"thought": "...", "action": "type", "index": 3, "text": "hello", "enter": false}
{"thought": "...", "action": "select", "index": 7, "value": "Germany"}
{"thought": "...", "action": "scroll", "direction": "down"}
{"thought": "...", "action": "press", "key": "Enter"}
{"thought": "...", "action": "navigate", "url": "https://example.com"}
{"thought": "...", "action": "back"}
{"thought": "...", "action": "wait", "seconds": 2}
{"thought": "...", "action": "done", "result": "what was achieved, or the answer the task asks for"}
{"thought": "...", "action": "fail", "reason": "why the task can't be done"}
Rules: one action per answer; only use indexes from the current list; elements marked (below) or (above) are off screen but can still be used; answer "done" as soon as the task is complete; never enter personal data the task didn't give you; if a CAPTCHA blocks the page, answer "fail"."#;

/// A random point in the inner part of a box, biased to the centre.
fn random_point(rect: &Rect) -> (f64, f64) {
  let mut rng = rand::rng();
  let fx = 0.5 + (rng.random_range(-0.3..0.3) + rng.random_range(-0.3..0.3)) / 2.0;
  let fy = 0.5 + (rng.random_range(-0.3..0.3) + rng.random_range(-0.3..0.3)) / 2.0;
  (rect.x + rect.w * fx, rect.y + rect.h * fy)
}

fn random_between(lo: u64, hi: u64) -> u64 {
  let (lo, hi) = (lo.min(hi), lo.max(hi));
  rand::rng().random_range(lo..=hi)
}

/// Index into `weights`, chosen proportionally.
fn weighted_pick(weights: &[f64]) -> usize {
  let total: f64 = weights.iter().map(|w| w.max(0.0)).sum();
  if total <= 0.0 {
    return 0;
  }
  let mut pick = rand::rng().random_range(0.0..total);
  for (i, w) in weights.iter().enumerate() {
    let w = w.max(0.0);
    if pick < w {
      return i;
    }
    pick -= w;
  }
  weights.len().saturating_sub(1)
}

/// A random non-empty line of `text`.
pub(super) fn random_line(text: &str) -> String {
  let lines: Vec<&str> = text
    .lines()
    .map(str::trim)
    .filter(|l| !l.is_empty())
    .collect();
  if lines.is_empty() {
    return String::new();
  }
  lines[rand::rng().random_range(0..lines.len())].to_string()
}

/// "https://www.Example.com/x" -> "www.example.com".
pub(super) fn domain_of(input: &str) -> String {
  let trimmed = input.trim();
  let without_scheme = trimmed.split_once("://").map(|(_, r)| r).unwrap_or(trimmed);
  without_scheme
    .split(['/', '?', '#'])
    .next()
    .unwrap_or("")
    .split('@')
    .next_back()
    .unwrap_or("")
    .split(':')
    .next()
    .unwrap_or("")
    .trim_start_matches('.')
    .to_ascii_lowercase()
}

pub(super) fn cookie_matches(cookie_domain: &str, wanted: &str) -> bool {
  let cookie = cookie_domain.trim_start_matches('.').to_ascii_lowercase();
  let wanted = wanted.trim_start_matches("www.");
  cookie == wanted
    || cookie.ends_with(&format!(".{wanted}"))
    || cookie.trim_start_matches("www.") == wanted
}

struct Engine {
  home: &'static str,
  inputs: &'static [&'static str],
  results: &'static str,
}

fn engine(name: &str) -> Engine {
  match name {
    "bing" => Engine {
      home: "https://www.bing.com/",
      inputs: &["#sb_form_q", "textarea[name=q]", "input[name=q]"],
      results: "#b_results > li.b_algo h2 a",
    },
    "yandex" => Engine {
      home: "https://ya.ru/",
      inputs: &["input[name=text]", "textarea[name=text]", "#text"],
      results: "#search-result li.serp-item a.OrganicTitle-Link, #search-result li.serp-item a[href]:has(h2)",
    },
    "duckduckgo" => Engine {
      home: "https://duckduckgo.com/",
      inputs: &["input[name=q]", "#searchbox_input", "#search_form_input_homepage"],
      results: "a[data-testid=result-title-a], a.result__a",
    },
    _ => Engine {
      home: "https://www.google.com/",
      inputs: &["textarea[name=q]", "input[name=q]"],
      results: "#search a:has(h3)",
    },
  }
}

fn looks_like_captcha(url: &str) -> bool {
  let lower = url.to_ascii_lowercase();
  lower.contains("/sorry/") || lower.contains("showcaptcha") || lower.contains("/captcha")
}

impl Executor {
  /// Web frames of the current tab, up to two levels deep.
  async fn frames(&self) -> Vec<String> {
    fn walk(node: &Value, out: &mut Vec<String>) {
      for child in node
        .get("children")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
      {
        let url = child.get("url").and_then(Value::as_str).unwrap_or("");
        if let Some(id) = child.get("context").and_then(Value::as_str) {
          if url.starts_with("http") {
            out.push(id.to_string());
          }
        }
        walk(child, out);
      }
    }
    let Ok(tree) = self
      .bidi(
        "browsingContext.getTree",
        json!({ "root": self.context, "maxDepth": 2 }),
      )
      .await
    else {
      return Vec::new();
    };
    let mut out = Vec::new();
    if let Some(root) = tree
      .get("contexts")
      .and_then(Value::as_array)
      .and_then(|c| c.first())
    {
      walk(root, &mut out);
    }
    out
  }

  /// Click "accept" on a cookie banner if one appears within `timeout_ms`.
  pub(super) async fn accept_cookies(&mut self, timeout_ms: u64) -> Result<bool, String> {
    let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
    loop {
      match self.js(CONSENT_JS, json!(["find"]), false).await {
        Ok(found) if found.is_object() => {
          let label = found
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
          if let Some(rect) = Rect::from_json(&found) {
            self.viewport = (rect.vw, rect.vh);
            self.human_pause(400, 1200).await?;
            self.move_mouse_to(random_point(&rect)).await?;
            self.click_here(0, false).await?;
            self.sleep_ms(1000).await?;
            let still = self
              .js(CONSENT_JS, json!(["still"]), false)
              .await
              .map(|v| truthy(&v))
              .unwrap_or(false);
            if still {
              let _ = self.js(CONSENT_JS, json!(["again"]), false).await;
              self.sleep_ms(500).await?;
            }
          }
          self
            .reporter
            .log("info", format!("Cookie banner accepted (\"{label}\")"));
          return Ok(true);
        }
        Err(e) if e == "Cancelled" => return Err(e),
        _ => {}
      }
      for frame in self.frames().await {
        if let Ok(found) = self
          .js_in(&frame, CONSENT_JS, json!(["click"]), false)
          .await
        {
          if found.is_object() {
            let label = found.get("text").and_then(Value::as_str).unwrap_or("");
            self.reporter.log(
              "info",
              format!("Cookie banner accepted in a frame (\"{label}\")"),
            );
            self.sleep_ms(800).await?;
            return Ok(true);
          }
        }
      }
      if tokio::time::Instant::now() >= deadline {
        return Ok(false);
      }
      self.sleep_ms(500).await?;
    }
  }

  async fn rect_js(&mut self, getter: &str, args: &Value) -> Result<Option<Rect>, String> {
    let func = format!(
      "(...a) => {{ const el = ({getter})(...a); if (!el || !el.getBoundingClientRect) return null; const r = el.getBoundingClientRect(); return {{ x: r.left, y: r.top, w: r.width, h: r.height, vw: window.innerWidth, vh: window.innerHeight }}; }}"
    );
    let value = self.js(&func, args.clone(), false).await?;
    let rect = Rect::from_json(&value);
    if let Some(r) = rect {
      self.viewport = (r.vw, r.vh);
    }
    Ok(rect)
  }

  /// Scroll to and move the mouse onto the element `getter` returns.
  async fn approach_js(&mut self, getter: &str, args: Value) -> Result<(f64, f64), String> {
    let mut previous: Option<Rect> = None;
    let mut ready = None;
    for attempt in 0..6 {
      let current = self
        .rect_js(getter, &args)
        .await?
        .ok_or("The element is gone")?;
      if current.in_view() {
        ready = Some(current);
        break;
      }
      let stuck = previous
        .map(|p| (p.y - current.y).abs() < 1.0 && (p.x - current.x).abs() < 1.0)
        .unwrap_or(false);
      if stuck || attempt >= 3 {
        let func = format!(
          "(...a) => {{ const el = ({getter})(...a); if (el) el.scrollIntoView({{ block: 'center', inline: 'nearest' }}); return true; }}"
        );
        self.js(&func, args.clone(), false).await?;
        self.sleep_ms(150).await?;
      } else {
        let (_, cy) = current.center();
        let jitter = rand::rng().random_range(-40.0..40.0);
        self.wheel(0.0, cy - current.vh / 2.0 + jitter).await?;
        self.human_pause(150, 350).await?;
      }
      previous = Some(current);
    }
    let rect = match ready {
      Some(rect) => rect,
      None => self
        .rect_js(getter, &args)
        .await?
        .ok_or("The element is gone")?,
    };
    let point = random_point(&rect);
    self.move_mouse_to(point).await?;
    Ok(point)
  }

  /// (scrollY, max scrollY), refreshing the viewport size.
  async fn scroll_state(&mut self) -> Result<(f64, f64), String> {
    let m = self
      .js(
        "() => ({ y: window.scrollY, max: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0) - window.innerHeight, vw: window.innerWidth, vh: window.innerHeight })",
        json!([]),
        false,
      )
      .await?;
    let n = |k: &str| m.get(k).and_then(Value::as_f64);
    if let (Some(vw), Some(vh)) = (n("vw"), n("vh")) {
      self.viewport = (vw.max(1.0), vh.max(1.0));
    }
    Ok((n("y").unwrap_or(0.0), n("max").unwrap_or(0.0).max(0.0)))
  }

  /// Spend `seconds` on the page like a reader: scroll down in uneven
  /// steps, sometimes back up, move the mouse around, pause to "read".
  pub(super) async fn read_page(&mut self, seconds: f64) -> Result<(), String> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs_f64(seconds.max(1.0));
    while tokio::time::Instant::now() < deadline {
      self.check_cancel()?;
      let (y, max) = match self.scroll_state().await {
        Ok(state) => state,
        Err(e) if e == "Cancelled" => return Err(e),
        // The page is navigating; give it a moment.
        Err(_) => (0.0, 0.0),
      };
      let (roll, amount, pause, fx, fy) = {
        let mut rng = rand::rng();
        (
          rng.random_range(0..100u32),
          rng.random_range(160.0..620.0_f64),
          rng.random_range(700..2600u64),
          rng.random_range(0.12..0.88_f64),
          rng.random_range(0.15..0.85_f64),
        )
      };
      if roll < 55 && y < max - 8.0 {
        self.wheel(0.0, amount).await?;
        let after = self.scroll_state().await.map(|s| s.0).unwrap_or(y);
        if (after - y).abs() < 1.0 {
          // Wheel events didn't reach the page (headless, overlay...).
          let _ = self
            .js(
              "(d) => { window.scrollBy({ top: d, behavior: 'smooth' }); return true; }",
              json!([amount]),
              false,
            )
            .await;
        }
      } else if roll < 68 && y > 300.0 {
        self.wheel(0.0, -amount * 0.6).await?;
      } else if roll < 88 {
        let point = (self.viewport.0 * fx, self.viewport.1 * fy);
        self.move_mouse_to(point).await?;
      }
      let remaining = deadline
        .saturating_duration_since(tokio::time::Instant::now())
        .as_millis() as u64;
      self.sleep_ms(pause.min(remaining)).await?;
    }
    Ok(())
  }

  /// After a click that may navigate or open a tab: follow it and let the
  /// new page load.
  async fn after_click(&mut self, before_url: &str, tabs_before: usize) -> Result<(), String> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
      self.sleep_ms(400).await?;
      let tabs = self.client.top_level_contexts().await.unwrap_or_default();
      if tabs.len() > tabs_before {
        if let Some((id, _)) = tabs.last() {
          self.context = id.clone();
          self.mouse = None;
          let _ = self
            .bidi(
              "browsingContext.activate",
              json!({ "context": self.context }),
            )
            .await;
        }
        break;
      }
      let url = self.current_url().await.unwrap_or_default();
      if url != before_url || tokio::time::Instant::now() >= deadline {
        break;
      }
    }
    self.wait_ready(Duration::from_secs(30)).await
  }

  async fn tab_count(&self) -> usize {
    self
      .client
      .top_level_contexts()
      .await
      .map(|t| t.len())
      .unwrap_or(1)
  }

  /// Click a random internal link; returns where it pointed.
  async fn follow_link(&mut self, visited: &[String]) -> Result<Option<String>, String> {
    let links = self.js(LINKS_JS, json!([visited]), false).await?;
    let list = links.as_array().cloned().unwrap_or_default();
    if list.is_empty() {
      return Ok(None);
    }
    let weights: Vec<f64> = list
      .iter()
      .map(|l| l.get("w").and_then(Value::as_f64).unwrap_or(1.0))
      .collect();
    let chosen = &list[weighted_pick(&weights)];
    let index = chosen.get("i").and_then(Value::as_u64).unwrap_or(0);
    let url = chosen
      .get("url")
      .and_then(Value::as_str)
      .unwrap_or("")
      .to_string();
    let before = self.current_url().await.unwrap_or_default();
    let tabs = self.tab_count().await;
    self
      .approach_js(
        "(i) => document.querySelectorAll('a[href]')[i]",
        json!([index]),
      )
      .await?;
    self.human_pause(150, 450).await?;
    self.click_here(0, false).await?;
    self.after_click(&before, tabs).await?;
    Ok(Some(url))
  }

  pub(super) async fn browse_site(
    &mut self,
    url: Option<String>,
    seconds: (u64, u64),
    clicks: u32,
    accept: bool,
  ) -> Result<(), String> {
    if let Some(url) = url.filter(|u| !u.trim().is_empty()) {
      self.navigate(&url, None).await?;
      self.mouse = None;
    }
    let start = self.current_url().await.unwrap_or_default();
    let mut visited = vec![start.split('#').next().unwrap_or("").to_string()];
    for round in 0..=clicks.min(50) {
      if accept {
        self
          .accept_cookies(if round == 0 { 4000 } else { 1200 })
          .await?;
      }
      let wait = random_between(seconds.0, seconds.1) as f64;
      let here = self.current_url().await.unwrap_or_default();
      self.reporter.log(
        "info",
        format!("Reading {} for {wait:.0} s", short(&here, 90)),
      );
      self.read_page(wait).await?;
      if round == clicks {
        break;
      }
      match self.follow_link(&visited).await {
        Ok(Some(url)) => {
          self
            .reporter
            .log("info", format!("Followed a link to {}", short(&url, 100)));
          visited.push(url);
        }
        Ok(None) => {
          self
            .reporter
            .log("info", "No more internal links to follow".to_string());
          break;
        }
        Err(e) if e == "Cancelled" => return Err(e),
        Err(e) => {
          self
            .reporter
            .log("warn", format!("Could not follow a link: {e}"));
          break;
        }
      }
    }
    Ok(())
  }

  /// The first selector of `candidates` that is visible, waiting up to
  /// `timeout_ms`.
  async fn first_visible(
    &self,
    candidates: &[&'static str],
    timeout_ms: u64,
  ) -> Result<Option<&'static str>, String> {
    let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
    loop {
      for sel in candidates {
        match self.element_state(sel, SelectorType::Css, None).await {
          Ok((count, true)) if count > 0 => return Ok(Some(sel)),
          Err(e) if e == "Cancelled" => return Err(e),
          _ => {}
        }
      }
      if tokio::time::Instant::now() >= deadline {
        return Ok(None);
      }
      self.sleep_ms(POLL_INTERVAL_MS).await?;
    }
  }

  async fn wait_url_change(&self, before: &str, timeout: Duration) -> Result<String, String> {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
      let url = self.current_url().await.unwrap_or_default();
      if url != before || tokio::time::Instant::now() >= deadline {
        return Ok(url);
      }
      self.sleep_ms(POLL_INTERVAL_MS).await?;
    }
  }

  #[allow(clippy::too_many_arguments)]
  pub(super) async fn search_web(
    &mut self,
    engine_name: &str,
    query: &str,
    open_result: bool,
    contains: Option<&str>,
    seconds: (u64, u64),
  ) -> Result<(), String> {
    let query = random_line(query);
    if query.is_empty() {
      return Err("The search query is empty".to_string());
    }
    let name = engine_name.trim().to_ascii_lowercase();
    let engine = engine(&name);
    self.navigate(engine.home, None).await?;
    self.mouse = None;
    self.accept_cookies(4000).await?;
    self.wait_ready(Duration::from_secs(20)).await?;
    let input = self
      .first_visible(engine.inputs, 15_000)
      .await?
      .ok_or("The search box was not found")?;
    self
      .approach(input, SelectorType::Css, None, Some(5_000))
      .await?;
    self.click_here(0, false).await?;
    self.human_pause(300, 900).await?;
    let wpm = rand::rng().random_range(55.0..85.0);
    self.type_text(&query, true, Some(wpm), (40, 110)).await?;
    self.human_pause(400, 1200).await?;
    let before = self.current_url().await.unwrap_or_default();
    self.press_keys(&["\u{E007}".to_string()], 70).await?;
    let url = self
      .wait_url_change(&before, Duration::from_secs(15))
      .await?;
    self.wait_ready(Duration::from_secs(30)).await?;
    self
      .reporter
      .log("info", format!("Searched \"{}\"", short(&query, 80)));
    if looks_like_captcha(&url) {
      self.reporter.log(
        "warn",
        "The search engine shows a CAPTCHA; skipping the results".to_string(),
      );
      return Ok(());
    }
    if self
      .wait_element(engine.results, SelectorType::Css, None, "attached", 15_000)
      .await
      .is_err()
    {
      self
        .reporter
        .log("warn", "No search results were found".to_string());
      return Ok(());
    }
    let glance = random_between(4, 10) as f64;
    self.read_page(glance).await?;
    if !open_result {
      return Ok(());
    }
    let wanted = contains
      .map(|c| c.trim().to_lowercase())
      .unwrap_or_default();
    let list = self
      .js(RESULTS_JS, json!([engine.results, wanted, name]), false)
      .await?;
    let list = list.as_array().cloned().unwrap_or_default();
    if list.is_empty() {
      self.reporter.log(
        "warn",
        if wanted.is_empty() {
          "No organic results to open".to_string()
        } else {
          format!("No result contains \"{wanted}\"")
        },
      );
      return Ok(());
    }
    let pick = if wanted.is_empty() {
      let top: Vec<f64> = [30.0, 22.0, 16.0, 12.0, 10.0, 10.0]
        .iter()
        .take(list.len())
        .copied()
        .collect();
      weighted_pick(&top)
    } else {
      0
    };
    let chosen = &list[pick];
    let index = chosen.get("i").and_then(Value::as_u64).unwrap_or(0) as u32;
    let href = chosen
      .get("href")
      .and_then(Value::as_str)
      .unwrap_or("")
      .to_string();
    let before = self.current_url().await.unwrap_or_default();
    let tabs = self.tab_count().await;
    self
      .approach(engine.results, SelectorType::Css, Some(index), Some(5_000))
      .await?;
    self.human_pause(200, 600).await?;
    self.click_here(0, false).await?;
    self.after_click(&before, tabs).await?;
    self
      .reporter
      .log("info", format!("Opened result {}", short(&href, 100)));
    self.accept_cookies(4000).await?;
    let wait = random_between(seconds.0, seconds.1) as f64;
    self.read_page(wait).await
  }

  pub(super) async fn count_cookies(&self, domain: Option<&str>) -> Result<usize, String> {
    let result = self.bidi("storage.getCookies", json!({})).await?;
    let cookies = result
      .get("cookies")
      .and_then(Value::as_array)
      .cloned()
      .unwrap_or_default();
    let wanted = domain.map(domain_of).filter(|d| !d.is_empty());
    Ok(
      cookies
        .iter()
        .filter(|c| match &wanted {
          None => true,
          Some(d) => cookie_matches(c.get("domain").and_then(Value::as_str).unwrap_or(""), d),
        })
        .count(),
    )
  }

  /// The site's cookies as a JSON export (the format the cookie importer and
  /// an account's "Cookies" field read).
  pub(super) async fn cookies_json(&self, site: &str) -> Result<String, String> {
    let result = self.bidi("storage.getCookies", json!({})).await?;
    let wanted = domain_of(site);
    let list: Vec<Value> = result
      .get("cookies")
      .and_then(Value::as_array)
      .cloned()
      .unwrap_or_default()
      .into_iter()
      .filter(|c| {
        wanted.is_empty()
          || cookie_matches(
            c.get("domain").and_then(Value::as_str).unwrap_or(""),
            &wanted,
          )
      })
      .map(|c| {
        let value = c
          .pointer("/value/value")
          .and_then(Value::as_str)
          .unwrap_or("");
        let same_site = match c.get("sameSite").and_then(Value::as_str) {
          Some("strict") => "strict",
          Some("lax") => "lax",
          Some("none") => "no_restriction",
          _ => "unspecified",
        };
        let expiry = c.get("expiry").and_then(Value::as_i64);
        json!({
          "name": c.get("name").and_then(Value::as_str).unwrap_or(""),
          "value": value,
          "domain": c.get("domain").and_then(Value::as_str).unwrap_or(""),
          "path": c.get("path").and_then(Value::as_str).unwrap_or("/"),
          "secure": c.get("secure").and_then(Value::as_bool).unwrap_or(false),
          "httpOnly": c.get("httpOnly").and_then(Value::as_bool).unwrap_or(false),
          "sameSite": same_site,
          "expirationDate": expiry.unwrap_or(0),
          "session": expiry.is_none(),
        })
      })
      .collect();
    if list.is_empty() {
      return Ok(String::new());
    }
    serde_json::to_string(&list).map_err(|e| e.to_string())
  }

  /// Let the configured AI model do `instruction` on the page, one action
  /// at a time. Returns its final answer.
  pub(super) async fn ai_step(
    &mut self,
    instruction: &str,
    max_actions: u32,
  ) -> Result<String, String> {
    let max_actions = max_actions.clamp(1, 30);
    let mut history: Vec<String> = Vec::new();
    for turn in 1..=max_actions {
      self.check_cancel()?;
      let snapshot = self.js(SNAPSHOT_JS, json!([]), false).await?;
      let field = |k: &str| {
        snapshot
          .get(k)
          .and_then(Value::as_str)
          .unwrap_or("")
          .to_string()
      };
      let elements = field("elements");
      let account_hint = if self.has_account() {
        "\n\nThe profile has a linked account. To enter its data, type these placeholders exactly; they are replaced with the real values when typed: {{account.login}}, {{account.password}}, {{account.email}}, {{account.phone}}, {{account.seed}} (seed phrase or backup codes), {{totp}} (current 2FA code)."
      } else {
        ""
      };
      let user = format!(
        "Task: {instruction}{account_hint}\n\nDone so far:\n{}\n\nPage: {} | {}\nScroll: {}\n\nInteractive elements:\n{}\n\nPage text (beginning):\n{}\n\nAnswer with the next action as JSON.",
        if history.is_empty() {
          "nothing yet".to_string()
        } else {
          history.join("\n")
        },
        field("title"),
        field("url"),
        field("scroll"),
        if elements.is_empty() { "(none)".to_string() } else { elements.clone() },
        field("text"),
      );
      let reply = tokio::select! {
        _ = self.cancel.cancelled() => return Err("Cancelled".to_string()),
        reply = crate::freenut_automation::ai::chat_with(AI_STEP_SYSTEM, &user, true, 500, |secs| {
          self.reporter.log("info", format!("AI: the free model asks to wait {secs} s"));
        }) => reply?,
      };
      let action = crate::freenut_automation::ai::extract_json(&reply)
        .filter(Value::is_object)
        .ok_or_else(|| format!("The AI answered without an action: {}", short(&reply, 200)))?;
      let text_of = |k: &str| action.get(k).map(value_to_text).unwrap_or_default();
      let kind = text_of("action").to_ascii_lowercase();
      let thought = text_of("thought");
      if !thought.trim().is_empty() {
        self
          .reporter
          .log("info", format!("AI: {}", short(&thought, 200)));
      }
      let index = action.get("index").and_then(|v| {
        v.as_u64().or_else(|| {
          v.as_str()
            .and_then(|s| s.trim().trim_matches(['[', ']']).parse().ok())
        })
      });
      let describe = |i: u64| {
        let prefix = format!("[{i}] ");
        elements
          .lines()
          .find(|l| l.starts_with(&prefix))
          .map(|l| short(l, 90))
          .unwrap_or_else(|| format!("[{i}]"))
      };
      match kind.as_str() {
        "done" | "finish" | "finished" | "complete" => {
          let result = text_of("result");
          self
            .reporter
            .log("info", format!("AI finished: {}", short(&result, 200)));
          return Ok(result);
        }
        "fail" | "error" | "abort" => {
          return Err(format!("AI gave up: {}", short(&text_of("reason"), 300)));
        }
        "click" => {
          let i = index.ok_or("The AI chose no element to click")?;
          let before = self.current_url().await.unwrap_or_default();
          let tabs = self.tab_count().await;
          self.approach_js(AI_ELEMENT, json!([i])).await?;
          self.human_pause(120, 350).await?;
          self.click_here(0, false).await?;
          self.sleep_ms(600).await?;
          self.after_click(&before, tabs).await?;
          history.push(format!("{turn}. clicked {}", describe(i)));
        }
        "type" | "fill" | "input" => {
          let i = index.ok_or("The AI chose no field to type into")?;
          let text = text_of("text");
          self.approach_js(AI_ELEMENT, json!([i])).await?;
          self.click_here(0, false).await?;
          self.human_pause(150, 400).await?;
          let filled = self
            .js(
              "(i) => { const el = (window.__fnAi || [])[i]; return !!(el && typeof el.value === 'string' && el.value.length); }",
              json!([i]),
              false,
            )
            .await
            .map(|v| truthy(&v))
            .unwrap_or(false);
          if filled {
            self
              .press_keys(
                &[super::key_value("mod").unwrap_or_default(), "a".to_string()],
                60,
              )
              .await?;
            self.press_keys(&["\u{E003}".to_string()], 50).await?;
            self.human_pause(100, 250).await?;
          }
          // Placeholders like {{account.password}} become real values only
          // here, at typing time.
          let typed = self.t(&text);
          self.type_text(&typed, true, None, (40, 110)).await?;
          let enter = action.get("enter").map(truthy).unwrap_or(false);
          if enter {
            self.human_pause(200, 600).await?;
            let before = self.current_url().await.unwrap_or_default();
            let tabs = self.tab_count().await;
            self.press_keys(&["\u{E007}".to_string()], 70).await?;
            self.after_click(&before, tabs).await?;
          }
          history.push(format!(
            "{turn}. typed \"{}\" into {}{}",
            short(&text, 40),
            describe(i),
            if enter { " and pressed Enter" } else { "" }
          ));
        }
        "select" => {
          let i = index.ok_or("The AI chose no list")?;
          let value = text_of("value");
          self.approach_js(AI_ELEMENT, json!([i])).await?;
          let chosen = self
            .js(
              r#"(i, wanted) => {
                const el = (window.__fnAi || [])[i];
                if (!el || !el.options) throw new Error('Not a list');
                const w = String(wanted).trim().toLowerCase();
                const opts = Array.from(el.options);
                const opt = opts.find((o) => o.value === wanted) || opts.find((o) => o.text.trim().toLowerCase() === w) || opts.find((o) => o.text.trim().toLowerCase().includes(w));
                if (!opt) throw new Error('No option ' + wanted);
                el.focus();
                el.value = opt.value;
                opt.selected = true;
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
                return opt.text;
              }"#,
              json!([i, value]),
              false,
            )
            .await?;
          history.push(format!(
            "{turn}. selected \"{}\" in {}",
            value_to_text(&chosen),
            describe(i)
          ));
        }
        "scroll" => {
          let up = text_of("direction").eq_ignore_ascii_case("up");
          let distance = self.viewport.1 * 0.8;
          self
            .wheel(0.0, if up { -distance } else { distance })
            .await?;
          history.push(format!(
            "{turn}. scrolled {}",
            if up { "up" } else { "down" }
          ));
        }
        "press" | "key" => {
          let key = text_of("key");
          let keys = parse_combo(if key.is_empty() { "Enter" } else { &key })?;
          let before = self.current_url().await.unwrap_or_default();
          let tabs = self.tab_count().await;
          self.press_keys(&keys, 70).await?;
          self.after_click(&before, tabs).await?;
          history.push(format!("{turn}. pressed {key}"));
        }
        "navigate" | "goto" | "open" => {
          let url = text_of("url");
          if url.trim().is_empty() {
            return Err("The AI asked to open an empty address".to_string());
          }
          self.navigate(&url, None).await?;
          self.mouse = None;
          history.push(format!("{turn}. opened {}", short(&url, 80)));
        }
        "back" => {
          self
            .bidi(
              "browsingContext.traverseHistory",
              json!({ "context": self.context, "delta": -1 }),
            )
            .await?;
          self.sleep_ms(500).await?;
          self.wait_ready(Duration::from_secs(30)).await?;
          self.mouse = None;
          history.push(format!("{turn}. went back"));
        }
        "wait" => {
          let seconds = action
            .get("seconds")
            .and_then(Value::as_f64)
            .unwrap_or(2.0)
            .clamp(0.5, 15.0);
          self.sleep_ms((seconds * 1000.0) as u64).await?;
          history.push(format!("{turn}. waited {seconds:.0} s"));
        }
        other => {
          history.push(format!("{turn}. (unknown action \"{other}\" ignored)"));
        }
      }
      self.human_pause(400, 900).await?;
    }
    Err(format!(
      "The AI did not finish the task within {max_actions} actions"
    ))
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn domains_and_cookie_matching() {
    assert_eq!(
      domain_of("https://www.Example.com/path?q=1"),
      "www.example.com"
    );
    assert_eq!(domain_of(".google.com"), "google.com");
    assert_eq!(domain_of("user@host.io:8080/x"), "host.io");
    assert!(cookie_matches(".google.com", "google.com"));
    assert!(cookie_matches("accounts.google.com", "google.com"));
    assert!(cookie_matches("www.example.com", "www.example.com"));
    assert!(cookie_matches(".example.com", "www.example.com"));
    assert!(!cookie_matches("notgoogle.com", "google.com"));
  }

  #[test]
  fn weighted_pick_stays_in_range() {
    for _ in 0..200 {
      assert!(weighted_pick(&[1.0, 2.0, 3.0]) < 3);
    }
    assert_eq!(weighted_pick(&[0.0, 0.0]), 0);
    assert_eq!(random_line("\n  \nonly\n"), "only");
  }

  #[test]
  fn captcha_urls() {
    assert!(looks_like_captcha(
      "https://www.google.com/sorry/index?continue=x"
    ));
    assert!(looks_like_captcha("https://ya.ru/showcaptcha?retpath=x"));
    assert!(!looks_like_captcha("https://www.google.com/search?q=x"));
  }
}
