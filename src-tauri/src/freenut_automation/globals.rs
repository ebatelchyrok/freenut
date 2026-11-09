//! Variables shared by every scenario. A run fills them in only where its own
//! value is empty; secret ones stay out of run results and logs.
//! Stored next to the scenarios, like the rest of the automation data.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GlobalVar {
  pub name: String,
  #[serde(default)]
  pub value: String,
  #[serde(default)]
  pub secret: bool,
}

fn path() -> PathBuf {
  super::scenario::automation_dir().join("globals.json")
}

fn valid_name(name: &str) -> bool {
  !name.is_empty()
    && name.len() <= 64
    && name
      .chars()
      .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
}

/// Trim names, drop empty rows, reject bad or repeated names.
pub fn normalize(list: Vec<GlobalVar>) -> Result<Vec<GlobalVar>, String> {
  let mut out: Vec<GlobalVar> = Vec::new();
  for mut item in list {
    item.name = item.name.trim().to_string();
    if item.name.is_empty() {
      continue;
    }
    if !valid_name(&item.name) {
      return Err(format!("Invalid variable name: {}", item.name));
    }
    if out.iter().any(|other| other.name == item.name) {
      return Err(format!("Duplicate variable: {}", item.name));
    }
    out.push(item);
  }
  Ok(out)
}

pub fn load() -> Vec<GlobalVar> {
  std::fs::read_to_string(path())
    .ok()
    .and_then(|text| serde_json::from_str(&text).ok())
    .unwrap_or_default()
}

pub fn save(list: Vec<GlobalVar>) -> Result<Vec<GlobalVar>, String> {
  let list = normalize(list)?;
  let path = path();
  if let Some(dir) = path.parent() {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
  }
  let text = serde_json::to_string_pretty(&list).map_err(|e| e.to_string())?;
  let tmp = path.with_extension("json.tmp");
  std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
  std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
  Ok(list)
}

#[cfg(test)]
mod tests {
  use super::*;

  fn var(name: &str) -> GlobalVar {
    GlobalVar {
      name: name.to_string(),
      value: "v".to_string(),
      secret: false,
    }
  }

  #[test]
  fn normalize_trims_and_rejects_bad_names() {
    let list = normalize(vec![var(" site "), var(""), var("api.key")]).expect("valid");
    assert_eq!(list.len(), 2);
    assert_eq!(list[0].name, "site");
    assert!(normalize(vec![var("a b")]).is_err());
    assert!(normalize(vec![var("x"), var("x")]).is_err());
  }
}
