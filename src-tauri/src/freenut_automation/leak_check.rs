//! "What does a website see?" A probe runs in the page and collects the
//! facts sites use to spot an antidetect browser; `assess` compares them with
//! the proxy's exit IP and the profile's claimed OS and turns them into a
//! report of pass / warn / fail items with suggested fixes.
//!
//! Everything a site could see is read the way a site reads it: in the page's
//! own world, over the same proxy. The exit IP is learned through the browser
//! (so it is exactly the address sites see) and placed with the local GeoIP
//! database, never with an outside lookup service.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::net::IpAddr;

/// The page function. Every probe is guarded: a failing one reports
/// `{ "error": ... }` and the rest still run.
pub const PAGE_PROBE: &str = r##"async () => {
  const out = {};
  const safe = async (key, fn) => {
    try { out[key] = await fn(); } catch (e) { out[key] = { error: String((e && e.message) || e) }; }
  };
  const withTimeout = (promise, ms) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms)),
  ]);
  await safe("navigator", () => ({
    webdriver: navigator.webdriver === true,
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    oscpu: navigator.oscpu || null,
    language: navigator.language,
    languages: Array.from(navigator.languages || []),
    hardwareConcurrency: navigator.hardwareConcurrency || 0,
    maxTouchPoints: navigator.maxTouchPoints || 0,
    pluginsLength: navigator.plugins ? navigator.plugins.length : -1,
  }));
  await safe("time", () => {
    const now = new Date();
    const year = now.getFullYear();
    return {
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      locale: Intl.DateTimeFormat().resolvedOptions().locale,
      offsetMinutes: -now.getTimezoneOffset(),
      januaryOffset: -new Date(year, 0, 1).getTimezoneOffset(),
      julyOffset: -new Date(year, 6, 1).getTimezoneOffset(),
    };
  });
  await safe("screen", () => ({
    width: screen.width, height: screen.height,
    availWidth: screen.availWidth, availHeight: screen.availHeight,
    colorDepth: screen.colorDepth, pixelRatio: window.devicePixelRatio,
    innerWidth: window.innerWidth, innerHeight: window.innerHeight,
    outerWidth: window.outerWidth, outerHeight: window.outerHeight,
  }));
  await safe("webgl", () => {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
    if (!gl) return { supported: false };
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    return {
      supported: true,
      vendor: String(info ? gl.getParameter(info.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR)),
      renderer: String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)),
    };
  });
  await safe("canvas", () => {
    const draw = () => {
      const c = document.createElement("canvas");
      c.width = 240; c.height = 60;
      const x = c.getContext("2d");
      x.textBaseline = "top"; x.font = "16px Arial";
      x.fillStyle = "#f60"; x.fillRect(100, 1, 62, 20);
      x.fillStyle = "#069"; x.fillText("Cwm fjord bank glyphs vext quiz", 2, 15);
      x.fillStyle = "rgba(102, 204, 0, 0.7)"; x.fillText("Cwm fjord bank glyphs vext quiz", 4, 17);
      return c.toDataURL();
    };
    const hash = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(16); };
    const a = draw(); const b = draw();
    return { hash: hash(a), stable: a === b };
  });
  await safe("automation", () => {
    const pattern = /^(__nf_|__playwright|__pw_|__webdriver|__selenium|__driver|_selenium|callPhantom|_phantom|__nightmare|domAutomation|\$cdc_|cdc_|__fxdriver|__lastWatirAlert|__puppeteer)/i;
    return {
      suspicious: Object.getOwnPropertyNames(window).filter((n) => pattern.test(n)).slice(0, 10),
      documentWebdriver: document.documentElement.hasAttribute("webdriver"),
    };
  });
  await safe("fonts", () => {
    const c = document.createElement("canvas").getContext("2d");
    const text = "mmmmmmmmmmlli10OQ@";
    const width = (font) => { c.font = font; return c.measureText(text).width; };
    const bases = ["monospace", "serif", "sans-serif"];
    const has = (name) => bases.some((b) => width(`72px "${name}", ${b}`) !== width(`72px ${b}`));
    return {
      windows: has("Segoe UI") || has("Calibri"),
      mac: has("Helvetica Neue") || has("Menlo"),
      linux: has("DejaVu Sans") || has("Liberation Sans") || has("Ubuntu"),
    };
  });
  await safe("webrtc", async () => {
    if (typeof RTCPeerConnection !== "function") return { supported: false, addresses: [] };
    const found = new Set();
    const types = new Set();
    const pc = new RTCPeerConnection({ iceServers: [{ urls: ["stun:stun.l.google.com:19302"] }] });
    pc.createDataChannel("probe");
    const done = new Promise((resolve) => {
      const timer = setTimeout(resolve, 5000);
      pc.onicecandidate = (event) => {
        if (!event.candidate) { clearTimeout(timer); resolve(); return; }
        const parts = String(event.candidate.candidate || "").split(" ");
        if (parts.length > 7) { found.add(parts[4]); types.add(parts[7]); }
      };
    });
    await pc.setLocalDescription(await pc.createOffer());
    await done;
    const sdp = (pc.localDescription && pc.localDescription.sdp) || "";
    for (const m of sdp.matchAll(/a=candidate:\S+ \d+ \S+ \d+ (\S+) \d+ typ (\S+)/g)) { found.add(m[1]); types.add(m[2]); }
    pc.close();
    return { supported: true, addresses: [...found], types: [...types] };
  });
  await safe("ip", async () => {
    const response = await withTimeout(fetch("https://api.ipify.org?format=json", { cache: "no-store" }), 10000);
    return (await response.json()).ip;
  });
  await safe("headers", async () => {
    const response = await withTimeout(fetch("https://httpbin.org/headers", { cache: "no-store" }), 10000);
    const headers = (await response.json()).headers || {};
    return { userAgent: headers["User-Agent"] || null, acceptLanguage: headers["Accept-Language"] || null };
  });
  await safe("media", async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return { count: -1 };
    return { count: (await navigator.mediaDevices.enumerateDevices()).length };
  });
  return out;
}"##;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
  Pass,
  Info,
  Warn,
  Fail,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LeakItem {
  /// Stable id the UI translates (`leakCheck.items.<id>`).
  pub id: String,
  pub status: Status,
  /// Values the UI puts into the sentence (expected, actual...).
  #[serde(default)]
  pub params: BTreeMap<String, String>,
  /// What the UI can offer to fix it: `match_geo`, `fingerprint`,
  /// `block_webrtc`.
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub fix: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LeakReport {
  /// 0..=100: 100 minus 20 per failure and 5 per warning.
  pub score: u32,
  pub exit_ip: Option<String>,
  pub exit_country: Option<String>,
  pub exit_timezone: Option<String>,
  pub items: Vec<LeakItem>,
  pub checked_at: u64,
}

/// What the local GeoIP database says about the exit IP.
#[derive(Debug, Clone, Default)]
pub struct ExitGeo {
  pub ip: Option<String>,
  pub country_code: Option<String>,
  pub timezone: Option<String>,
}

impl ExitGeo {
  pub fn lookup(ip: Option<&str>) -> Self {
    let Some(ip) = ip.map(str::trim).filter(|ip| !ip.is_empty()) else {
      return Self::default();
    };
    let (_, _, country_code) = crate::geolocation::lookup_place(ip);
    let timezone = crate::geolocation::lookup_exit_insight(ip).timezone;
    Self {
      ip: Some(ip.to_string()),
      country_code,
      timezone,
    }
  }
}

/// The profile's own claims the facts are held against.
#[derive(Debug, Clone, Default)]
pub struct Expectations {
  /// "windows", "macos" or "linux".
  pub os: Option<String>,
  /// The profile re-resolves its location from the exit IP on launch.
  pub refresh_geo_on_launch: bool,
}

fn s<'a>(v: &'a Value, path: &[&str]) -> Option<&'a str> {
  let mut cur = v;
  for key in path {
    cur = cur.get(key)?;
  }
  cur.as_str()
}

fn n(v: &Value, path: &[&str]) -> Option<f64> {
  let mut cur = v;
  for key in path {
    cur = cur.get(key)?;
  }
  cur.as_f64()
}

fn b(v: &Value, path: &[&str]) -> Option<bool> {
  let mut cur = v;
  for key in path {
    cur = cur.get(key)?;
  }
  cur.as_bool()
}

fn item(id: &str, status: Status) -> LeakItem {
  LeakItem {
    id: id.to_string(),
    status,
    params: BTreeMap::new(),
    fix: None,
  }
}

impl LeakItem {
  fn param(mut self, key: &str, value: impl Into<String>) -> Self {
    self.params.insert(key.to_string(), value.into());
    self
  }
  fn fix(mut self, fix: &str) -> Self {
    self.fix = Some(fix.to_string());
    self
  }
}

/// The OS a user agent claims, in Camoufox naming.
pub fn ua_os(ua: &str) -> Option<&'static str> {
  if ua.contains("Windows NT") {
    Some("windows")
  } else if ua.contains("Macintosh") || ua.contains("Mac OS X") {
    Some("macos")
  } else if ua.contains("Linux") || ua.contains("X11") {
    Some("linux")
  } else {
    None
  }
}

fn platform_os(platform: &str) -> Option<&'static str> {
  let p = platform.to_ascii_lowercase();
  if p.starts_with("win") {
    Some("windows")
  } else if p.starts_with("mac") {
    Some("macos")
  } else if p.contains("linux") || p.contains("x11") {
    Some("linux")
  } else {
    None
  }
}

/// Offset from UTC in minutes of an IANA zone right now.
pub fn zone_offset_minutes(zone: &str) -> Option<i32> {
  use chrono::{Offset, TimeZone};
  let tz: chrono_tz::Tz = zone.parse().ok()?;
  let now = chrono::Utc::now().naive_utc();
  Some(tz.offset_from_utc_datetime(&now).fix().local_minus_utc() / 60)
}

fn is_public(ip: &IpAddr) -> bool {
  match ip {
    IpAddr::V4(v4) => {
      !(v4.is_private()
        || v4.is_loopback()
        || v4.is_link_local()
        || v4.is_unspecified()
        || v4.is_broadcast()
        // 100.64.0.0/10, carrier-grade NAT
        || (v4.octets()[0] == 100 && (v4.octets()[1] & 0xC0) == 64))
    }
    IpAddr::V6(v6) => {
      let first = v6.segments()[0];
      !(v6.is_loopback()
        || v6.is_unspecified()
        || (first & 0xfe00) == 0xfc00 // unique local
        || (first & 0xffc0) == 0xfe80) // link local
    }
  }
}

/// Turn the probe's facts into a report.
pub fn assess(
  facts: &Value,
  geo: &ExitGeo,
  expect: &Expectations,
  region_speaks: &dyn Fn(&str, &str) -> Option<bool>,
) -> LeakReport {
  let mut items = Vec::new();

  // 1. Automation flags.
  match b(facts, &["navigator", "webdriver"]) {
    Some(true) => items.push(item("webdriver", Status::Fail)),
    Some(false) => items.push(item("webdriver", Status::Pass)),
    None => {}
  }
  let suspicious: Vec<String> = facts
    .pointer("/automation/suspicious")
    .and_then(Value::as_array)
    .map(|a| {
      a.iter()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect()
    })
    .unwrap_or_default();
  if facts.get("automation").is_some() {
    if !suspicious.is_empty() || b(facts, &["automation", "documentWebdriver"]) == Some(true) {
      items.push(item("automation_traces", Status::Fail).param("names", suspicious.join(", ")));
    } else {
      items.push(item("automation_traces", Status::Pass));
    }
  }

  // 2. Exit IP.
  match geo.ip.as_deref() {
    Some(ip) => items.push(
      item("exit_ip", Status::Info)
        .param("ip", ip)
        .param("country", geo.country_code.clone().unwrap_or_default())
        .param("timezone", geo.timezone.clone().unwrap_or_default()),
    ),
    None => items.push(item("exit_ip", Status::Warn)),
  }

  // 3. WebRTC.
  if let Some(webrtc) = facts.get("webrtc").filter(|w| w.get("error").is_none()) {
    if webrtc.get("supported").and_then(Value::as_bool) == Some(false) {
      items.push(item("webrtc", Status::Pass).param("state", "off"));
    } else {
      let exit: Option<IpAddr> = geo.ip.as_deref().and_then(|ip| ip.parse().ok());
      let mut leaked = Vec::new();
      let mut local = Vec::new();
      for address in webrtc
        .get("addresses")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
      {
        if address.ends_with(".local") {
          continue; // mDNS-obfuscated host candidate: hides the local address
        }
        let Ok(ip) = address.parse::<IpAddr>() else {
          continue;
        };
        if ip.is_unspecified() {
          continue;
        }
        if is_public(&ip) {
          if Some(ip) != exit {
            leaked.push(address.to_string());
          }
        } else {
          local.push(address.to_string());
        }
      }
      if !leaked.is_empty() {
        items.push(
          item("webrtc", Status::Fail)
            .param("addresses", leaked.join(", "))
            .fix("block_webrtc"),
        );
      } else if !local.is_empty() {
        items.push(item("webrtc_local", Status::Warn).param("addresses", local.join(", ")));
      } else {
        items.push(item("webrtc", Status::Pass).param("state", "on"));
      }
    }
  }

  // 4. Time zone against the exit IP, and the clock against the zone.
  let browser_zone = s(facts, &["time", "timeZone"]);
  let js_offset = n(facts, &["time", "offsetMinutes"]).map(|v| v as i32);
  if let (Some(zone), Some(exit_zone)) = (browser_zone, geo.timezone.as_deref()) {
    let fix = if expect.refresh_geo_on_launch {
      "relaunch"
    } else {
      "match_geo"
    };
    if zone == exit_zone {
      items.push(item("timezone", Status::Pass).param("zone", zone));
    } else if zone_offset_minutes(zone).is_some()
      && zone_offset_minutes(zone) == zone_offset_minutes(exit_zone)
    {
      items.push(
        item("timezone", Status::Warn)
          .param("zone", zone)
          .param("expected", exit_zone)
          .fix(fix),
      );
    } else {
      items.push(
        item("timezone", Status::Fail)
          .param("zone", zone)
          .param("expected", exit_zone)
          .fix(fix),
      );
    }
  }
  if let (Some(zone), Some(offset)) = (browser_zone, js_offset) {
    if let Some(zone_offset) = zone_offset_minutes(zone) {
      if zone_offset != offset {
        items.push(
          item("clock", Status::Fail)
            .param("zone", zone)
            .param("offset", offset.to_string())
            .param("expected", zone_offset.to_string())
            .fix("fingerprint"),
        );
      }
    }
  }

  // 5. Language: against the exit country, and between JS and HTTP.
  let language = s(facts, &["navigator", "language"]).unwrap_or_default();
  if !language.is_empty() {
    if let Some(country) = geo.country_code.as_deref() {
      let primary = crate::geolocation::primary_subtag(language);
      match region_speaks(country, primary) {
        Some(false) => items.push(
          item("language", Status::Warn)
            .param("language", language)
            .param("country", country)
            .fix(if expect.refresh_geo_on_launch {
              "relaunch"
            } else {
              "match_geo"
            }),
        ),
        _ => items.push(
          item("language", Status::Pass)
            .param("language", language)
            .param("country", country),
        ),
      }
    }
    let first_language = facts
      .pointer("/navigator/languages/0")
      .and_then(Value::as_str);
    if let Some(first) = first_language {
      if !first.eq_ignore_ascii_case(language) {
        items.push(
          item("language_list", Status::Fail)
            .param("language", language)
            .param("first", first)
            .fix("fingerprint"),
        );
      }
    }
    if let Some(header) = s(facts, &["headers", "acceptLanguage"]) {
      let header_first = header
        .split(',')
        .next()
        .unwrap_or_default()
        .split(';')
        .next()
        .unwrap_or_default()
        .trim();
      if !header_first.is_empty()
        && crate::geolocation::primary_subtag(header_first).to_ascii_lowercase()
          != crate::geolocation::primary_subtag(language).to_ascii_lowercase()
      {
        items.push(
          item("accept_language", Status::Fail)
            .param("language", language)
            .param("header", header_first)
            .fix("fingerprint"),
        );
      } else if !header_first.is_empty() {
        items.push(item("accept_language", Status::Pass).param("header", header_first));
      }
    }
  }

  // 6. One OS everywhere: user agent (JS and HTTP), platform, fonts, WebGL.
  let ua = s(facts, &["navigator", "userAgent"]).unwrap_or_default();
  if let Some(header_ua) = s(facts, &["headers", "userAgent"]) {
    if !ua.is_empty() && header_ua != ua {
      items.push(
        item("user_agent_header", Status::Fail)
          .param("js", ua)
          .param("http", header_ua)
          .fix("fingerprint"),
      );
    } else if !ua.is_empty() {
      items.push(item("user_agent_header", Status::Pass));
    }
  }
  let claimed = ua_os(ua);
  let platform = s(facts, &["navigator", "platform"]).unwrap_or_default();
  let oscpu = s(facts, &["navigator", "oscpu"]).unwrap_or_default();
  let platform_claim = platform_os(platform);
  let oscpu_claim = (!oscpu.is_empty()).then(|| ua_os(oscpu).or_else(|| platform_os(oscpu)));
  let mut os_problems = Vec::new();
  if let (Some(ua_claim), Some(p)) = (claimed, platform_claim) {
    if ua_claim != p {
      os_problems.push(format!("platform={platform}"));
    }
  }
  if let (Some(ua_claim), Some(Some(o))) = (claimed, oscpu_claim) {
    if ua_claim != o {
      os_problems.push(format!("oscpu={oscpu}"));
    }
  }
  if let (Some(ua_claim), Some(expected)) = (claimed, expect.os.as_deref()) {
    if ua_claim != expected {
      os_problems.push(format!("profile={expected}"));
    }
  }
  if claimed.is_some() {
    if os_problems.is_empty() {
      items.push(item("platform", Status::Pass).param("os", claimed.unwrap_or_default()));
    } else {
      items.push(
        item("platform", Status::Fail)
          .param("os", claimed.unwrap_or_default())
          .param("details", os_problems.join(", "))
          .fix("fingerprint"),
      );
    }
  }

  if let Some(os) = claimed {
    let key = match os {
      "windows" => "windows",
      "macos" => "mac",
      _ => "linux",
    };
    if let Some(has) = b(facts, &["fonts", key]) {
      if has {
        items.push(item("fonts", Status::Pass).param("os", os));
      } else {
        items.push(
          item("fonts", Status::Warn)
            .param("os", os)
            .fix("fingerprint"),
        );
      }
    }
  }

  if let Some(webgl) = facts.get("webgl").filter(|w| w.get("error").is_none()) {
    if webgl.get("supported").and_then(Value::as_bool) == Some(false) {
      items.push(item("webgl", Status::Warn).param("renderer", "-"));
    } else {
      let renderer = webgl
        .get("renderer")
        .and_then(Value::as_str)
        .unwrap_or_default();
      let r = renderer.to_ascii_lowercase();
      let software = [
        "llvmpipe",
        "swiftshader",
        "software",
        "softpipe",
        "basic render",
      ]
      .iter()
      .any(|w| r.contains(w));
      let foreign = match claimed {
        Some("windows") => r.contains("apple") || r.contains("mesa") || r.contains("metal"),
        Some("macos") => r.contains("direct3d") || r.contains("d3d11") || r.contains("mesa"),
        Some("linux") => r.contains("direct3d") || r.contains("d3d11") || r.contains("apple m"),
        _ => false,
      };
      if foreign {
        items.push(
          item("webgl", Status::Fail)
            .param("renderer", renderer)
            .param("os", claimed.unwrap_or_default())
            .fix("fingerprint"),
        );
      } else if software {
        items.push(
          item("webgl_software", Status::Warn)
            .param("renderer", renderer)
            .fix("fingerprint"),
        );
      } else {
        items.push(item("webgl", Status::Pass).param("renderer", renderer));
      }
    }
  }

  // 7. Canvas noise must be stable within a page.
  if let Some(stable) = b(facts, &["canvas", "stable"]) {
    let hash = s(facts, &["canvas", "hash"]).unwrap_or_default();
    items.push(if stable {
      item("canvas", Status::Pass).param("hash", hash)
    } else {
      item("canvas", Status::Fail)
        .param("hash", hash)
        .fix("fingerprint")
    });
  }

  // 8. Screen and window geometry.
  if let Some(screen) = facts.get("screen").filter(|v| v.get("error").is_none()) {
    let get = |k: &str| screen.get(k).and_then(Value::as_f64).unwrap_or(0.0);
    let (w, h) = (get("width"), get("height"));
    let mut problems = Vec::new();
    if get("availWidth") > w || get("availHeight") > h {
      problems.push("avail>screen");
    }
    if get("outerWidth") > w + 16.0 || get("outerHeight") > h + 16.0 {
      problems.push("window>screen");
    }
    if get("innerWidth") > get("outerWidth") + 1.0 && get("outerWidth") > 0.0 {
      problems.push("inner>outer");
    }
    let ratio = get("pixelRatio");
    let size = format!("{}×{}", w as i64, h as i64);
    if !problems.is_empty() {
      items.push(
        item("screen", Status::Fail)
          .param("size", size)
          .param("details", problems.join(", "))
          .fix("fingerprint"),
      );
    } else if w < 1000.0 || h < 600.0 || !(0.75..=4.0).contains(&ratio) {
      items.push(
        item("screen_unusual", Status::Warn)
          .param("size", size)
          .param("ratio", format!("{ratio}")),
      );
    } else {
      items.push(item("screen", Status::Pass).param("size", size));
    }
  }

  // 9. Hardware that looks like a server or a VM.
  if let Some(cores) = n(facts, &["navigator", "hardwareConcurrency"]) {
    if !(2.0..=64.0).contains(&cores) {
      items.push(
        item("cores", Status::Warn)
          .param("cores", format!("{}", cores as i64))
          .fix("fingerprint"),
      );
    }
  }
  if let Some(plugins) = n(facts, &["navigator", "pluginsLength"]) {
    if plugins == 0.0 && ua.contains("Firefox") {
      items.push(item("plugins", Status::Warn));
    }
  }
  if let Some(count) = n(facts, &["media", "count"]) {
    if count == 0.0 {
      items.push(item("media_devices", Status::Warn));
    }
  }

  let fails = items.iter().filter(|i| i.status == Status::Fail).count() as u32;
  let warns = items.iter().filter(|i| i.status == Status::Warn).count() as u32;
  let score = 100u32.saturating_sub(fails * 20 + warns * 5);

  LeakReport {
    score,
    exit_ip: geo.ip.clone(),
    exit_country: geo.country_code.clone(),
    exit_timezone: geo.timezone.clone(),
    items,
    checked_at: super::scenario::now_secs(),
  }
}

/// One line per problem for the run log.
pub fn summary_lines(report: &LeakReport) -> Vec<String> {
  let mut lines = vec![format!(
    "Leak check score {}/100 (exit IP {})",
    report.score,
    report.exit_ip.as_deref().unwrap_or("unknown")
  )];
  for item in &report.items {
    if matches!(item.status, Status::Fail | Status::Warn) {
      let params = item
        .params
        .iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join(" ");
      lines.push(format!(
        "{} {}: {}",
        if item.status == Status::Fail {
          "FAIL"
        } else {
          "WARN"
        },
        item.id,
        params
      ));
    }
  }
  lines
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  fn speaks(region: &str, language: &str) -> Option<bool> {
    match (region, language) {
      ("DE", "de") | ("US", "en") | ("DE", "en") => Some(region == "DE" && language == "de"),
      _ => None,
    }
  }

  fn clean_facts() -> Value {
    json!({
      "navigator": {
        "webdriver": false,
        "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:135.0) Gecko/20100101 Firefox/135.0",
        "platform": "Win32",
        "oscpu": "Windows NT 10.0; Win64; x64",
        "language": "de-DE",
        "languages": ["de-DE", "de", "en"],
        "hardwareConcurrency": 8,
        "pluginsLength": 5
      },
      "time": { "timeZone": "Europe/Berlin", "offsetMinutes": zone_offset_minutes("Europe/Berlin").unwrap() },
      "screen": { "width": 1920, "height": 1080, "availWidth": 1920, "availHeight": 1040,
                  "pixelRatio": 1, "innerWidth": 1280, "innerHeight": 800, "outerWidth": 1296, "outerHeight": 900 },
      "webgl": { "supported": true, "vendor": "Google Inc. (NVIDIA)", "renderer": "ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 Direct3D11 vs_5_0 ps_5_0)" },
      "canvas": { "hash": "abc", "stable": true },
      "automation": { "suspicious": [], "documentWebdriver": false },
      "fonts": { "windows": true, "mac": false, "linux": false },
      "webrtc": { "supported": true, "addresses": ["5.6.7.8", "a1b2.local"], "types": ["srflx", "host"] },
      "ip": "5.6.7.8",
      "headers": { "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:135.0) Gecko/20100101 Firefox/135.0", "acceptLanguage": "de-DE,de;q=0.9,en;q=0.8" },
      "media": { "count": 3 }
    })
  }

  fn geo() -> ExitGeo {
    ExitGeo {
      ip: Some("5.6.7.8".into()),
      country_code: Some("DE".into()),
      timezone: Some("Europe/Berlin".into()),
    }
  }

  fn expect() -> Expectations {
    Expectations {
      os: Some("windows".into()),
      refresh_geo_on_launch: true,
    }
  }

  fn status_of(report: &LeakReport, id: &str) -> Option<Status> {
    report.items.iter().find(|i| i.id == id).map(|i| i.status)
  }

  #[test]
  fn a_consistent_profile_scores_full_marks() {
    let report = assess(&clean_facts(), &geo(), &expect(), &speaks);
    let bad: Vec<_> = report
      .items
      .iter()
      .filter(|i| matches!(i.status, Status::Fail | Status::Warn))
      .collect();
    assert!(bad.is_empty(), "{bad:?}");
    assert_eq!(report.score, 100);
  }

  #[test]
  fn webdriver_and_injected_globals_fail() {
    let mut facts = clean_facts();
    facts["navigator"]["webdriver"] = json!(true);
    facts["automation"]["suspicious"] = json!(["__playwright__binding__"]);
    let report = assess(&facts, &geo(), &expect(), &speaks);
    assert_eq!(status_of(&report, "webdriver"), Some(Status::Fail));
    assert_eq!(status_of(&report, "automation_traces"), Some(Status::Fail));
    assert_eq!(report.score, 60);
  }

  #[test]
  fn a_real_address_in_webrtc_is_a_leak_but_the_exit_ip_is_not() {
    let mut facts = clean_facts();
    facts["webrtc"]["addresses"] = json!(["5.6.7.8", "93.184.216.34", "192.168.1.5"]);
    let report = assess(&facts, &geo(), &expect(), &speaks);
    let webrtc = report.items.iter().find(|i| i.id == "webrtc").unwrap();
    assert_eq!(webrtc.status, Status::Fail);
    assert_eq!(webrtc.params["addresses"], "93.184.216.34");
    assert_eq!(webrtc.fix.as_deref(), Some("block_webrtc"));

    facts["webrtc"]["addresses"] = json!(["5.6.7.8", "192.168.1.5"]);
    let report = assess(&facts, &geo(), &expect(), &speaks);
    assert_eq!(status_of(&report, "webrtc_local"), Some(Status::Warn));
  }

  #[test]
  fn a_time_zone_far_from_the_exit_fails_and_suggests_matching_geo() {
    let mut facts = clean_facts();
    facts["time"]["timeZone"] = json!("America/New_York");
    facts["time"]["offsetMinutes"] = json!(zone_offset_minutes("America/New_York").unwrap());
    let report = assess(
      &facts,
      &geo(),
      &Expectations {
        refresh_geo_on_launch: false,
        ..expect()
      },
      &speaks,
    );
    let tz = report.items.iter().find(|i| i.id == "timezone").unwrap();
    assert_eq!(tz.status, Status::Fail);
    assert_eq!(tz.fix.as_deref(), Some("match_geo"));
  }

  #[test]
  fn a_clock_that_disagrees_with_its_zone_fails() {
    let mut facts = clean_facts();
    facts["time"]["offsetMinutes"] = json!(zone_offset_minutes("Europe/Berlin").unwrap() + 180);
    let report = assess(&facts, &geo(), &expect(), &speaks);
    assert_eq!(status_of(&report, "clock"), Some(Status::Fail));
  }

  #[test]
  fn language_mismatches_are_reported() {
    let mut facts = clean_facts();
    facts["navigator"]["language"] = json!("en-US");
    facts["navigator"]["languages"] = json!(["en-US", "en"]);
    let report = assess(&facts, &geo(), &expect(), &speaks);
    assert_eq!(status_of(&report, "language"), Some(Status::Warn));
    assert_eq!(status_of(&report, "accept_language"), Some(Status::Fail));
  }

  #[test]
  fn the_os_must_agree_everywhere() {
    let mut facts = clean_facts();
    facts["navigator"]["platform"] = json!("MacIntel");
    facts["webgl"]["renderer"] = json!("Apple M1");
    facts["headers"]["userAgent"] = json!("Mozilla/5.0 (Macintosh)");
    let report = assess(&facts, &geo(), &expect(), &speaks);
    assert_eq!(status_of(&report, "platform"), Some(Status::Fail));
    assert_eq!(status_of(&report, "webgl"), Some(Status::Fail));
    assert_eq!(status_of(&report, "user_agent_header"), Some(Status::Fail));
  }

  #[test]
  fn unstable_canvas_and_odd_screens_are_flagged() {
    let mut facts = clean_facts();
    facts["canvas"]["stable"] = json!(false);
    facts["screen"]["outerWidth"] = json!(2560);
    let report = assess(&facts, &geo(), &expect(), &speaks);
    assert_eq!(status_of(&report, "canvas"), Some(Status::Fail));
    assert_eq!(status_of(&report, "screen"), Some(Status::Fail));
  }

  #[test]
  fn ua_os_reads_the_platform_token() {
    assert_eq!(
      ua_os("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"),
      Some("windows")
    );
    assert_eq!(
      ua_os("Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5)"),
      Some("macos")
    );
    assert_eq!(ua_os("Mozilla/5.0 (X11; Linux x86_64)"), Some("linux"));
    assert_eq!(ua_os("curl/8"), None);
  }
}
