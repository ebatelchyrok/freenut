//! Read a path inside a JSON-valued scenario variable without evaluating code.
use serde_json::Value;
use std::collections::HashMap;

pub(super) fn json_path<'v>(value: &'v Value, path: &str) -> Option<&'v Value> {
  let mut current = value;
  for part in path
    .split(['.', '[', ']'])
    .map(str::trim)
    .filter(|p| !p.is_empty())
  {
    current = match current {
      Value::Array(items) => items.get(part.parse::<usize>().ok()?)?,
      Value::Object(map) => map.get(part)?,
      _ => return None,
    };
  }
  Some(current)
}

/// Exact names win. Then try the longest stored variable name followed by
/// a path separator, e.g. `card.billing.city` or `items[0].name`.
pub(super) fn resolve_json_var(vars: &HashMap<String, String>, key: &str) -> Option<String> {
  let mut candidates: Vec<_> = key
    .char_indices()
    .filter(|(i, c)| *i > 0 && (*c == '.' || *c == '['))
    .collect();
  candidates.reverse();
  for (idx, _) in candidates {
    let Some(raw) = vars.get(&key[..idx]) else {
      continue;
    };
    let Ok(value) = serde_json::from_str::<Value>(raw) else {
      continue;
    };
    let Some(found) = json_path(&value, &key[idx..]) else {
      continue;
    };
    return Some(match found {
      Value::Null => String::new(),
      Value::String(s) => s.clone(),
      other => other.to_string(),
    });
  }
  None
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn paths_support_objects_arrays_and_longest_root() {
    let vars = HashMap::from([
      (
        "card".into(),
        r#"{"number":"0042","items":[{"x":false}],"nil":null}"#.into(),
      ),
      ("card.meta".into(), r#"{"name":"matched"}"#.into()),
    ]);
    assert_eq!(
      resolve_json_var(&vars, "card.number").as_deref(),
      Some("0042")
    );
    assert_eq!(
      resolve_json_var(&vars, "card.items[0].x").as_deref(),
      Some("false")
    );
    assert_eq!(resolve_json_var(&vars, "card.nil").as_deref(), Some(""));
    assert_eq!(
      resolve_json_var(&vars, "card.meta.name").as_deref(),
      Some("matched")
    );
    assert_eq!(resolve_json_var(&vars, "card.items[2]"), None);
    assert_eq!(resolve_json_var(&vars, "card.number.nope"), None);
  }
}
