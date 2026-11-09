//! Best-effort protection for explicitly supplied run variables. This is not
//! information-flow isolation: scripts, screenshots and remote pages can still
//! expose values. See the automation documentation.
use std::collections::{HashMap, HashSet};

pub(super) fn references_private(text: &str, private: &HashSet<String>) -> bool {
  let mut rest = text;
  while let Some(start) = rest.find("{{") {
    let after = &rest[start + 2..];
    let Some(end) = after.find("}}") else { break };
    let key = after[..end].trim();
    for part in key.split('|').map(str::trim) {
      let name = part.strip_prefix("pick_line:").unwrap_or(part).trim();
      if private.iter().any(|key| {
        name == key
          || name
            .strip_prefix(key.as_str())
            .is_some_and(|rest| rest.starts_with('.') || rest.starts_with('['))
      }) || name == "totp"
        || name.starts_with("totp:")
        || name == "account"
        || name.starts_with("account.")
      {
        return true;
      }
    }
    rest = &after[end + 2..];
  }
  false
}

/// Follow variable templates to a fixed point before the executor expands them.
pub(super) fn private_input_names(
  vars: &HashMap<String, String>,
  mut private: HashSet<String>,
) -> HashSet<String> {
  loop {
    let mut changed = false;
    for (name, value) in vars {
      if !private.contains(name) && references_private(value, &private) {
        changed |= private.insert(name.clone());
      }
    }
    if !changed {
      return private;
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn account_and_totp_defaults_propagate_through_chains() {
    let vars = HashMap::from([
      ("login".into(), "{{account.login}}".into()),
      ("alias".into(), "{{login}}".into()),
      ("code".into(), "{{totp}}".into()),
      ("regular".into(), "hello".into()),
    ]);
    let names = private_input_names(&vars, HashSet::new());
    assert!(names.contains("login") && names.contains("alias") && names.contains("code"));
    assert!(!names.contains("regular"));
  }

  #[test]
  fn resolves_chains_and_alternatives_without_substring_confusion() {
    let vars = HashMap::from([
      ("password".into(), "secret".into()),
      ("copy".into(), "{{password}}".into()),
      ("other".into(), "{{unknown|copy}}".into()),
      ("unrelated".into(), "{{password_hint}}".into()),
    ]);
    let names = private_input_names(&vars, HashSet::from(["password".into()]));
    assert!(names.contains("copy") && names.contains("other"));
    assert!(!names.contains("unrelated"));
    assert!(references_private("{{pick_line:password}}", &names));
    assert!(references_private("{{account.login|fallback}}", &names));
    assert!(!references_private("{{unknown", &names));
  }
  #[test]
  fn object_paths_inherit_privacy_without_prefix_collisions() {
    let private = HashSet::from(["card".to_string(), "user.info".to_string()]);
    assert!(references_private("{{card.number}}", &private));
    assert!(references_private("{{card.items[0].number}}", &private));
    assert!(references_private("{{user.info.name}}", &private));
    assert!(!references_private("{{cardholder.name}}", &private));
  }
}
