//! Chromium preferences FreeNut sets before each launch.
//!
//! Languages and the WebRTC policy go on the command line (Chromium maps
//! `--accept-lang` and `--webrtc-ip-handling-policy` onto its preferences), so
//! only what has no switch is written into `Default/Preferences` here.

use serde_json::{json, Map, Value};
use std::path::Path;

fn object<'a>(parent: &'a mut Map<String, Value>, key: &str) -> &'a mut Map<String, Value> {
  let entry = parent
    .entry(key.to_string())
    .or_insert_with(|| Value::Object(Map::new()));
  if !entry.is_object() {
    *entry = Value::Object(Map::new());
  }
  entry.as_object_mut().expect("just made an object")
}

/// Per-profile choices. `None` leaves whatever the person set in the
/// browser's own settings. (Session restore is `--restore-last-session`:
/// `session.restore_on_startup` is a tracked preference, and Chromium on
/// Windows and macOS resets a tracked preference written behind its back.)
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Options {
  pub block_images: Option<bool>,
  pub do_not_track: Option<bool>,
}

/// Applies FreeNut's preferences to a parsed `Preferences` document.
pub fn apply(prefs: &mut Map<String, Value>, options: &Options) {
  // A browser killed with its profile (FreeNut's stop on Windows, a crash)
  // would greet the next launch with "Restore pages?".
  let profile = object(prefs, "profile");
  profile.insert("exit_type".into(), json!("Normal"));
  profile.insert("exited_cleanly".into(), json!(true));
  // Walnut doesn't spoof the location, so sites asking for it get a refusal
  // unless the person allowed it for this profile.
  let defaults = object(profile, "default_content_setting_values");
  defaults.entry("geolocation").or_insert(json!(2));
  match options.block_images {
    Some(true) => {
      defaults.insert("images".into(), json!(2));
    }
    Some(false) => {
      defaults.remove("images");
    }
    None => {}
  }
  if let Some(dnt) = options.do_not_track {
    prefs.insert("enable_do_not_track".into(), json!(dnt));
  }
  // No preloading: preloads made outside a page's own requests are where
  // traffic slips past the route.
  object(prefs, "net").insert("network_prediction_options".into(), json!(2));
  // Browser services that send what is typed or visited to a vendor, beside
  // the page's own traffic. Pages can't observe any of them.
  object(prefs, "spellcheck").insert("use_spelling_service".into(), json!(false));
  object(prefs, "alternate_error_pages").insert("enabled".into(), json!(false));
  object(prefs, "url_keyed_anonymized_data_collection").insert("enabled".into(), json!(false));
}

/// Reads, updates and atomically rewrites `<user_data_dir>/Default/Preferences`.
/// A file Chromium itself can't parse is left alone; Chromium resets it.
pub fn write(user_data_dir: &Path, options: &Options) -> std::io::Result<()> {
  let dir = user_data_dir.join("Default");
  std::fs::create_dir_all(&dir)?;
  let path = dir.join("Preferences");
  let mut prefs = match std::fs::read(&path) {
    Ok(bytes) => match serde_json::from_slice::<Value>(&bytes) {
      Ok(Value::Object(map)) => map,
      _ => {
        log::warn!("Walnut preferences unreadable, left to Chromium");
        return Ok(());
      }
    },
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Map::new(),
    Err(e) => return Err(e),
  };
  apply(&mut prefs, options);
  let tmp = dir.join("Preferences.freenut-tmp");
  std::fs::write(&tmp, serde_json::to_vec(&Value::Object(prefs))?)?;
  std::fs::rename(&tmp, &path)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn existing_choices_survive() {
    let mut prefs = serde_json::from_value::<Map<String, Value>>(json!({
      "profile": { "exit_type": "Crashed", "default_content_setting_values": { "geolocation": 1 } },
      "net": "garbage",
      "bookmark_bar": { "show_on_all_tabs": true }
    }))
    .unwrap();
    apply(&mut prefs, &Options::default());
    assert_eq!(prefs["profile"]["exit_type"], "Normal");
    assert_eq!(
      prefs["profile"]["default_content_setting_values"]["geolocation"],
      1
    );
    assert_eq!(prefs["net"]["network_prediction_options"], 2);
    assert_eq!(prefs["bookmark_bar"]["show_on_all_tabs"], true);
    assert!(prefs["profile"]["default_content_setting_values"]
      .get("images")
      .is_none());
  }

  #[test]
  fn vendor_services_are_off() {
    let mut prefs = Map::new();
    apply(&mut prefs, &Options::default());
    assert_eq!(prefs["spellcheck"]["use_spelling_service"], false);
    assert_eq!(prefs["alternate_error_pages"]["enabled"], false);
    assert_eq!(
      prefs["url_keyed_anonymized_data_collection"]["enabled"],
      false
    );
  }

  #[test]
  fn do_not_track_is_written_only_when_asked() {
    let mut prefs = Map::new();
    apply(&mut prefs, &Options::default());
    assert!(prefs.get("enable_do_not_track").is_none());
    apply(
      &mut prefs,
      &Options {
        do_not_track: Some(true),
        ..Options::default()
      },
    );
    assert_eq!(prefs["enable_do_not_track"], true);
  }

  #[test]
  fn blocking_images_is_set_and_undone() {
    let mut prefs = Map::new();
    apply(
      &mut prefs,
      &Options {
        block_images: Some(true),
        ..Options::default()
      },
    );
    assert_eq!(
      prefs["profile"]["default_content_setting_values"]["images"],
      2
    );
    apply(
      &mut prefs,
      &Options {
        block_images: Some(false),
        ..Options::default()
      },
    );
    assert!(prefs["profile"]["default_content_setting_values"]
      .get("images")
      .is_none());
  }

  #[test]
  fn a_new_profile_gets_the_defaults_on_disk() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), &Options::default()).unwrap();
    let text = std::fs::read_to_string(dir.path().join("Default/Preferences")).unwrap();
    let prefs: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(
      prefs["profile"]["default_content_setting_values"]["geolocation"],
      2
    );
    // A file that isn't JSON is not overwritten.
    std::fs::write(dir.path().join("Default/Preferences"), "{broken").unwrap();
    write(dir.path(), &Options::default()).unwrap();
    assert_eq!(
      std::fs::read_to_string(dir.path().join("Default/Preferences")).unwrap(),
      "{broken"
    );
  }
}
