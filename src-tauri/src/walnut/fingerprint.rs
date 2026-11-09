//! The fingerprint file Walnut reads at startup (`--walnut-fingerprint`). Its
//! format is `engines/walnut/fingerprint/schema.json`.
//!
//! Generation is bound to the host on purpose. The engine renders with the
//! host's GPU, fonts and OS, so the generator only varies what differs between
//! two real machines of the same kind (noise seed, CPU count, memory, disk,
//! battery) and leaves the screen, GPU strings, platform version and the
//! engine's own version to the engine, which then reports the real values.
//! Claims never exceed the host: a page can measure CPU and memory, not the
//! absence of a core.

use serde_json::{json, Map, Value};

const SCHEMA: &str = include_str!("../../../engines/walnut/fingerprint/schema.json");
const PRESETS: &str = include_str!("../../../engines/walnut/fingerprint/presets.json");
/// Real desktop Chrome machines (cores x memory, screens, GPUs) with the
/// share of each; see `engines/walnut/fingerprint/real-catalog.json`.
const CATALOG: &str = include_str!("../../../engines/walnut/fingerprint/real-catalog.json");

/// Largest fingerprint file accepted. The engine reads up to 4 MiB.
pub const MAX_FINGERPRINT_BYTES: usize = 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HostOs {
  Windows,
  Macos,
  Linux,
}

impl HostOs {
  pub fn current() -> Self {
    if cfg!(target_os = "windows") {
      HostOs::Windows
    } else if cfg!(target_os = "macos") {
      HostOs::Macos
    } else {
      HostOs::Linux
    }
  }

  fn preset_key(self) -> &'static str {
    match self {
      HostOs::Windows => "windows",
      HostOs::Macos => "macos",
      HostOs::Linux => "linux",
    }
  }
}

/// What the generator needs to know about the machine.
#[derive(Clone, Debug)]
pub struct Host {
  pub os: HostOs,
  /// Logical processors, as `navigator.hardwareConcurrency` reports them.
  pub logical_cpus: u32,
  /// Physical memory in MiB.
  pub memory_mib: u64,
}

/// SplitMix64: a seed reproduces its fingerprint (tests, bug reports).
struct Rng(u64);

impl Rng {
  fn next(&mut self) -> u64 {
    self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
    let mut z = self.0;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
  }

  /// One of `items`, each weighted by its second field.
  fn weighted<T: Copy>(&mut self, items: &[(T, u32)]) -> T {
    let total: u64 = items.iter().map(|(_, w)| u64::from(*w)).sum();
    let mut roll = self.next() % total.max(1);
    for (item, weight) in items {
      if roll < u64::from(*weight) {
        return *item;
      }
      roll -= u64::from(*weight);
    }
    items[items.len() - 1].0
  }
}

/// `navigator.deviceMemory` as Chromium 156 computes it on desktop: the
/// nearest power of two of the physical memory, clamped to 2..=32 GiB.
pub fn approximated_device_memory_gb(memory_mib: u64) -> u32 {
  if memory_mib == 0 {
    return 8;
  }
  let power = 63 - memory_mib.leading_zeros();
  let lower = 1u64 << power;
  let upper = lower << 1;
  let nearest = if memory_mib - lower <= upper - memory_mib {
    lower
  } else {
    upper
  };
  let gb = (nearest / 1024).clamp(2, 32);
  gb as u32
}

/// A claim of the same class as the host: 16 and 32 GiB machines get a 4 GiB
/// V8 heap limit and smaller ones 2 GiB, so staying in the class keeps
/// `performance.memory.jsHeapSizeLimit` (reported for real) consistent.
fn memory_class_matches(claim_gb: u32, host_gb: u32) -> bool {
  (claim_gb >= 16) == (host_gb >= 16)
}

fn pick_memory(rng: &mut Rng, host_gb: u32) -> u32 {
  let class: &[u32] = if host_gb >= 16 { &[16, 32] } else { &[4, 8] };
  let options: Vec<(u32, u32)> = class
    .iter()
    .copied()
    .filter(|gb| *gb <= host_gb)
    .map(|gb| (gb, if gb == host_gb { 3 } else { 2 }))
    .collect();
  if options.is_empty() {
    host_gb
  } else {
    rng.weighted(&options)
  }
}

/// One of the three largest common core counts the host can back.
fn pick_cpus(rng: &mut Rng, host_cpus: u32) -> u32 {
  const COMMON: [u32; 12] = [2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 28, 32];
  let mut fitting: Vec<u32> = COMMON.iter().copied().filter(|n| *n <= host_cpus).collect();
  if fitting.is_empty() {
    return host_cpus.max(1);
  }
  fitting.reverse();
  let weights = [5, 3, 2];
  let options: Vec<(u32, u32)> = fitting.into_iter().zip(weights).collect();
  rng.weighted(&options)
}

/// The (cores, memory GiB) pairs real machines of `os` report, with their
/// share, that this host can back: never more cores or memory than the host
/// has, and in the host's memory class. Drawing the pair (not each number on
/// its own) keeps the combination as common as it is in the wild: 8 cores
/// with 16 GiB is everywhere, 4 cores with 32 GiB is not.
fn real_hardware_pairs(os: HostOs, host_cpus: u32, host_gb: u32) -> Vec<((u32, u32), u32)> {
  let catalog: Value = serde_json::from_str(CATALOG).unwrap_or(Value::Null);
  catalog[os.preset_key()]["coresMemory"]
    .as_array()
    .map(|list| {
      list
        .iter()
        .filter_map(|e| {
          let cores = u32::try_from(e["cores"].as_u64()?).ok()?;
          let memory = u32::try_from(e["memory"].as_u64()?).ok()?;
          let weight = u32::try_from(e["weight"].as_u64()?).ok()?;
          let fits = cores <= host_cpus
            && memory <= host_gb
            && memory_class_matches(memory, host_gb)
            && weight > 0;
          fits.then_some(((cores, memory), weight))
        })
        .collect()
    })
    .unwrap_or_default()
}

/// Cores and memory for a new fingerprint: a real pair when the host can
/// back one, else the nearest classes below the host.
fn pick_hardware(rng: &mut Rng, host: &Host) -> (u32, u32) {
  let host_gb = approximated_device_memory_gb(host.memory_mib);
  let pairs = real_hardware_pairs(host.os, host.logical_cpus, host_gb);
  if pairs.is_empty() {
    return (pick_cpus(rng, host.logical_cpus), pick_memory(rng, host_gb));
  }
  rng.weighted(&pairs)
}

/// Total size of a typical system disk; Chromium derives the storage quota
/// from it.
fn pick_disk(rng: &mut Rng) -> u64 {
  rng.weighted(&[
    (255_550_554_112u64, 25),
    (511_101_108_224, 40),
    (1_000_186_310_656, 30),
    (2_000_381_014_016, 5),
  ])
}

fn presets(os: HostOs) -> (Value, Value) {
  let presets: Value = serde_json::from_str(PRESETS).unwrap_or(Value::Null);
  let entry = &presets[os.preset_key()];
  (entry["fonts"].clone(), entry["speechVoices"].clone())
}

/// A new fingerprint for `host`. `seed` drives everything, so the same seed
/// on the same host gives the same file.
pub fn generate(seed: u64, host: &Host, timezone: Option<&str>) -> Value {
  let mut rng = Rng(seed ^ 0x0057_414C_4E55_5400);
  let (cpus, memory) = pick_hardware(&mut rng, host);
  let disk = pick_disk(&mut rng);
  let (fonts, voices) = presets(host.os);

  let mut fingerprint = json!({
    "seed": seed.to_string(),
    "uaData": { "brand": "Google Chrome" },
    "navigator": {
      "hardwareConcurrency": cpus,
      "deviceMemory": memory,
      "hideWebdriver": true
    },
    "noise": {
      "canvas": true,
      "audio": true,
      "clientRects": false,
      "textMetrics": true
    },
    // Plugged in and full, the one battery state that is both common and
    // stable. Real values would tie profiles running side by side together.
    "battery": {
      "charging": true,
      "level": 1,
      "chargingTime": 0,
      "dischargingTime": -1
    },
    "keyboardLayout": "us",
    "diskSizeBytes": disk.to_string()
  });
  if fonts.is_array() {
    fingerprint["fonts"] = fonts;
  }
  if voices.is_array() {
    fingerprint["speechVoices"] = voices;
  }
  if let Some(timezone) = timezone.filter(|tz| is_valid_timezone(tz)) {
    fingerprint["timezone"] = json!(timezone);
  }
  fingerprint
}

/// A seed for a new fingerprint.
pub fn new_seed() -> u64 {
  rand::random::<u64>()
}

/// Sets the time zone, or removes it so the engine reports the host's.
pub fn set_timezone(fingerprint: &mut Value, timezone: Option<&str>) {
  let Some(object) = fingerprint.as_object_mut() else {
    return;
  };
  match timezone.filter(|tz| is_valid_timezone(tz)) {
    Some(timezone) => {
      object.insert("timezone".into(), json!(timezone));
    }
    None => {
      object.remove("timezone");
    }
  }
}

/// The emulated screen, for headless launches whose real one is 800x600.
pub fn set_screen(fingerprint: &mut Value, width: u32, height: u32, taskbar: u32) {
  if let Some(object) = fingerprint.as_object_mut() {
    object.insert(
      "screen".into(),
      json!({
        "width": width,
        "height": height,
        "availLeft": 0,
        "availTop": 0,
        "availWidth": width,
        "availHeight": height.saturating_sub(taskbar),
        "colorDepth": 24,
        "isExtended": false
      }),
    );
  }
}

pub fn is_valid_timezone(timezone: &str) -> bool {
  timezone.parse::<chrono_tz::Tz>().is_ok()
}

/// Parses and checks a fingerprint against the schema. The engine starts
/// without spoofing when it can't use the file, so anything it would refuse
/// is refused here, before the launch.
pub fn validate(json_text: &str) -> Result<Value, String> {
  if json_text.len() > MAX_FINGERPRINT_BYTES {
    return Err(format!(
      "fingerprint is larger than {MAX_FINGERPRINT_BYTES} bytes"
    ));
  }
  let value: Value =
    serde_json::from_str(json_text).map_err(|e| format!("fingerprint is not JSON: {e}"))?;
  let schema: Value =
    serde_json::from_str(SCHEMA).map_err(|e| format!("bundled schema is broken: {e}"))?;
  let mut errors = Vec::new();
  check(&value, &schema, "$", &mut errors);
  if let Some(timezone) = value.get("timezone").and_then(Value::as_str) {
    if !is_valid_timezone(timezone) {
      errors.push(format!("$.timezone: unknown time zone {timezone:?}"));
    }
  }
  if let Some(screen) = value.get("screen") {
    let n = |key: &str| screen.get(key).and_then(Value::as_i64);
    if let (Some(w), Some(aw)) = (n("width"), n("availWidth")) {
      if aw > w {
        errors.push("$.screen: availWidth is larger than width".into());
      }
    }
    if let (Some(h), Some(ah)) = (n("height"), n("availHeight")) {
      if ah > h {
        errors.push("$.screen: availHeight is larger than height".into());
      }
    }
  }
  if errors.is_empty() {
    Ok(value)
  } else {
    Err(errors.join("; "))
  }
}

fn type_matches(value: &Value, name: &str) -> bool {
  match name {
    "string" => value.is_string(),
    "integer" => value.is_i64() || value.is_u64(),
    "number" => value.is_number(),
    "boolean" => value.is_boolean(),
    "object" => value.is_object(),
    "array" => value.is_array(),
    "null" => value.is_null(),
    _ => false,
  }
}

fn same_value(a: &Value, b: &Value) -> bool {
  match (a.as_f64(), b.as_f64()) {
    (Some(x), Some(y)) if a.is_number() && b.is_number() => x == y,
    _ => a == b,
  }
}

/// The JSON Schema subset `schema.json` uses (the same one
/// `tools/validate_profile.py` implements).
fn check(value: &Value, schema: &Value, path: &str, errors: &mut Vec<String>) {
  if let Some(types) = schema.get("type") {
    let names: Vec<&str> = match types {
      Value::String(name) => vec![name.as_str()],
      Value::Array(names) => names.iter().filter_map(Value::as_str).collect(),
      _ => Vec::new(),
    };
    if !names.iter().any(|name| type_matches(value, name)) {
      errors.push(format!("{path}: expected {}", names.join("/")));
      return;
    }
  }
  if let Some(options) = schema.get("enum").and_then(Value::as_array) {
    if !options.iter().any(|option| same_value(option, value)) {
      errors.push(format!("{path}: {value} is not an allowed value"));
    }
  }
  if let Some(number) = value.as_f64().filter(|_| value.is_number()) {
    if let Some(min) = schema.get("minimum").and_then(Value::as_f64) {
      if number < min {
        errors.push(format!("{path}: {value} is below {min}"));
      }
    }
    if let Some(max) = schema.get("maximum").and_then(Value::as_f64) {
      if number > max {
        errors.push(format!("{path}: {value} is above {max}"));
      }
    }
  }
  if let Some(object) = value.as_object() {
    let empty = Map::new();
    let properties = schema
      .get("properties")
      .and_then(Value::as_object)
      .unwrap_or(&empty);
    if let Some(required) = schema.get("required").and_then(Value::as_array) {
      for key in required.iter().filter_map(Value::as_str) {
        if !object.contains_key(key) {
          errors.push(format!("{path}: missing {key:?}"));
        }
      }
    }
    let closed = schema.get("additionalProperties") == Some(&Value::Bool(false));
    for (key, item) in object {
      match properties.get(key) {
        Some(item_schema) => check(item, item_schema, &format!("{path}.{key}"), errors),
        None if closed => errors.push(format!("{path}: unknown key {key:?}")),
        None => {}
      }
    }
  }
  if let (Some(items), Some(item_schema)) = (value.as_array(), schema.get("items")) {
    for (i, item) in items.iter().enumerate() {
      check(item, item_schema, &format!("{path}[{i}]"), errors);
    }
    if schema.get("uniqueItems") == Some(&Value::Bool(true)) {
      let mut seen = std::collections::HashSet::new();
      if !items.iter().all(|item| seen.insert(item.to_string())) {
        errors.push(format!("{path}: duplicate items"));
      }
    }
  }
}

/// One thing in a fingerprint that a detector could use to tell it from a real
/// browser. `severity` is `warning` (likely detectable) or `info`.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct Finding {
  pub severity: &'static str,
  pub code: &'static str,
  pub path: String,
  pub detail: String,
}

fn finding(
  severity: &'static str,
  code: &'static str,
  path: &str,
  detail: impl Into<String>,
) -> Finding {
  Finding {
    severity,
    code,
    path: path.to_string(),
    detail: detail.into(),
  }
}

/// Resolutions that account for the vast majority of desktop screens.
const COMMON_SCREENS: [(i64, i64); 14] = [
  (1920, 1080),
  (1366, 768),
  (1536, 864),
  (1440, 900),
  (1600, 900),
  (1280, 720),
  (1280, 800),
  (1680, 1050),
  (1920, 1200),
  (2560, 1440),
  (2560, 1600),
  (3440, 1440),
  (3840, 2160),
  (1728, 1117),
];

fn text_at<'a>(root: &'a Value, path: &[&str]) -> Option<&'a str> {
  let mut cur = root;
  for key in path {
    cur = cur.get(*key)?;
  }
  cur.as_str()
}

fn number_at(root: &Value, path: &[&str]) -> Option<f64> {
  let mut cur = root;
  for key in path {
    cur = cur.get(*key)?;
  }
  cur.as_f64()
}

fn major_of(version: &str) -> Option<u32> {
  version.split('.').next()?.parse().ok()
}

fn ua_os(user_agent: &str) -> Option<HostOs> {
  if user_agent.contains("Windows NT") {
    Some(HostOs::Windows)
  } else if user_agent.contains("Macintosh") {
    Some(HostOs::Macos)
  } else if user_agent.contains("X11") && user_agent.contains("Linux") {
    Some(HostOs::Linux)
  } else {
    None
  }
}

/// The audit of a phone persona. The desktop checks (OS, screen sizes, fonts)
/// would all fire on a phone, so this checks the phone's own story.
fn audit_mobile(fingerprint: &Value, host: &Host) -> Vec<Finding> {
  let mut out = Vec::new();
  let text = |path: &[&str]| text_at(fingerprint, path);
  let number = |path: &[&str]| number_at(fingerprint, path);
  let ua = text(&["userAgent"]).unwrap_or("");
  let iphone = ua.contains("iPhone");
  if !ua.contains(" Mobile") {
    out.push(finding(
      "warning",
      "MOBILE_UA",
      "$.userAgent",
      "a phone's user agent says Mobile",
    ));
  }
  let platform = text(&["navigator", "platform"]).unwrap_or("");
  let platform_ok = if iphone {
    platform == "iPhone"
  } else {
    matches!(platform, "Linux armv81" | "Linux aarch64")
  };
  if !platform_ok {
    out.push(finding(
      "warning",
      "PLATFORM_MISMATCH",
      "$.navigator.platform",
      format!("{platform:?} disagrees with the phone in the user agent"),
    ));
  }
  if iphone {
    if fingerprint.get("uaData").is_some() {
      out.push(finding(
        "warning",
        "SAFARI_CLIENT_HINTS",
        "$.uaData",
        "Safari has no navigator.userAgentData and sends no Client Hints",
      ));
    }
    if text(&["navigator", "vendor"]) != Some("Apple Computer, Inc.") {
      out.push(finding(
        "warning",
        "VENDOR_MISMATCH",
        "$.navigator.vendor",
        "Safari reports \"Apple Computer, Inc.\"",
      ));
    }
  } else {
    if text(&["uaData", "platform"]) != Some("Android") {
      out.push(finding(
        "warning",
        "CLIENT_HINTS_PLATFORM",
        "$.uaData.platform",
        "Chrome on Android reports the platform \"Android\"",
      ));
    }
    if fingerprint
      .pointer("/uaData/mobile")
      .and_then(Value::as_bool)
      != Some(true)
    {
      out.push(finding(
        "warning",
        "CLIENT_HINTS_MOBILE",
        "$.uaData.mobile",
        "Chrome on a phone reports mobile: true",
      ));
    }
  }
  if number(&["navigator", "maxTouchPoints"]).unwrap_or(0.0) < 1.0 {
    out.push(finding(
      "warning",
      "NO_TOUCH",
      "$.navigator.maxTouchPoints",
      "phones have a touch screen",
    ));
  }
  if number(&["screen", "width"]).is_some_and(|w| w > 600.0) {
    out.push(finding(
      "warning",
      "MOBILE_SCREEN",
      "$.screen.width",
      "phone screens are under 600 CSS pixels wide",
    ));
  }
  if let Some(cpus) = number(&["navigator", "hardwareConcurrency"]) {
    if cpus > f64::from(host.logical_cpus) {
      out.push(finding(
        "warning",
        "CPU_EXCEEDS_HOST",
        "$.navigator.hardwareConcurrency",
        format!(
          "claims {cpus} cores, this machine has {}",
          host.logical_cpus
        ),
      ));
    }
  }
  if let Some(memory) = number(&["navigator", "deviceMemory"]) {
    if memory > f64::from(approximated_device_memory_gb(host.memory_mib)) {
      out.push(finding(
        "warning",
        "MEMORY_EXCEEDS_HOST",
        "$.navigator.deviceMemory",
        format!("claims {memory} GiB, more than this machine has"),
      ));
    }
  }
  out.push(finding(
    "info",
    "MOBILE_EMULATION",
    "$",
    if iphone {
      "a Safari persona on Chromium: the JavaScript engine is V8, and the GPU and fonts that render are this machine's; a site that probes engine internals can tell"
    } else {
      "an Android persona on desktop Chromium: the GPU and fonts that render are this machine's; deep GPU or font probes can tell"
    },
  ));
  out
}

/// Cross-checks a fingerprint for the inconsistencies detectors look for
/// (CreepJS-style lie detection): claims the host cannot back, an OS story that
/// disagrees between the UA, `navigator.platform`, Client Hints, WebGL, fonts
/// and voices, and values no real device reports. Never fails; it only
/// reports. An empty list means nothing suspicious was found.
pub fn audit(fingerprint: &Value, host: &Host) -> Vec<Finding> {
  if super::mobile::is_mobile(fingerprint) {
    return audit_mobile(fingerprint, host);
  }
  let mut out = Vec::new();
  let text = |path: &[&str]| text_at(fingerprint, path);
  let number = |path: &[&str]| number_at(fingerprint, path);

  // The OS the page is told about vs the OS the engine really runs on.
  let claimed = text(&["userAgent"]).and_then(ua_os);
  if let Some(claimed) = claimed {
    if claimed != host.os {
      out.push(finding(
        "warning",
        "UA_OS_MISMATCH",
        "$.userAgent",
        format!(
          "claims {} but Walnut renders on {}: fonts, GPU and text metrics give it away",
          claimed.preset_key(),
          host.os.preset_key()
        ),
      ));
    }
  }
  let os = claimed.unwrap_or(host.os);
  if let Some(platform) = text(&["navigator", "platform"]) {
    let expected = match os {
      HostOs::Windows => "Win32",
      HostOs::Macos => "MacIntel",
      HostOs::Linux => "Linux x86_64",
    };
    if platform != expected {
      out.push(finding(
        "warning",
        "PLATFORM_MISMATCH",
        "$.navigator.platform",
        format!(
          "{platform:?} does not match the {} user agent (expected {expected:?})",
          os.preset_key()
        ),
      ));
    }
  }
  if let Some(ch) = text(&["uaData", "platform"]) {
    let expected = match os {
      HostOs::Windows => "Windows",
      HostOs::Macos => "macOS",
      HostOs::Linux => "Linux",
    };
    if ch != expected {
      out.push(finding(
        "warning",
        "CLIENT_HINTS_PLATFORM",
        "$.uaData.platform",
        format!("{ch:?} should be {expected:?}"),
      ));
    }
  }
  if let Some(version) = text(&["uaData", "platformVersion"]) {
    let major = major_of(version).unwrap_or(0);
    let plausible = match os {
      HostOs::Windows => major == 10 || (13..=30).contains(&major),
      HostOs::Macos => (10..=30).contains(&major),
      HostOs::Linux => true,
    };
    if !plausible {
      out.push(finding(
        "warning",
        "PLATFORM_VERSION",
        "$.uaData.platformVersion",
        format!("{version:?} is not a version {} reports", os.preset_key()),
      ));
    }
  }
  if let (Some(ua), Some(full)) = (text(&["userAgent"]), text(&["uaData", "fullVersion"])) {
    if let (Some(full_major), Some(ua_major)) = (
      major_of(full),
      ua.split("Chrome/").nth(1).and_then(major_of),
    ) {
      if full_major != ua_major {
        out.push(finding(
          "warning",
          "VERSION_MISMATCH",
          "$.uaData.fullVersion",
          format!("Client Hints say Chrome {full_major}, the user agent says {ua_major}"),
        ));
      }
    }
    if !ua.contains("Chrome/") || !ua.contains(".0.0.0 ") {
      out.push(finding(
        "info",
        "UA_NOT_REDUCED",
        "$.userAgent",
        "Chrome sends the reduced user agent (Chrome/<major>.0.0.0)",
      ));
    }
  }

  // Hardware the host cannot back.
  if let Some(cpus) = number(&["navigator", "hardwareConcurrency"]) {
    if cpus > f64::from(host.logical_cpus) {
      out.push(finding(
        "warning",
        "CPU_EXCEEDS_HOST",
        "$.navigator.hardwareConcurrency",
        format!(
          "claims {cpus} cores, this machine has {}: timing probes show the difference",
          host.logical_cpus
        ),
      ));
    }
    if cpus > 1.0 && cpus % 2.0 != 0.0 {
      out.push(finding(
        "info",
        "CPU_ODD",
        "$.navigator.hardwareConcurrency",
        format!("{cpus} cores is rare on desktops"),
      ));
    }
  }
  if let Some(memory) = number(&["navigator", "deviceMemory"]) {
    if memory > f64::from(approximated_device_memory_gb(host.memory_mib)) {
      out.push(finding(
        "warning",
        "MEMORY_EXCEEDS_HOST",
        "$.navigator.deviceMemory",
        format!(
          "claims {memory} GiB, this machine reports {}",
          approximated_device_memory_gb(host.memory_mib)
        ),
      ));
    }
  }
  if number(&["navigator", "maxTouchPoints"]).is_some_and(|n| n > 0.0) && os == HostOs::Macos {
    out.push(finding(
      "warning",
      "TOUCH_ON_MAC",
      "$.navigator.maxTouchPoints",
      "Macs report 0 touch points",
    ));
  }
  if let Some(disk) = fingerprint.get("diskSizeBytes").and_then(|v| {
    v.as_u64()
      .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
  }) {
    if disk < 100_000_000_000 {
      out.push(finding(
        "info",
        "SMALL_DISK",
        "$.diskSizeBytes",
        "under 100 GB is unusual for a desktop",
      ));
    }
  }

  // Graphics.
  if let Some(renderer) = text(&["webgl", "renderer"]) {
    let lower = renderer.to_ascii_lowercase();
    let story = if lower.contains("direct3d") {
      Some(HostOs::Windows)
    } else if lower.contains("apple") || lower.contains("metal") {
      Some(HostOs::Macos)
    } else if lower.contains("mesa") || lower.contains("opengl") {
      Some(HostOs::Linux)
    } else {
      None
    };
    if story.is_some_and(|s| s != os) {
      out.push(finding(
        "warning",
        "WEBGL_OS",
        "$.webgl.renderer",
        format!("renderer string does not belong to {}", os.preset_key()),
      ));
    }
    if lower.contains("swiftshader") || lower.contains("llvmpipe") {
      out.push(finding(
        "warning",
        "WEBGL_SOFTWARE",
        "$.webgl.renderer",
        "software renderer: real desktops have a GPU",
      ));
    }
  }
  if let Some(screen) = fingerprint.get("screen") {
    let n = |key: &str| screen.get(key).and_then(Value::as_i64);
    if let (Some(w), Some(h)) = (n("width"), n("height")) {
      if w < h {
        out.push(finding(
          "warning",
          "SCREEN_PORTRAIT",
          "$.screen",
          "portrait desktop screens are very rare",
        ));
      }
      if !COMMON_SCREENS.contains(&(w, h)) {
        out.push(finding(
          "info",
          "SCREEN_UNCOMMON",
          "$.screen",
          format!("{w}x{h} is not among the common desktop resolutions"),
        ));
      }
      if let Some(ah) = n("availHeight") {
        if os == HostOs::Windows && ah == h {
          out.push(finding(
            "info",
            "NO_TASKBAR",
            "$.screen.availHeight",
            "Windows normally reserves space for the taskbar",
          ));
        }
        if h - ah > 200 {
          out.push(finding(
            "warning",
            "TASKBAR_TOO_BIG",
            "$.screen.availHeight",
            format!(
              "{} px reserved is more than any taskbar or menu bar",
              h - ah
            ),
          ));
        }
      }
    }
    if let Some(depth) = n("colorDepth") {
      if depth != 24 && depth != 30 {
        out.push(finding(
          "warning",
          "COLOR_DEPTH",
          "$.screen.colorDepth",
          format!("{depth}-bit colour: desktop Chrome reports 24"),
        ));
      }
    }
  }

  // Fonts and voices belong to an OS.
  let families: Vec<&str> = fingerprint
    .get("fonts")
    .and_then(Value::as_array)
    .map(|a| a.iter().filter_map(Value::as_str).collect())
    .unwrap_or_default();
  if !families.is_empty() {
    let has = |name: &str| families.iter().any(|f| f.eq_ignore_ascii_case(name));
    let (minimum, core): (usize, &[&str]) = match os {
      HostOs::Windows => (
        30,
        &[
          "Arial",
          "Times New Roman",
          "Courier New",
          "Segoe UI",
          "Calibri",
        ],
      ),
      HostOs::Macos => (30, &["Helvetica", "Times", "Courier", "Menlo"]),
      HostOs::Linux => (8, &["DejaVu Sans"]),
    };
    if families.len() < minimum {
      out.push(finding(
        "warning",
        "FONTS_FEW",
        "$.fonts",
        format!(
          "{} families; a stock {} install has {minimum}+",
          families.len(),
          os.preset_key()
        ),
      ));
    }
    let missing: Vec<&str> = core.iter().copied().filter(|f| !has(f)).collect();
    if !missing.is_empty() {
      out.push(finding(
        "warning",
        "FONTS_CORE_MISSING",
        "$.fonts",
        format!("missing system fonts: {}", missing.join(", ")),
      ));
    }
    let foreign: &[&str] = match os {
      HostOs::Windows => &[
        "Helvetica Neue",
        "Menlo",
        "Apple Color Emoji",
        "DejaVu Sans",
      ],
      HostOs::Macos => &["Segoe UI", "Calibri", "Consolas", "DejaVu Sans"],
      HostOs::Linux => &["Segoe UI", "Calibri", "Helvetica Neue", "Menlo"],
    };
    let leaked: Vec<&str> = foreign.iter().copied().filter(|f| has(f)).collect();
    if !leaked.is_empty() {
      out.push(finding(
        "warning",
        "FONTS_OTHER_OS",
        "$.fonts",
        format!("fonts from another OS: {}", leaked.join(", ")),
      ));
    }
  }
  if let Some(voices) = fingerprint.get("speechVoices").and_then(Value::as_array) {
    let names: Vec<&str> = voices
      .iter()
      .filter_map(|v| v.get("name")?.as_str())
      .collect();
    let microsoft = names.iter().any(|n| n.starts_with("Microsoft "));
    let apple = names.contains(&"Samantha");
    if (microsoft && os != HostOs::Windows) || (apple && os != HostOs::Macos) {
      out.push(finding(
        "warning",
        "VOICES_OTHER_OS",
        "$.speechVoices",
        format!("voices belong to another OS than {}", os.preset_key()),
      ));
    }
    if voices
      .iter()
      .filter(|v| v.get("default") == Some(&Value::Bool(true)))
      .count()
      > 1
    {
      out.push(finding(
        "warning",
        "VOICES_MULTI_DEFAULT",
        "$.speechVoices",
        "more than one default voice",
      ));
    }
  }

  // Battery: a full charger-connected battery has no charge/discharge time.
  if let Some(battery) = fingerprint.get("battery") {
    let charging = battery.get("charging").and_then(Value::as_bool);
    let level = battery.get("level").and_then(Value::as_f64);
    let discharging = battery.get("dischargingTime").and_then(Value::as_f64);
    if charging == Some(true) && discharging.is_some_and(|d| d >= 0.0) {
      out.push(finding(
        "warning",
        "BATTERY_INCONSISTENT",
        "$.battery",
        "a charging battery cannot have a discharge time",
      ));
    }
    if charging == Some(false) && level == Some(1.0) {
      out.push(finding(
        "info",
        "BATTERY_FULL_DISCHARGING",
        "$.battery",
        "a full battery that is discharging is rare",
      ));
    }
  }

  if fingerprint.get("timezone").is_none() {
    out.push(finding(
      "info",
      "TIMEZONE_HOST",
      "$.timezone",
      "no time zone set: the page sees this computer's, which rarely matches the proxy",
    ));
  }
  if fingerprint.pointer("/noise/clientRects") == Some(&Value::Bool(true)) {
    out.push(finding(
      "info",
      "CLIENT_RECTS_NOISE",
      "$.noise.clientRects",
      "layout cross-checks can detect scaled client rects",
    ));
  }
  if fingerprint.get("seed").is_none() {
    out.push(finding(
      "info",
      "SEED_MISSING",
      "$.seed",
      "without a seed the noise changes on every launch",
    ));
  }
  out
}

#[tauri::command]
pub fn audit_walnut_fingerprint(fingerprint: String) -> Result<Vec<Finding>, String> {
  let value = validate(&fingerprint)
    .map_err(|detail| crate::backend_error_with_detail("WALNUT_FINGERPRINT_INVALID", detail))?;
  Ok(audit(&value, &super::manager::current_host()))
}

/// What this computer can honestly back, so the studio's "random by real
/// distribution" never claims more cores or memory than the host has.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostLimits {
  pub cpus: u32,
  /// `navigator.deviceMemory` class of this machine (GiB).
  pub memory_gb: u32,
}

pub fn host_limits(host: &Host) -> HostLimits {
  HostLimits {
    cpus: host.logical_cpus.max(1),
    memory_gb: approximated_device_memory_gb(host.memory_mib),
  }
}

#[tauri::command]
pub fn walnut_host_limits() -> HostLimits {
  host_limits(&super::manager::current_host())
}

#[cfg(test)]
mod tests {
  use super::*;

  fn host(os: HostOs, cpus: u32, memory_gib: u64) -> Host {
    Host {
      os,
      logical_cpus: cpus,
      memory_mib: memory_gib * 1024,
    }
  }

  #[test]
  fn device_memory_matches_chromium() {
    assert_eq!(approximated_device_memory_gb(16 * 1024 - 300), 16);
    assert_eq!(approximated_device_memory_gb(12 * 1024), 8);
    assert_eq!(approximated_device_memory_gb(13 * 1024), 16);
    assert_eq!(approximated_device_memory_gb(1024), 2);
    assert_eq!(approximated_device_memory_gb(128 * 1024), 32);
  }

  #[test]
  fn generated_fingerprints_pass_the_schema() {
    for os in [HostOs::Windows, HostOs::Macos, HostOs::Linux] {
      for seed in 0..200u64 {
        let fingerprint = generate(seed, &host(os, 12, 32), Some("Europe/Berlin"));
        let text = serde_json::to_string(&fingerprint).unwrap();
        validate(&text).unwrap_or_else(|e| panic!("{os:?} seed {seed}: {e}"));
      }
    }
  }

  #[test]
  fn a_seed_reproduces_its_fingerprint() {
    let host = host(HostOs::Windows, 16, 32);
    assert_eq!(generate(7, &host, None), generate(7, &host, None));
    let differs = (0..50u64).any(|seed| {
      generate(seed, &host, None)["navigator"] != generate(seed + 1, &host, None)["navigator"]
    });
    assert!(differs, "different seeds must vary the hardware");
  }

  #[test]
  fn claims_never_exceed_the_host() {
    for seed in 0..500u64 {
      let fingerprint = generate(seed, &host(HostOs::Linux, 6, 8), None);
      let cpus = fingerprint["navigator"]["hardwareConcurrency"]
        .as_u64()
        .unwrap();
      let memory = fingerprint["navigator"]["deviceMemory"].as_u64().unwrap();
      assert!(cpus <= 6 && [2, 4, 6].contains(&cpus), "cpus {cpus}");
      assert!(memory == 4 || memory == 8, "memory {memory}");
    }
    let big = generate(1, &host(HostOs::Linux, 64, 64), None);
    assert!([16, 32].contains(&big["navigator"]["deviceMemory"].as_u64().unwrap()));
    let tiny = generate(1, &host(HostOs::Linux, 1, 2), None);
    assert_eq!(tiny["navigator"]["hardwareConcurrency"], 1);
    assert_eq!(tiny["navigator"]["deviceMemory"], 2);
  }

  #[test]
  fn hardware_follows_the_real_distribution() {
    use std::collections::HashMap;
    let host = host(HostOs::Windows, 32, 64);
    let mut seen: HashMap<(u64, u64), u32> = HashMap::new();
    for seed in 0..4000u64 {
      let fp = generate(seed, &host, None);
      let cores = fp["navigator"]["hardwareConcurrency"].as_u64().unwrap();
      let memory = fp["navigator"]["deviceMemory"].as_u64().unwrap();
      *seen.entry((cores, memory)).or_default() += 1;
    }
    let share = |pair: (u64, u64)| f64::from(*seen.get(&pair).unwrap_or(&0)) / 4000.0;
    // A 16+ GiB host only backs the 16+ GiB pairs; of those 8 cores + 16 GiB leads (about a fifth).
    let top = seen.iter().max_by_key(|(_, n)| **n).unwrap().0;
    assert_eq!(*top, (8, 16), "{seen:?}");
    assert!(
      share((8, 16)) > 0.12 && share((8, 16)) < 0.30,
      "{}",
      share((8, 16))
    );
    assert!(seen.len() >= 8, "only {} distinct pairs", seen.len());
    // Pairs real machines do not report are never produced.
    assert_eq!(share((2, 32)), 0.0);
    assert_eq!(share((64, 4)), 0.0);
  }

  #[test]
  fn catalog_pairs_respect_the_host_class() {
    for (cpus, gb) in [(4u32, 8u32), (8, 16), (12, 32), (6, 8)] {
      let pairs = real_hardware_pairs(
        HostOs::Windows,
        cpus,
        approximated_device_memory_gb(u64::from(gb) * 1024),
      );
      for ((cores, memory), _) in &pairs {
        assert!(
          *cores <= cpus && *memory <= gb,
          "{cores}/{memory} on {cpus}/{gb}"
        );
        assert_eq!(*memory >= 16, gb >= 16);
      }
    }
  }

  #[test]
  fn presets_follow_the_host_os() {
    let windows = generate(1, &host(HostOs::Windows, 8, 16), None);
    let macos = generate(1, &host(HostOs::Macos, 8, 16), None);
    let fonts = |fp: &Value| fp["fonts"].as_array().unwrap().len();
    assert!(fonts(&windows) > 20 && fonts(&macos) > 20);
    assert!(windows["fonts"]
      .as_array()
      .unwrap()
      .contains(&json!("Segoe UI")));
    assert!(macos["speechVoices"]
      .as_array()
      .unwrap()
      .iter()
      .any(|v| v["name"] == "Samantha"));
  }

  #[test]
  fn validation_rejects_what_the_engine_would_ignore() {
    assert!(validate("[]").is_err());
    assert!(validate(r#"{"navigator":{"deviceMemory":3}}"#).is_err());
    assert!(validate(r#"{"timezone":"Mars/Olympus"}"#).is_err());
    assert!(validate(r#"{"unknown":1}"#).is_err());
    assert!(validate(
      r#"{"screen":{"width":1920,"height":1080,"availWidth":2000,"availHeight":1040}}"#
    )
    .is_err());
    assert!(validate(r#"{"navigator":{"deviceMemory":8.0},"timezone":"Asia/Tokyo"}"#).is_ok());
  }

  #[test]
  fn the_engine_examples_pass() {
    for text in [
      include_str!("../../../engines/walnut/fingerprint/examples/windows-chrome.json"),
      include_str!("../../../engines/walnut/fingerprint/examples/macos-chrome.json"),
      include_str!("../../../engines/walnut/fingerprint/examples/linux-chrome.json"),
    ] {
      validate(text).unwrap();
    }
  }

  #[test]
  fn timezone_can_be_set_and_cleared() {
    let mut fingerprint = generate(3, &host(HostOs::Linux, 8, 16), Some("Asia/Tokyo"));
    assert_eq!(fingerprint["timezone"], "Asia/Tokyo");
    set_timezone(&mut fingerprint, Some("Not/AZone"));
    assert!(fingerprint.get("timezone").is_none());
    set_timezone(&mut fingerprint, Some("America/New_York"));
    assert_eq!(fingerprint["timezone"], "America/New_York");
  }

  #[test]
  fn generated_fingerprints_have_no_warnings() {
    for os in [HostOs::Windows, HostOs::Macos, HostOs::Linux] {
      for seed in 0..100u64 {
        let host = host(os, 16, 32);
        let fingerprint = generate(seed, &host, Some("Europe/Berlin"));
        let warnings: Vec<_> = audit(&fingerprint, &host)
          .into_iter()
          .filter(|f| f.severity == "warning")
          .collect();
        assert!(warnings.is_empty(), "{os:?} seed {seed}: {warnings:?}");
      }
    }
  }

  #[test]
  fn the_engine_examples_audit_clean_on_their_own_os() {
    for (os, text) in [
      (
        HostOs::Windows,
        include_str!("../../../engines/walnut/fingerprint/examples/windows-chrome.json"),
      ),
      (
        HostOs::Macos,
        include_str!("../../../engines/walnut/fingerprint/examples/macos-chrome.json"),
      ),
      (
        HostOs::Linux,
        include_str!("../../../engines/walnut/fingerprint/examples/linux-chrome.json"),
      ),
    ] {
      let value: Value = serde_json::from_str(text).unwrap();
      let warnings: Vec<_> = audit(&value, &host(os, 16, 32))
        .into_iter()
        .filter(|f| f.severity == "warning")
        .collect();
      assert!(warnings.is_empty(), "{os:?}: {warnings:?}");
    }
  }

  #[test]
  fn audit_catches_cross_os_and_impossible_claims() {
    let value = json!({
      "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36",
      "uaData": { "platform": "macOS", "fullVersion": "155.0.1.2", "platformVersion": "4.0.0" },
      "navigator": { "platform": "MacIntel", "hardwareConcurrency": 32, "deviceMemory": 32, "maxTouchPoints": 5 },
      "webgl": { "renderer": "Google SwiftShader" },
      "screen": { "width": 1000, "height": 1500, "availHeight": 1000, "colorDepth": 16 },
      "fonts": ["Menlo", "Arial"],
      "speechVoices": [{ "name": "Samantha", "default": true }, { "name": "Daniel", "default": true }],
      "battery": { "charging": true, "level": 1, "dischargingTime": 300 }
    });
    let codes: Vec<&str> = audit(&value, &host(HostOs::Linux, 8, 16))
      .into_iter()
      .map(|f| f.code)
      .collect();
    for expected in [
      "UA_OS_MISMATCH",
      "PLATFORM_MISMATCH",
      "CLIENT_HINTS_PLATFORM",
      "PLATFORM_VERSION",
      "VERSION_MISMATCH",
      "CPU_EXCEEDS_HOST",
      "MEMORY_EXCEEDS_HOST",
      "WEBGL_SOFTWARE",
      "SCREEN_PORTRAIT",
      "TASKBAR_TOO_BIG",
      "COLOR_DEPTH",
      "FONTS_FEW",
      "FONTS_CORE_MISSING",
      "VOICES_OTHER_OS",
      "VOICES_MULTI_DEFAULT",
      "BATTERY_INCONSISTENT",
      "SCREEN_UNCOMMON",
    ] {
      assert!(
        codes.contains(&expected),
        "{expected} missing from {codes:?}"
      );
    }
  }

  #[test]
  fn host_limits_follow_the_host() {
    let limits = host_limits(&host(HostOs::Windows, 12, 16));
    assert_eq!(limits.cpus, 12);
    assert_eq!(limits.memory_gb, 16);
    assert_eq!(host_limits(&host(HostOs::Linux, 0, 4)).cpus, 1);
  }
}
