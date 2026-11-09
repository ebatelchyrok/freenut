//! Phone personas on the desktop engine: Android Chrome and iPhone Safari.
//!
//! Off unless a profile asks for one (`WalnutConfig::mobile_device`). The
//! fingerprint file carries what the engine reports itself (user agent,
//! Client Hints, platform, vendor, screen, GPU strings, voices, fonts). What
//! only the browser process can change (viewport, device-scale factor, touch
//! input, and for Safari a user agent without Client Hints in every frame and
//! worker) is applied over the DevTools socket by [`keep_emulating`], on every
//! target before it runs a line of script. `Runtime` is never enabled, so the
//! session leaves no trace a page can observe.
//!
//! What a desktop engine can't become: V8 stays V8 (a Safari persona is still
//! Blink to anyone who probes engine internals), and the GPU and fonts that
//! actually render are the host's. The audit says so (`MOBILE_EMULATION`).

use super::fingerprint::{approximated_device_memory_gb, Host, HostOs};
use serde_json::{json, Value};
use std::time::Duration;

const CATALOG: &str = include_str!("../../../engines/walnut/fingerprint/mobile-devices.json");
const PRESETS: &str = include_str!("../../../engines/walnut/fingerprint/presets.json");

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Family {
  Android,
  Iphone,
}

impl Family {
  pub fn key(self) -> &'static str {
    match self {
      Family::Android => "android",
      Family::Iphone => "iphone",
    }
  }

  /// `navigator.platform` on the real device.
  pub fn platform(self) -> &'static str {
    match self {
      Family::Android => "Linux armv81",
      Family::Iphone => "iPhone",
    }
  }
}

/// One phone of the catalog. Sizes are CSS pixels.
#[derive(Clone, Debug, PartialEq)]
pub struct Device {
  pub id: String,
  pub label: String,
  pub family: Family,
  pub width: u32,
  pub height: u32,
  pub scale: f64,
  entry: Value,
}

fn catalog() -> Value {
  serde_json::from_str(CATALOG).unwrap_or(Value::Null)
}

/// Every phone Walnut can be, Android first.
pub fn devices() -> Vec<Device> {
  let catalog = catalog();
  let mut out = Vec::new();
  for family in [Family::Android, Family::Iphone] {
    for entry in catalog[family.key()]["devices"]
      .as_array()
      .into_iter()
      .flatten()
    {
      let (Some(id), Some(width), Some(height), Some(scale)) = (
        entry["id"].as_str(),
        entry["width"].as_u64(),
        entry["height"].as_u64(),
        entry["deviceScaleFactor"].as_f64(),
      ) else {
        continue;
      };
      out.push(Device {
        id: id.to_string(),
        label: entry["label"].as_str().unwrap_or(id).to_string(),
        family,
        width: width as u32,
        height: height as u32,
        scale,
        entry: entry.clone(),
      });
    }
  }
  out
}

/// A stored choice is a family (`android`, `iphone`) or a device id.
pub fn is_valid_choice(choice: &str) -> bool {
  choice == "android" || choice == "iphone" || devices().iter().any(|d| d.id == choice)
}

/// The device a choice stands for; a family draws one of its models with
/// `seed`. `None` for an unknown choice.
pub fn resolve(choice: &str, seed: u64) -> Option<Device> {
  let all = devices();
  if let Some(device) = all.iter().find(|d| d.id == choice) {
    return Some(device.clone());
  }
  let family = match choice {
    "android" => Family::Android,
    "iphone" => Family::Iphone,
    _ => return None,
  };
  let pool: Vec<&Device> = all.iter().filter(|d| d.family == family).collect();
  if pool.is_empty() {
    return None;
  }
  let pick = Rng(seed ^ 0x004D_4F42_494C_4531).below(pool.len() as u64) as usize;
  Some(pool[pick].clone())
}

/// SplitMix64, like the desktop generator: a seed reproduces its persona.
struct Rng(u64);

impl Rng {
  fn next(&mut self) -> u64 {
    self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
    let mut z = self.0;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
  }

  fn below(&mut self, n: u64) -> u64 {
    if n == 0 {
      0
    } else {
      self.next() % n
    }
  }

  fn weighted<T: Copy>(&mut self, items: &[(T, u64)]) -> T {
    let total: u64 = items.iter().map(|(_, w)| w).sum();
    let mut roll = self.below(total.max(1));
    for (item, weight) in items {
      if roll < *weight {
        return *item;
      }
      roll -= weight;
    }
    items[items.len() - 1].0
  }
}

/// Major version of a Chromium version string (`156.0.8078.79` -> 156).
pub fn chrome_major(version: &str) -> u32 {
  version
    .trim_start_matches('v')
    .split('.')
    .next()
    .and_then(|m| m.parse().ok())
    .unwrap_or(0)
}

/// The reduced Android user agent Chrome sends since M110: the OS version and
/// model are frozen (`Android 10; K`) and only live in Client Hints.
pub fn android_user_agent(major: u32) -> String {
  format!(
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{major}.0.0.0 Mobile Safari/537.36"
  )
}

pub fn safari_user_agent(ios: &str, version: &str) -> String {
  format!(
    "Mozilla/5.0 (iPhone; CPU iPhone OS {ios} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/{version} Mobile/15E148 Safari/604.1"
  )
}

fn preset_key(os: HostOs) -> &'static str {
  match os {
    HostOs::Windows => "windows",
    HostOs::Macos => "macos",
    HostOs::Linux => "linux",
  }
}

/// Fonts of `wanted` the host can really render; a listed font the host
/// lacks would measure as the fallback and give the list away.
fn host_fonts(wanted: &[Value], os: HostOs) -> Vec<Value> {
  let presets: Value = serde_json::from_str(PRESETS).unwrap_or(Value::Null);
  let installed = presets[preset_key(os)]["fonts"]
    .as_array()
    .cloned()
    .unwrap_or_default();
  wanted
    .iter()
    .filter(|f| installed.contains(f))
    .cloned()
    .collect()
}

/// A fingerprint for `device`. The seed drives the noise and every random
/// choice; claims never exceed what `host` has. `chrome_major` is the engine's
/// own version (0 = the catalog's fallback).
pub fn generate(seed: u64, device: &Device, host: &Host, chrome_major: u32) -> Value {
  let catalog = catalog();
  let mut rng = Rng(seed ^ 0x004D_4F42_494C_4500);
  let host_gb = u64::from(approximated_device_memory_gb(host.memory_mib));
  let cpus = |wanted: u64| wanted.clamp(1, u64::from(host.logical_cpus.max(1)));
  // Chrome on Android caps deviceMemory at 8.
  let memory = |wanted: u64| {
    let cap = wanted.min(host_gb.min(8));
    [2u64, 4, 8]
      .into_iter()
      .filter(|g| *g <= cap)
      .max()
      .unwrap_or(2)
  };
  let screen = json!({
    "width": device.width,
    "height": device.height,
    "availLeft": 0,
    "availTop": 0,
    "availWidth": device.width,
    "availHeight": device.height,
    "colorDepth": 24,
    "isExtended": false,
  });
  let noise = json!({ "canvas": true, "audio": true, "clientRects": false, "textMetrics": true });
  let battery = json!({ "charging": true, "level": 1, "chargingTime": 0, "dischargingTime": -1 });
  let disk = rng.weighted(&[
    ("128035676160", 45),
    ("256060514304", 45),
    ("512110190592", 10),
  ]);
  let entry = &device.entry;

  match device.family {
    Family::Android => {
      let android = &catalog["android"];
      let major = if chrome_major > 0 {
        chrome_major
      } else {
        android["chromeMajorFallback"].as_u64().unwrap_or(156) as u32
      };
      let versions: Vec<&str> = android["platformVersions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
      let platform_version = match versions.as_slice() {
        [] => entry["androidVersion"].as_str().unwrap_or("15.0.0"),
        list => {
          // Newer releases dominate: weights 1, 3, 6, ...
          let weighted: Vec<(&str, u64)> = list
            .iter()
            .enumerate()
            .map(|(i, v)| (*v, (i as u64 + 1) * (i as u64 + 2) / 2))
            .collect();
          rng.weighted(&weighted)
        }
      };
      json!({
        "seed": seed.to_string(),
        "userAgent": android_user_agent(major),
        "uaData": {
          "brand": "Google Chrome",
          "platform": "Android",
          "platformVersion": platform_version,
          "architecture": "",
          "bitness": "",
          "model": entry["model"].as_str().unwrap_or(""),
          "mobile": true,
          "wow64": false,
          "formFactors": ["Mobile"],
        },
        "navigator": {
          "platform": Family::Android.platform(),
          "hardwareConcurrency": cpus(entry["hardwareConcurrency"].as_u64().unwrap_or(8)),
          "deviceMemory": memory(entry["deviceMemory"].as_u64().unwrap_or(8)),
          "maxTouchPoints": 5,
          "hideWebdriver": true,
        },
        "screen": screen,
        "webgl": entry["webgl"].clone(),
        "webgpu": entry["webgpu"].clone(),
        "noise": noise,
        // Android ships Roboto/Noto, which the host lacks; listing nothing keeps
        // font probes from finding the host's desktop fonts.
        "fonts": [],
        "speechVoices": android["voices"].clone(),
        "battery": battery,
        "keyboardLayout": "us",
        "diskSizeBytes": disk,
      })
    }
    Family::Iphone => {
      let iphone = &catalog["iphone"];
      let safari = &catalog["safari"];
      let wanted = iphone["fonts"].as_array().cloned().unwrap_or_default();
      json!({
        "seed": seed.to_string(),
        "userAgent": safari_user_agent(
          safari["ios"].as_str().unwrap_or("18_6"),
          safari["version"].as_str().unwrap_or("26.0"),
        ),
        "navigator": {
          "platform": Family::Iphone.platform(),
          "vendor": iphone["vendor"].as_str().unwrap_or("Apple Computer, Inc."),
          "hardwareConcurrency": cpus(4),
          "deviceMemory": memory(4),
          "maxTouchPoints": 5,
          "hideWebdriver": true,
        },
        "screen": screen,
        "webgl": { "vendor": "Apple Inc.", "renderer": "Apple GPU" },
        "webgpu": { "vendor": "apple", "architecture": "common-3" },
        "noise": noise,
        "fonts": host_fonts(&wanted, host.os),
        "speechVoices": iphone["voices"].clone(),
        "battery": battery,
        "keyboardLayout": "us",
        "diskSizeBytes": disk,
      })
    }
  }
}

fn platform_of(fingerprint: &Value) -> Option<&str> {
  fingerprint.get("navigator")?.get("platform")?.as_str()
}

/// Whether a fingerprint describes a phone.
pub fn is_mobile(fingerprint: &Value) -> bool {
  fingerprint
    .get("uaData")
    .and_then(|ua| ua.get("mobile"))
    .and_then(Value::as_bool)
    .unwrap_or(false)
    || matches!(
      platform_of(fingerprint),
      Some("iPhone" | "Linux armv81" | "Linux aarch64")
    )
    || fingerprint
      .get("userAgent")
      .and_then(Value::as_str)
      .is_some_and(|ua| ua.contains(" Mobile"))
}

/// Whether a stored fingerprint still describes the device a profile wants:
/// a desktop for `None`, else the same family and screen.
pub fn fits(fingerprint: &Value, device: Option<&Device>) -> bool {
  let Some(device) = device else {
    return !is_mobile(fingerprint);
  };
  let size = |key: &str| {
    fingerprint
      .get("screen")
      .and_then(|s| s.get(key))
      .and_then(Value::as_u64)
  };
  platform_of(fingerprint) == Some(device.family.platform())
    && size("width") == Some(u64::from(device.width))
    && size("height") == Some(u64::from(device.height))
}

/// Keeps an Android persona's `Chrome/NNN` on the engine's own major, so the
/// user agent never disagrees with the JavaScript features a page can probe.
pub fn sync_chrome_version(fingerprint: &mut Value, major: u32) {
  if major == 0 {
    return;
  }
  let Some(ua) = fingerprint.get("userAgent").and_then(Value::as_str) else {
    return;
  };
  if !ua.contains("Android") {
    return;
  }
  let Some(start) = ua.find("Chrome/").map(|i| i + "Chrome/".len()) else {
    return;
  };
  let end = ua[start..]
    .find(|c: char| !c.is_ascii_digit())
    .map_or(ua.len(), |i| start + i);
  let synced = format!("{}{}{}", &ua[..start], major, &ua[end..]);
  fingerprint["userAgent"] = Value::String(synced);
}

/// Outer window size that fits the device viewport plus the browser frame,
/// within a 1080p screen.
pub fn window_size(device: &Device) -> (u32, u32) {
  (device.width.max(500) + 16, device.height + 100)
}

/// What the browser process is told to be, per target.
#[derive(Clone, Debug, PartialEq)]
pub struct Emulation {
  pub width: u32,
  pub height: u32,
  pub scale: f64,
  /// Safari: the user agent every frame and worker gets, with no Client Hints.
  pub safari_user_agent: Option<String>,
}

pub fn emulation(device: &Device, fingerprint: &Value) -> Emulation {
  let safari_user_agent = match device.family {
    Family::Iphone => fingerprint
      .get("userAgent")
      .and_then(Value::as_str)
      .map(str::to_string),
    Family::Android => None,
  };
  Emulation {
    width: device.width,
    height: device.height,
    scale: device.scale,
    safari_user_agent,
  }
}

/// The DevTools commands that turn a freshly attached target of `kind` into
/// the device, ending with the one that lets it run.
pub fn commands_for(kind: &str, emulation: &Emulation) -> Vec<(&'static str, Value)> {
  let mut out = Vec::new();
  match kind {
    "page" | "iframe" => {
      if kind == "page" {
        out.push((
          "Emulation.setDeviceMetricsOverride",
          json!({
            "width": emulation.width,
            "height": emulation.height,
            "deviceScaleFactor": emulation.scale,
            "mobile": true,
            "screenWidth": emulation.width,
            "screenHeight": emulation.height,
            "screenOrientation": { "type": "portraitPrimary", "angle": 0 },
          }),
        ));
      }
      out.push((
        "Emulation.setTouchEmulationEnabled",
        json!({ "enabled": true, "maxTouchPoints": 5 }),
      ));
      out.push((
        "Emulation.setEmitTouchEventsForMouse",
        json!({ "enabled": true, "configuration": "mobile" }),
      ));
      if let Some(ua) = &emulation.safari_user_agent {
        out.push((
          "Emulation.setUserAgentOverride",
          json!({ "userAgent": ua, "platform": Family::Iphone.platform() }),
        ));
      }
      // Out-of-process frames and dedicated workers get the same treatment.
      out.push((
        "Target.setAutoAttach",
        json!({ "autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true }),
      ));
    }
    "worker" | "shared_worker" | "service_worker" => {
      if let Some(ua) = &emulation.safari_user_agent {
        out.push((
          "Network.setUserAgentOverride",
          json!({ "userAgent": ua, "platform": Family::Iphone.platform() }),
        ));
      }
    }
    _ => {}
  }
  out.push(("Runtime.runIfWaitingForDebugger", json!({})));
  out
}

fn is_web(url: &str) -> bool {
  url.starts_with("http://") || url.starts_with("https://")
}

/// Holds the browser in the device for as long as it runs: every page,
/// frame and worker is paused at birth, switched over, then released.
/// Start pages are opened here, after the switch, so even the first request
/// leaves as the phone.
pub async fn keep_emulating(port: u16, emulation: Emulation, urls: Vec<String>) {
  match drive(port, &emulation, urls).await {
    Ok(()) => log::info!("Walnut mobile emulation ended with the browser"),
    Err(e) => log::warn!("Walnut mobile emulation stopped: {e}"),
  }
}

async fn browser_socket(port: u16) -> Result<String, String> {
  let client = reqwest::Client::new();
  for _ in 0..60 {
    let answer = client
      .get(format!("http://127.0.0.1:{port}/json/version"))
      .timeout(Duration::from_secs(2))
      .send()
      .await;
    if let Ok(response) = answer {
      if let Ok(version) = response.json::<Value>().await {
        if let Some(url) = version["webSocketDebuggerUrl"].as_str() {
          return Ok(url.to_string());
        }
      }
    }
    tokio::time::sleep(Duration::from_millis(250)).await;
  }
  Err("the DevTools endpoint never answered".to_string())
}

fn frame(id: &mut u64, session: Option<&str>, method: &str, params: Value) -> String {
  *id += 1;
  let mut message = json!({ "id": *id, "method": method, "params": params });
  if let Some(session) = session {
    message["sessionId"] = json!(session);
  }
  message.to_string()
}

async fn drive(port: u16, emulation: &Emulation, urls: Vec<String>) -> Result<(), String> {
  use futures_util::{SinkExt, StreamExt};
  use tokio_tungstenite::tungstenite::Message;

  let url = browser_socket(port).await?;
  let (mut ws, _) = tokio_tungstenite::connect_async(url.as_str())
    .await
    .map_err(|e| e.to_string())?;
  let mut id = 0u64;
  let attach = json!({ "autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true });
  ws.send(Message::Text(
    frame(&mut id, None, "Target.setAutoAttach", attach).into(),
  ))
  .await
  .map_err(|e| e.to_string())?;

  let mut urls: std::collections::VecDeque<String> = urls.into();
  let mut first_page = true;
  while let Some(message) = ws.next().await {
    let text = match message {
      Ok(Message::Text(text)) => text,
      Ok(Message::Close(_)) => break,
      Ok(_) => continue,
      Err(e) => return Err(e.to_string()),
    };
    let Ok(event) = serde_json::from_str::<Value>(text.as_str()) else {
      continue;
    };
    if event["method"] != "Target.attachedToTarget" {
      continue;
    }
    let params = &event["params"];
    let Some(session) = params["sessionId"].as_str() else {
      continue;
    };
    let kind = params["targetInfo"]["type"].as_str().unwrap_or("");
    let target_url = params["targetInfo"]["url"].as_str().unwrap_or("");
    let waiting = params["waitingForDebugger"].as_bool().unwrap_or(false);

    let mut out = Vec::new();
    for (method, p) in commands_for(kind, emulation) {
      out.push(frame(&mut id, Some(session), method, p));
    }
    if kind == "page" {
      if first_page && !urls.is_empty() {
        first_page = false;
        // The window's own first tab takes the first start page unless it is
        // a restored site; the rest open as new tabs, paused at birth too.
        if !is_web(target_url) {
          if let Some(first) = urls.pop_front() {
            out.push(frame(
              &mut id,
              Some(session),
              "Page.navigate",
              json!({ "url": first }),
            ));
          }
        } else if !waiting {
          out.push(frame(&mut id, Some(session), "Page.reload", json!({})));
        }
        for url in urls.drain(..) {
          out.push(frame(
            &mut id,
            None,
            "Target.createTarget",
            json!({ "url": url }),
          ));
        }
      } else {
        first_page = false;
        // A tab that loaded before the switch (session restore) loads again.
        if !waiting && is_web(target_url) {
          out.push(frame(&mut id, Some(session), "Page.reload", json!({})));
        }
      }
    }
    for text in out {
      ws.send(Message::Text(text.into()))
        .await
        .map_err(|e| e.to_string())?;
    }
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::walnut::fingerprint;

  fn host() -> Host {
    Host {
      os: HostOs::Windows,
      logical_cpus: 16,
      memory_mib: 32 * 1024,
    }
  }

  #[test]
  fn the_catalog_has_both_families() {
    let all = devices();
    assert!(all.iter().any(|d| d.family == Family::Android));
    assert!(all.iter().any(|d| d.family == Family::Iphone));
    let mut ids: Vec<&str> = all.iter().map(|d| d.id.as_str()).collect();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), all.len(), "device ids are unique");
  }

  #[test]
  fn every_device_generates_a_valid_fingerprint() {
    for device in devices() {
      for seed in [1u64, 42, 0xDEAD_BEEF] {
        let fp = generate(seed, &device, &host(), 156);
        let text = fp.to_string();
        fingerprint::validate(&text).unwrap_or_else(|e| panic!("{} seed {seed}: {e}", device.id));
        assert!(is_mobile(&fp), "{}", device.id);
        assert!(fits(&fp, Some(&device)), "{}", device.id);
        assert!(!fits(&fp, None), "{}", device.id);
      }
    }
  }

  #[test]
  fn generated_phones_pass_their_own_audit() {
    for device in devices() {
      let fp = generate(7, &device, &host(), 156);
      let warnings: Vec<_> = fingerprint::audit(&fp, &host())
        .into_iter()
        .filter(|f| f.severity == "warning")
        .collect();
      assert!(warnings.is_empty(), "{}: {warnings:?}", device.id);
    }
  }

  #[test]
  fn android_and_iphone_tell_the_right_story() {
    let pixel = resolve("pixel-8", 1).unwrap();
    let fp = generate(1, &pixel, &host(), 156);
    assert_eq!(fp["userAgent"], android_user_agent(156));
    assert_eq!(fp["uaData"]["mobile"], true);
    assert_eq!(fp["uaData"]["model"], "Pixel 8");
    assert_eq!(fp["navigator"]["platform"], "Linux armv81");
    assert!(fp["navigator"].get("vendor").is_none());

    let iphone = resolve("iphone-16-pro", 1).unwrap();
    let fp = generate(1, &iphone, &host(), 156);
    let ua = fp["userAgent"].as_str().unwrap();
    assert!(
      ua.contains("iPhone OS") && ua.contains("Safari/604.1"),
      "{ua}"
    );
    assert!(fp.get("uaData").is_none(), "Safari sends no Client Hints");
    assert_eq!(fp["navigator"]["vendor"], "Apple Computer, Inc.");
    assert_eq!(fp["screen"]["width"], 402);
    for font in fp["fonts"].as_array().unwrap() {
      assert_ne!(font, "Helvetica", "no font the Windows host lacks");
    }
  }

  #[test]
  fn claims_never_exceed_the_host() {
    let small = Host {
      os: HostOs::Linux,
      logical_cpus: 2,
      memory_mib: 4 * 1024,
    };
    for device in devices() {
      let fp = generate(3, &device, &small, 156);
      assert!(fp["navigator"]["hardwareConcurrency"].as_u64().unwrap() <= 2);
      assert!(fp["navigator"]["deviceMemory"].as_u64().unwrap() <= 4);
    }
  }

  #[test]
  fn families_draw_and_pin_a_model() {
    for seed in 0..32u64 {
      let a = resolve("android", seed).unwrap();
      assert_eq!(a.family, Family::Android);
      assert_eq!(resolve("android", seed), Some(a));
      assert_eq!(resolve("iphone", seed).unwrap().family, Family::Iphone);
    }
    let drawn: std::collections::HashSet<String> = (0..64u64)
      .map(|s| resolve("iphone", s).unwrap().id)
      .collect();
    assert!(drawn.len() > 1, "the family is not a single model");
    assert!(resolve("nokia-3310", 1).is_none());
    assert!(is_valid_choice("iphone") && is_valid_choice("galaxy-s24"));
    assert!(!is_valid_choice("desktop"));
  }

  #[test]
  fn a_desktop_fingerprint_does_not_fit_a_phone() {
    let desktop = fingerprint::generate(5, &host(), None);
    assert!(fits(&desktop, None));
    let iphone = resolve("iphone-15", 1).unwrap();
    assert!(!fits(&desktop, Some(&iphone)));
    let pixel = resolve("pixel-7", 1).unwrap();
    let fp = generate(1, &pixel, &host(), 156);
    assert!(!fits(&fp, Some(&iphone)), "another family");
  }

  #[test]
  fn the_android_version_follows_the_engine() {
    let pixel = resolve("pixel-7", 1).unwrap();
    let mut fp = generate(1, &pixel, &host(), 150);
    sync_chrome_version(&mut fp, chrome_major("156.0.8078.79"));
    assert_eq!(fp["userAgent"], android_user_agent(156));
    let iphone = resolve("iphone-15", 1).unwrap();
    let mut fp = generate(1, &iphone, &host(), 156);
    let before = fp["userAgent"].clone();
    sync_chrome_version(&mut fp, 157);
    assert_eq!(fp["userAgent"], before, "Safari has no Chrome version");
    assert_eq!(chrome_major("garbage"), 0);
  }

  #[test]
  fn windows_fit_a_1080p_screen() {
    for device in devices() {
      let (w, h) = window_size(&device);
      assert!(w >= device.width && w <= 1920, "{}", device.id);
      assert!(h > device.height && h <= 1032, "{}", device.id);
    }
  }

  #[test]
  fn every_target_is_switched_before_it_runs() {
    let iphone = resolve("iphone-15", 1).unwrap();
    let e = emulation(&iphone, &generate(1, &iphone, &host(), 156));
    let page = commands_for("page", &e);
    let methods: Vec<&str> = page.iter().map(|(m, _)| *m).collect();
    assert_eq!(methods.last(), Some(&"Runtime.runIfWaitingForDebugger"));
    assert!(methods.contains(&"Emulation.setUserAgentOverride"));
    assert!(!methods.iter().any(|m| m.starts_with("Runtime.enable")));
    let metrics = &page[0].1;
    assert_eq!(metrics["mobile"], true);
    assert_eq!(metrics["width"], 393);
    assert_eq!(metrics["deviceScaleFactor"], 3.0);
    let worker: Vec<&str> = commands_for("service_worker", &e)
      .iter()
      .map(|(m, _)| *m)
      .collect();
    assert_eq!(
      worker,
      [
        "Network.setUserAgentOverride",
        "Runtime.runIfWaitingForDebugger"
      ]
    );

    let pixel = resolve("pixel-8", 1).unwrap();
    let e = emulation(&pixel, &generate(1, &pixel, &host(), 156));
    assert!(
      e.safari_user_agent.is_none(),
      "the engine already speaks Android"
    );
    let page: Vec<&str> = commands_for("page", &e).iter().map(|(m, _)| *m).collect();
    assert!(!page.contains(&"Emulation.setUserAgentOverride"));
    assert_eq!(
      commands_for("browser", &e),
      [("Runtime.runIfWaitingForDebugger", json!({}))]
    );
  }

  #[test]
  fn frames_carry_their_session() {
    let mut id = 0;
    let a: Value =
      serde_json::from_str(&frame(&mut id, Some("S1"), "Page.reload", json!({}))).unwrap();
    let b: Value = serde_json::from_str(&frame(
      &mut id,
      None,
      "Target.createTarget",
      json!({"url": "https://example.com"}),
    ))
    .unwrap();
    assert_eq!((a["id"].as_u64(), b["id"].as_u64()), (Some(1), Some(2)));
    assert_eq!(a["sessionId"], "S1");
    assert!(b.get("sessionId").is_none());
  }
}
