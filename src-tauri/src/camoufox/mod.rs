//! Camoufox engine integration for FreeNut Browser.
//!
//! Restored from FreeNut's history (it was removed upstream in favour of
//! the closed-source Wayfern engine) and adapted. Camoufox is an open-source
//! (MPL-2.0) Firefox fork that spoofs the fingerprint inside the engine, from a
//! JSON config handed over in `CAMOU_CONFIG_*` environment variables.
//!
//! - **Fingerprint generation**: Bayesian-network (BrowserForge) generation
//! - **WebGL sampling**: realistic WebGL configurations from a SQLite database
//! - **Configuration builder**: converts a fingerprint to Camoufox's config keys
//!
//! FreeNut launches the binary directly (see `camoufox_manager`) and drives it
//! over WebDriver BiDi, which needs no license token of any kind.

pub mod config;
pub mod data;
pub mod env_vars;
pub mod fingerprint;
pub mod fonts;
pub mod presets;
pub mod webgl;

/// Geolocation lives in the shared crate module now; this keeps the old
/// `camoufox::geolocation::*` paths working.
pub mod geolocation {
  pub use crate::geolocation::*;
  pub use crate::ip_utils::{fetch_public_ip, validate_ip};

  /// Camoufox config keys for a resolved location (`locale:*`,
  /// `geolocation:*`, `timezone`).
  pub fn as_config(
    geo: &crate::geolocation::Geolocation,
  ) -> std::collections::HashMap<String, serde_json::Value> {
    let mut config = std::collections::HashMap::new();
    if let Some(region) = &geo.locale.region {
      config.insert(
        "locale:region".to_string(),
        serde_json::json!(region.to_uppercase()),
      );
    }
    config.insert(
      "locale:language".to_string(),
      serde_json::json!(geo.locale.language.clone()),
    );
    config.insert(
      "geolocation:longitude".to_string(),
      serde_json::json!(geo.longitude),
    );
    config.insert(
      "geolocation:latitude".to_string(),
      serde_json::json!(geo.latitude),
    );
    config.insert("timezone".to_string(), serde_json::json!(geo.timezone));
    config
  }

  pub fn is_ipv4(ip: &str) -> bool {
    ip.parse::<std::net::IpAddr>()
      .map(|addr| addr.is_ipv4())
      .unwrap_or(false)
  }

  pub fn is_ipv6(ip: &str) -> bool {
    ip.parse::<std::net::IpAddr>()
      .map(|addr| addr.is_ipv6())
      .unwrap_or(false)
  }
}

#[allow(unused_imports)]
pub use config::{
  CamoufoxConfigBuilder, CamoufoxLaunchConfig, ConfigError, GeoIPOption, ProxyConfig,
};
#[allow(unused_imports)]
pub use fingerprint::types::{
  Fingerprint, FingerprintOptions, FingerprintWithHeaders, NavigatorFingerprint, ScreenConstraints,
  ScreenFingerprint, VideoCard,
};
#[allow(unused_imports)]
pub use fingerprint::{FingerprintError, FingerprintGenerator};
#[allow(unused_imports)]
pub use webgl::{sample_webgl, WebGLData, WebGLError};

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn test_fingerprint_generation() {
    let generator = FingerprintGenerator::new().unwrap();
    let options = FingerprintOptions {
      browsers: Some(vec!["firefox".to_string()]),
      operating_system: Some("windows".to_string()),
      ..Default::default()
    };

    let result = generator.get_fingerprint(&options);
    assert!(result.is_ok());

    let fp = result.unwrap();
    assert!(!fp.fingerprint.navigator.user_agent.is_empty());
    assert!(fp.fingerprint.screen.width > 0);
  }

  #[test]
  fn test_config_builder() {
    let config = CamoufoxConfigBuilder::new()
      .operating_system("windows")
      .block_images(false)
      .build();

    assert!(config.is_ok());

    let config = config.unwrap();
    assert!(!config.fingerprint_config.is_empty());
    assert!(config
      .fingerprint_config
      .contains_key("navigator.userAgent"));
  }

  #[test]
  fn test_webgl_sampling() {
    let result = webgl::sample_webgl("win", None, None);
    assert!(result.is_ok());

    let webgl_data = result.unwrap();
    assert!(!webgl_data.vendor.is_empty());
    assert!(!webgl_data.renderer.is_empty());
  }

  #[test]
  fn test_fonts() {
    let fonts = fonts::get_fonts_for_os("win");
    assert!(!fonts.is_empty());
    assert!(fonts.contains(&"Arial".to_string()));
  }

  #[test]
  fn test_env_vars() {
    let mut config = std::collections::HashMap::new();
    config.insert(
      "navigator.userAgent".to_string(),
      serde_json::json!("Mozilla/5.0"),
    );

    let env_vars = env_vars::config_to_env_vars(&config).unwrap();
    assert!(!env_vars.is_empty());
    assert!(env_vars.contains_key("CAMOU_CONFIG_1"));
  }
}
