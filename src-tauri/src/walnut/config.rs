//! Per-profile Walnut settings, stored in the profile metadata as
//! `walnut_config`.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct WalnutConfig {
  /// The fingerprint file the engine reads, as JSON in the format of
  /// `engines/walnut/fingerprint/schema.json`. Generated at the first launch
  /// when absent.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub fingerprint: Option<String>,
  /// Generate a new fingerprint (noise seed, hardware, disk) on every launch.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub randomize_fingerprint_on_launch: Option<bool>,
  /// Follow the exit IP: with a proxy or VPN the time zone and languages are
  /// looked up through the route on every launch. On unless `false`.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub refresh_geo_on_launch: Option<bool>,
  /// `navigator.languages` and Accept-Language, most preferred first, e.g.
  /// `["de-DE", "de", "en-US", "en"]`. Empty: from the exit IP's country,
  /// else from the host's locale.
  #[serde(skip_serializing_if = "Vec::is_empty")]
  pub languages: Vec<String>,
  /// Languages derived from the exit IP at the last successful lookup. Kept so
  /// a launch whose lookup fails still matches the stored time zone.
  #[serde(skip_serializing_if = "Vec::is_empty")]
  pub geo_languages: Vec<String>,
  /// WebRTC, in the app's words (`auto`, `tcp_only`, `block`). Chromium has
  /// no switch that removes WebRTC without a trace, so `block` is `tcp_only`:
  /// no UDP outside the proxy, which is also what `auto` does with a route.
  /// Without a route `auto` keeps Chrome's own default.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub webrtc_mode: Option<String>,
  /// Don't load images (`profile.default_content_setting_values.images`).
  #[serde(skip_serializing_if = "Option::is_none")]
  pub block_images: Option<bool>,
  /// Send the "Do Not Track" header (`enable_do_not_track`). Unset leaves the
  /// browser's own setting.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub do_not_track: Option<bool>,
  /// Reopen the last session's tabs at launch (`--restore-last-session`).
  #[serde(skip_serializing_if = "Option::is_none")]
  pub restore_session: Option<bool>,
  /// Extra Chromium switches, checked by [`crate::walnut::args::check_extra_args`].
  #[serde(skip_serializing_if = "Vec::is_empty")]
  pub launch_args: Vec<String>,
  /// Linux: run without the Chromium sandbox. `None` detects whether the host
  /// can start the sandbox (unprivileged user namespaces or a setuid
  /// `chrome-sandbox`) and turns it off only when it can't.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub disable_sandbox: Option<bool>,
  /// Be a phone instead of a desktop: `android` or `iphone` (a model is drawn
  /// at the next launch and pinned here) or a device id from
  /// `engines/walnut/fingerprint/mobile-devices.json`. Off when unset.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub mobile_device: Option<String>,
}

/// At most this many languages; Chrome users rarely list more than a few.
const MAX_LANGUAGES: usize = 16;

/// A BCP 47 tag of the shape Accept-Language carries: `de`, `de-DE`,
/// `zh-Hant-TW`, `es-419`.
fn is_language_tag(tag: &str) -> bool {
  let mut parts = tag.split('-');
  let primary = parts.next().unwrap_or("");
  (2..=3).contains(&primary.len())
    && primary.chars().all(|c| c.is_ascii_alphabetic())
    && parts
      .all(|part| (1..=8).contains(&part.len()) && part.chars().all(|c| c.is_ascii_alphanumeric()))
}

fn checked_languages(languages: Vec<String>) -> Result<Vec<String>, String> {
  let mut out: Vec<String> = Vec::new();
  for language in languages {
    let language = language.trim().replace('_', "-");
    if language.is_empty() {
      continue;
    }
    if !is_language_tag(&language) {
      return Err(format!("not a language tag: {language:.40}"));
    }
    if !out
      .iter()
      .any(|known| known.eq_ignore_ascii_case(&language))
    {
      out.push(language);
    }
  }
  if out.len() > MAX_LANGUAGES {
    return Err(format!("at most {MAX_LANGUAGES} languages"));
  }
  Ok(out)
}

impl WalnutConfig {
  /// The config as it may be stored: every field the launch would refuse is
  /// refused here, with a reason, and the rest is normalized.
  pub fn checked(mut self) -> Result<Self, String> {
    self.fingerprint = match self.fingerprint.take() {
      Some(text) if text.trim().is_empty() => None,
      Some(text) => {
        super::fingerprint::validate(&text)?;
        Some(text)
      }
      None => None,
    };
    self.languages = checked_languages(std::mem::take(&mut self.languages))?;
    self.geo_languages =
      checked_languages(std::mem::take(&mut self.geo_languages)).unwrap_or_default();
    self.webrtc_mode = match self.webrtc_mode.take() {
      Some(mode) if mode.trim().is_empty() => None,
      Some(mode) => Some(
        crate::wayfern_manager::WebRtcMode::parse(&mode)
          .ok_or_else(|| format!("unknown WebRTC mode: {mode:.20}"))?
          .switch_value()
          .to_string(),
      ),
      None => None,
    };
    self.launch_args = super::args::check_extra_args(&self.launch_args)?;
    self.mobile_device = match self.mobile_device.take() {
      Some(choice) => {
        let choice = choice.trim().to_ascii_lowercase();
        if choice.is_empty() || choice == "off" || choice == "desktop" {
          None
        } else if super::mobile::is_valid_choice(&choice) {
          Some(choice)
        } else {
          return Err(format!("unknown mobile device: {choice:.30}"));
        }
      }
      None => None,
    };
    Ok(self)
  }

  /// Geo lookups through the route happen unless turned off.
  pub fn refresh_geo(&self) -> bool {
    self.refresh_geo_on_launch != Some(false)
  }

  /// The WebRTC IP handling policy Chromium takes on its command line.
  /// `routed`: the profile goes out through a proxy or VPN, so UDP sent
  /// directly would show the host's own address.
  pub fn webrtc_policy(&self, routed: bool) -> &'static str {
    use crate::wayfern_manager::WebRtcMode;
    let mode = self
      .webrtc_mode
      .as_deref()
      .and_then(WebRtcMode::parse)
      .unwrap_or(WebRtcMode::Auto);
    match mode {
      WebRtcMode::TcpOnly | WebRtcMode::Block => "disable_non_proxied_udp",
      WebRtcMode::Auto if routed => "disable_non_proxied_udp",
      WebRtcMode::Auto => "default",
    }
  }

  /// The preferences of [`crate::walnut::prefs`] this config asks for.
  pub fn pref_options(&self) -> crate::walnut::prefs::Options {
    crate::walnut::prefs::Options {
      block_images: self.block_images,
      do_not_track: self.do_not_track,
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn an_empty_config_serializes_to_an_empty_object() {
    assert_eq!(
      serde_json::to_string(&WalnutConfig::default()).unwrap(),
      "{}"
    );
    let parsed: WalnutConfig = serde_json::from_str("{}").unwrap();
    assert_eq!(parsed, WalnutConfig::default());
  }

  #[test]
  fn checked_normalizes_and_refuses() {
    let config = WalnutConfig {
      fingerprint: Some("  ".into()),
      languages: vec![
        "de_DE".into(),
        "de".into(),
        "DE".into(),
        " ".into(),
        "es-419".into(),
      ],
      webrtc_mode: Some("TCP-only".into()),
      launch_args: vec!["--force-dark-mode".into()],
      mobile_device: Some(" iPhone ".into()),
      ..Default::default()
    }
    .checked()
    .unwrap();
    assert_eq!(config.mobile_device.as_deref(), Some("iphone"));
    for off in ["", "off", "desktop"] {
      let config = WalnutConfig {
        mobile_device: Some(off.into()),
        ..Default::default()
      };
      assert!(config.checked().unwrap().mobile_device.is_none());
    }
    assert!(config.fingerprint.is_none());
    assert_eq!(config.languages, ["de-DE", "de", "es-419"]);
    assert_eq!(config.webrtc_mode.as_deref(), Some("tcp_only"));
    assert_eq!(config.launch_args, ["--force-dark-mode"]);

    for bad in [
      WalnutConfig {
        languages: vec!["en;q=0.9".into()],
        ..Default::default()
      },
      WalnutConfig {
        webrtc_mode: Some("leak".into()),
        ..Default::default()
      },
      WalnutConfig {
        launch_args: vec!["--user-data-dir=/x".into()],
        ..Default::default()
      },
      WalnutConfig {
        fingerprint: Some("{not json".into()),
        ..Default::default()
      },
      WalnutConfig {
        mobile_device: Some("nokia-3310".into()),
        ..Default::default()
      },
    ] {
      assert!(bad.checked().is_err());
    }
  }

  #[test]
  fn webrtc_defaults_follow_the_route() {
    let config = WalnutConfig::default();
    assert_eq!(config.webrtc_policy(true), "disable_non_proxied_udp");
    assert_eq!(config.webrtc_policy(false), "default");
    for mode in ["tcp_only", "block"] {
      let explicit = WalnutConfig {
        webrtc_mode: Some(mode.into()),
        ..Default::default()
      };
      assert_eq!(explicit.webrtc_policy(false), "disable_non_proxied_udp");
    }
    let unknown = WalnutConfig {
      webrtc_mode: Some("bogus".into()),
      ..Default::default()
    };
    assert_eq!(unknown.webrtc_policy(true), "disable_non_proxied_udp");
  }
}
