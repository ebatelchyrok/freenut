//! Cross-profile antidetect audit. A single profile can look perfect and
//! still be linked to its siblings: the same fingerprint or canvas noise on
//! two profiles, one proxy behind many accounts, a logged-in account that
//! meets a brand-new device on every launch. This reads every profile's
//! stored settings (no browser runs) and lists what could link or expose
//! them, worst first.

use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
  Fail,
  Warn,
  Info,
}

#[derive(Debug, Clone, Serialize)]
pub struct Finding {
  /// Stable id the UI translates (`audit.items.<id>`).
  pub id: String,
  pub severity: Severity,
  pub profile_ids: Vec<String>,
  #[serde(default)]
  pub params: BTreeMap<String, String>,
  /// `regenerate`, `match_geo`, `pin_fingerprint`, `assign_proxy`.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub fix: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AuditReport {
  pub profiles_checked: usize,
  pub score: u32,
  pub findings: Vec<Finding>,
}

/// What the audit needs to know about one profile.
#[derive(Debug, Clone, Default)]
pub struct ProfileFacts {
  pub id: String,
  pub name: String,
  pub camoufox: bool,
  pub proxy_key: Option<String>,
  pub fingerprint: Option<HashMap<String, Value>>,
  pub randomize_on_launch: bool,
  pub refresh_geo_on_launch: bool,
  pub os: Option<String>,
  pub linked_accounts: usize,
}

/// Keys that legitimately follow the exit IP and so may repeat.
fn is_location_key(key: &str) -> bool {
  key == "timezone"
    || key.starts_with("locale:")
    || key.starts_with("geolocation:")
    || key.starts_with("webrtc:")
    || key.starts_with("headers.Accept-Language")
}

/// The identity part of a fingerprint, as a stable string.
fn identity(fingerprint: &HashMap<String, Value>) -> String {
  let sorted: BTreeMap<&String, &Value> = fingerprint
    .iter()
    .filter(|(k, _)| !is_location_key(k))
    .collect();
  serde_json::to_string(&sorted).unwrap_or_default()
}

fn seed(fingerprint: &HashMap<String, Value>) -> Option<String> {
  let parts: Vec<String> = [
    "canvas:aaOffset",
    "canvas:aaCapOffset",
    "fonts:spacing_seed",
  ]
  .iter()
  .filter_map(|k| fingerprint.get(*k).map(|v| v.to_string()))
  .collect();
  (!parts.is_empty()).then(|| parts.join("|"))
}

fn finding(id: &str, severity: Severity, profile_ids: Vec<String>) -> Finding {
  Finding {
    id: id.to_string(),
    severity,
    profile_ids,
    params: BTreeMap::new(),
    fix: None,
  }
}

fn names(ids: &[String], facts: &[ProfileFacts]) -> String {
  ids
    .iter()
    .filter_map(|id| facts.iter().find(|f| &f.id == id).map(|f| f.name.clone()))
    .take(6)
    .collect::<Vec<_>>()
    .join(", ")
}

pub fn audit(facts: &[ProfileFacts], host_os: &str) -> AuditReport {
  let mut findings = Vec::new();

  // Same identity: two profiles are one device to a site.
  let mut by_identity: HashMap<String, Vec<String>> = HashMap::new();
  let mut by_seed: HashMap<String, Vec<String>> = HashMap::new();
  for f in facts.iter().filter(|f| !f.randomize_on_launch) {
    if let Some(fp) = &f.fingerprint {
      by_identity
        .entry(identity(fp))
        .or_default()
        .push(f.id.clone());
      if let Some(seed) = seed(fp) {
        by_seed.entry(seed).or_default().push(f.id.clone());
      }
    }
  }
  let mut duplicated: Vec<String> = Vec::new();
  for ids in by_identity.into_values().filter(|ids| ids.len() > 1) {
    let mut item = finding("duplicate_fingerprint", Severity::Fail, ids.clone());
    item.params.insert("count".into(), ids.len().to_string());
    item.params.insert("profiles".into(), names(&ids, facts));
    item.fix = Some("regenerate".into());
    duplicated.extend(ids);
    findings.push(item);
  }
  for ids in by_seed.into_values().filter(|ids| ids.len() > 1) {
    // Already reported as a full duplicate: one finding is enough.
    if ids.iter().all(|id| duplicated.contains(id)) {
      continue;
    }
    let mut item = finding("shared_canvas_seed", Severity::Fail, ids.clone());
    item.params.insert("count".into(), ids.len().to_string());
    item.params.insert("profiles".into(), names(&ids, facts));
    item.fix = Some("regenerate".into());
    findings.push(item);
  }

  // One exit address behind several profiles.
  let mut by_proxy: HashMap<String, Vec<String>> = HashMap::new();
  for f in facts {
    if let Some(key) = &f.proxy_key {
      by_proxy.entry(key.clone()).or_default().push(f.id.clone());
    }
  }
  for ids in by_proxy.into_values().filter(|ids| ids.len() > 1) {
    let mut item = finding("shared_proxy", Severity::Warn, ids.clone());
    item.params.insert("count".into(), ids.len().to_string());
    item.params.insert("profiles".into(), names(&ids, facts));
    item.fix = Some("assign_proxy".into());
    findings.push(item);
  }

  let no_proxy: Vec<String> = facts
    .iter()
    .filter(|f| f.proxy_key.is_none())
    .map(|f| f.id.clone())
    .collect();
  if !no_proxy.is_empty() {
    let mut item = finding("no_proxy", Severity::Warn, no_proxy.clone());
    item
      .params
      .insert("count".into(), no_proxy.len().to_string());
    item
      .params
      .insert("profiles".into(), names(&no_proxy, facts));
    item.fix = Some("assign_proxy".into());
    findings.push(item);
  }

  let randomized: Vec<String> = facts
    .iter()
    .filter(|f| f.randomize_on_launch && f.linked_accounts > 0)
    .map(|f| f.id.clone())
    .collect();
  if !randomized.is_empty() {
    let mut item = finding(
      "randomized_with_accounts",
      Severity::Warn,
      randomized.clone(),
    );
    item
      .params
      .insert("count".into(), randomized.len().to_string());
    item
      .params
      .insert("profiles".into(), names(&randomized, facts));
    item.fix = Some("pin_fingerprint".into());
    findings.push(item);
  }

  let unmatched: Vec<String> = facts
    .iter()
    .filter(|f| f.camoufox && !f.refresh_geo_on_launch && f.proxy_key.is_some())
    .map(|f| f.id.clone())
    .collect();
  if !unmatched.is_empty() {
    let mut item = finding("geo_not_matched", Severity::Warn, unmatched.clone());
    item
      .params
      .insert("count".into(), unmatched.len().to_string());
    item
      .params
      .insert("profiles".into(), names(&unmatched, facts));
    item.fix = Some("match_geo".into());
    findings.push(item);
  }

  let no_fingerprint: Vec<String> = facts
    .iter()
    .filter(|f| f.camoufox && f.fingerprint.is_none() && !f.randomize_on_launch)
    .map(|f| f.id.clone())
    .collect();
  if !no_fingerprint.is_empty() {
    let mut item = finding("no_fingerprint", Severity::Info, no_fingerprint.clone());
    item
      .params
      .insert("count".into(), no_fingerprint.len().to_string());
    item.fix = Some("regenerate".into());
    findings.push(item);
  }

  let cross_os: Vec<String> = facts
    .iter()
    .filter(|f| f.camoufox && f.os.as_deref().is_some_and(|os| os != host_os))
    .map(|f| f.id.clone())
    .collect();
  if !cross_os.is_empty() {
    let mut item = finding("cross_os", Severity::Info, cross_os.clone());
    item
      .params
      .insert("count".into(), cross_os.len().to_string());
    item.params.insert("host".into(), host_os.to_string());
    findings.push(item);
  }

  findings.sort_by(|a, b| {
    a.severity
      .cmp(&b.severity)
      .then(b.profile_ids.len().cmp(&a.profile_ids.len()))
  });
  let penalty: u32 = findings
    .iter()
    .map(|f| match f.severity {
      Severity::Fail => 15,
      Severity::Warn => 5,
      Severity::Info => 0,
    })
    .sum();
  AuditReport {
    profiles_checked: facts.len(),
    score: 100u32.saturating_sub(penalty),
    findings,
  }
}

fn collect() -> Result<Vec<ProfileFacts>, String> {
  let profiles = crate::profile::ProfileManager::instance()
    .list_profiles()
    .map_err(|e| e.to_string())?;
  let accounts = crate::accounts::list().unwrap_or_default();
  Ok(
    profiles
      .into_iter()
      .filter(|p| !p.ephemeral && !p.temporary)
      .map(|p| {
        let id = p.id.to_string();
        let config = p.camoufox_config.clone().unwrap_or_default();
        ProfileFacts {
          linked_accounts: accounts
            .iter()
            .filter(|a| a.profile_ids.contains(&id))
            .count(),
          name: p.name.clone(),
          camoufox: p.browser == "camoufox",
          proxy_key: p
            .proxy_id
            .clone()
            .map(|id| format!("proxy:{id}"))
            .or_else(|| p.vpn_id.clone().map(|id| format!("vpn:{id}"))),
          fingerprint: config
            .fingerprint
            .as_deref()
            .and_then(|json| serde_json::from_str(json).ok()),
          randomize_on_launch: config.randomize_fingerprint_on_launch.unwrap_or(false),
          refresh_geo_on_launch: config.refresh_geo_on_launch.unwrap_or(true),
          os: config.os.clone(),
          id,
        }
      })
      .collect(),
  )
}

#[tauri::command]
pub async fn freenut_audit_profiles() -> Result<AuditReport, String> {
  let facts = tauri::async_runtime::spawn_blocking(collect)
    .await
    .map_err(|e| e.to_string())??;
  Ok(audit(&facts, crate::camoufox_manager::host_camoufox_os()))
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  fn fp(seed: i64, renderer: &str, tz: &str) -> HashMap<String, Value> {
    HashMap::from([
      ("canvas:aaOffset".to_string(), json!(seed)),
      ("fonts:spacing_seed".to_string(), json!(seed * 7)),
      ("webGl:renderer".to_string(), json!(renderer)),
      ("timezone".to_string(), json!(tz)),
    ])
  }

  fn profile(
    id: &str,
    fingerprint: Option<HashMap<String, Value>>,
    proxy: Option<&str>,
  ) -> ProfileFacts {
    ProfileFacts {
      id: id.into(),
      name: format!("P-{id}"),
      camoufox: true,
      proxy_key: proxy.map(str::to_string),
      fingerprint,
      randomize_on_launch: false,
      refresh_geo_on_launch: true,
      os: Some("windows".into()),
      linked_accounts: 0,
    }
  }

  #[test]
  fn clean_profiles_pass() {
    let facts = vec![
      profile("a", Some(fp(1, "GTX", "Europe/Berlin")), Some("p1")),
      profile("b", Some(fp(2, "RTX", "Europe/Paris")), Some("p2")),
    ];
    let report = audit(&facts, "windows");
    assert!(report.findings.is_empty(), "{:?}", report.findings);
    assert_eq!(report.score, 100);
  }

  #[test]
  fn the_same_device_on_two_profiles_is_one_finding_even_in_other_zones() {
    let facts = vec![
      profile("a", Some(fp(1, "GTX", "Europe/Berlin")), Some("p1")),
      profile("b", Some(fp(1, "GTX", "America/New_York")), Some("p2")),
    ];
    let report = audit(&facts, "windows");
    assert_eq!(report.findings.len(), 1);
    assert_eq!(report.findings[0].id, "duplicate_fingerprint");
    assert_eq!(report.findings[0].fix.as_deref(), Some("regenerate"));
  }

  #[test]
  fn a_shared_seed_with_different_hardware_is_still_reported() {
    let facts = vec![
      profile("a", Some(fp(1, "GTX", "Europe/Berlin")), Some("p1")),
      profile("b", Some(fp(1, "RTX", "Europe/Berlin")), Some("p2")),
    ];
    let report = audit(&facts, "windows");
    assert_eq!(report.findings[0].id, "shared_canvas_seed");
  }

  #[test]
  fn proxies_accounts_and_geo_are_checked() {
    let mut random = profile("c", None, Some("p1"));
    random.randomize_on_launch = true;
    random.linked_accounts = 2;
    let mut unmatched = profile("d", Some(fp(4, "X", "UTC")), Some("p9"));
    unmatched.refresh_geo_on_launch = false;
    let facts = vec![
      profile("a", Some(fp(1, "GTX", "UTC")), Some("p1")),
      profile("b", Some(fp(2, "GTX", "UTC")), None),
      random,
      unmatched,
    ];
    let report = audit(&facts, "windows");
    let ids: Vec<&str> = report.findings.iter().map(|f| f.id.as_str()).collect();
    assert!(ids.contains(&"shared_proxy"));
    assert!(ids.contains(&"no_proxy"));
    assert!(ids.contains(&"randomized_with_accounts"));
    assert!(ids.contains(&"geo_not_matched"));
    let shared = report
      .findings
      .iter()
      .find(|f| f.id == "shared_proxy")
      .unwrap();
    assert_eq!(shared.profile_ids, vec!["a".to_string(), "c".to_string()]);
  }

  #[test]
  fn fingerprints_for_another_os_are_only_noted() {
    let mut mac = profile("a", Some(fp(1, "M1", "UTC")), Some("p1"));
    mac.os = Some("macos".into());
    let report = audit(&[mac], "windows");
    assert_eq!(report.findings[0].id, "cross_os");
    assert_eq!(report.findings[0].severity, Severity::Info);
    assert_eq!(report.score, 100);
  }
}
