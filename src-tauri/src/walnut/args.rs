//! The Walnut command line.
//!
//! Everything a page could notice is in the fingerprint file; the switches
//! here only wire up the profile, the route and the DevTools port, and keep
//! Chromium from phoning home or popping up first-run UI. Nothing that changes
//! what a page sees is passed: no `--enable-automation`, no
//! `--remote-debugging-pipe`, no ungoogled-chromium `--fingerprinting-*`
//! noise switches (the engine has its own, deterministic noise), no
//! `--user-agent` (it would disagree with the Client Hints).

use super::fingerprint::HostOs;

/// Features turned off on every launch.
///
/// `Prefetch*`, `SpeculationRulesPrefetchFuture` and `NoStatePrefetch`:
/// cross-site speculation-rules prefetches run in an isolated network context
/// that goes direct, past the profile's proxy, and would leak the host's
/// address. `DnsOverHttps` and `AsyncDns`: name resolution stays with the
/// route. `DialMediaRouteProvider`: no SSDP discovery on the local network.
pub const DISABLED_FEATURES: [&str; 7] = [
  "DialMediaRouteProvider",
  "DnsOverHttps",
  "AsyncDns",
  "Prefetch",
  "PrefetchProxy",
  "SpeculationRulesPrefetchFuture",
  "NoStatePrefetch",
];

pub const MAX_EXTRA_ARGS: usize = 32;
pub const MAX_EXTRA_ARG_CHARS: usize = 512;

/// Switches a profile's extra arguments may not set: FreeNut owns them, or
/// they change what pages see, or they open the browser to other programs.
const RESERVED: [&str; 32] = [
  "--user-data-dir",
  "--profile-directory",
  "--walnut-fingerprint",
  "--walnut-fingerprint-data",
  "--remote-debugging-port",
  "--remote-debugging-pipe",
  "--remote-debugging-address",
  "--remote-allow-origins",
  "--enable-automation",
  "--proxy-server",
  "--proxy-pac-url",
  "--proxy-bypass-list",
  "--no-proxy-server",
  "--proxy-auto-detect",
  "--host-resolver-rules",
  "--host-rules",
  "--force-webrtc-ip-handling-policy",
  "--webrtc-ip-handling-policy",
  "--lang",
  "--accept-lang",
  "--user-agent",
  "--headless",
  "--load-extension",
  "--disable-extensions-except",
  "--disable-web-security",
  "--disable-site-isolation-trials",
  "--disable-blink-features",
  "--enable-blink-features",
  "--fingerprinting-canvas-image-data-noise",
  "--fingerprinting-canvas-measuretext-noise",
  "--fingerprinting-client-rects-noise",
  "--user-agent-client-hints",
];

/// What one launch needs on its command line.
#[derive(Debug, Default)]
pub struct LaunchSpec {
  pub user_data_dir: String,
  pub fingerprint_file: String,
  pub debug_port: u16,
  /// `scheme://host:port` of FreeNut's local proxy.
  pub proxy_server: Option<String>,
  /// Most preferred first; the first one is also the UI language.
  pub languages: Vec<String>,
  pub webrtc_policy: String,
  pub headless: bool,
  /// `(width, height)` of the window, for headless launches.
  pub window_size: Option<(u32, u32)>,
  pub no_sandbox: bool,
  /// Reopen the tabs of the last session.
  pub restore_last_session: bool,
  pub extensions: Vec<String>,
  /// Already checked with [`check_extra_args`].
  pub extra: Vec<String>,
  pub urls: Vec<String>,
}

fn switch_name(arg: &str) -> &str {
  arg.split_once('=').map_or(arg, |(name, _)| name)
}

fn feature_list(args: &[String], name: &str) -> Vec<String> {
  let prefix = format!("{name}=");
  args
    .iter()
    .filter_map(|arg| arg.strip_prefix(&prefix))
    .flat_map(|list| list.split(','))
    .map(str::trim)
    .filter(|feature| !feature.is_empty())
    .map(str::to_string)
    .collect()
}

/// Checks a profile's extra switches. `--enable-features` and
/// `--disable-features` are merged with FreeNut's own lists at launch (Chromium
/// keeps only the last copy of a switch), so they are allowed unless they
/// re-enable a feature FreeNut turns off.
pub fn check_extra_args(args: &[String]) -> Result<Vec<String>, String> {
  if args.len() > MAX_EXTRA_ARGS {
    return Err(format!("at most {MAX_EXTRA_ARGS} extra arguments"));
  }
  let mut checked = Vec::new();
  for raw in args {
    let arg = raw.trim();
    if arg.is_empty() {
      continue;
    }
    if arg.len() > MAX_EXTRA_ARG_CHARS || arg.chars().any(char::is_control) {
      return Err(format!(
        "argument is too long or has control characters: {arg:.40}"
      ));
    }
    if !arg.starts_with("--") {
      return Err(format!(
        "only --switches are allowed, start pages go into the profile: {arg:.80}"
      ));
    }
    let name = switch_name(arg).to_ascii_lowercase();
    if RESERVED.contains(&name.as_str()) || name.starts_with("--walnut-") {
      return Err(format!("{name} is set by FreeNut and can't be changed"));
    }
    if name == "--enable-features" {
      let enabled = feature_list(&[arg.to_string()], "--enable-features");
      if let Some(feature) = enabled
        .iter()
        .find(|feature| DISABLED_FEATURES.contains(&feature.as_str()))
      {
        return Err(format!("{feature} stays off: it bypasses the proxy"));
      }
    }
    checked.push(arg.to_string());
  }
  Ok(checked)
}

/// `"de-DE"` -> `"de-DE,de"`-style list with English as the fallback, the way
/// a stock Chrome sets Accept-Language for a non-English user.
pub fn expand_languages(locale: &str) -> Vec<String> {
  let locale = locale.trim().replace('_', "-");
  let mut languages: Vec<String> = Vec::new();
  let mut push = |tag: &str| {
    if !tag.is_empty() && !languages.iter().any(|l| l.eq_ignore_ascii_case(tag)) {
      languages.push(tag.to_string());
    }
  };
  let primary = locale.split('-').next().unwrap_or("").to_ascii_lowercase();
  if !primary.is_empty() && primary.chars().all(|c| c.is_ascii_alphabetic()) {
    match locale.split_once('-') {
      Some((_, region)) if !region.is_empty() => push(&format!("{primary}-{region}")),
      _ => {}
    }
    push(&primary);
  }
  push("en-US");
  push("en");
  languages
}

/// The full argument list, executable excluded.
pub fn build(spec: &LaunchSpec, os: HostOs) -> Vec<String> {
  let mut args = vec![
    format!("--user-data-dir={}", spec.user_data_dir),
    format!("--walnut-fingerprint={}", spec.fingerprint_file),
    format!("--remote-debugging-port={}", spec.debug_port),
    "--no-first-run".to_string(),
    "--no-default-browser-check".to_string(),
    "--disable-background-mode".to_string(),
    "--disable-component-update".to_string(),
    "--hide-crash-restore-bubble".to_string(),
    // Release builds only log to a file nobody reads; FreeNut keeps stderr,
    // which is where the engine reports a fingerprint it could not use.
    "--enable-logging=stderr".to_string(),
    "--log-level=2".to_string(),
  ];

  let mut disabled: Vec<String> = DISABLED_FEATURES.iter().map(|f| f.to_string()).collect();
  for feature in feature_list(&spec.extra, "--disable-features") {
    if !disabled.contains(&feature) {
      disabled.push(feature);
    }
  }
  args.push(format!("--disable-features={}", disabled.join(",")));
  let enabled = feature_list(&spec.extra, "--enable-features");
  if !enabled.is_empty() {
    args.push(format!("--enable-features={}", enabled.join(",")));
  }

  if !spec.webrtc_policy.is_empty() {
    // The first sets the preference (and what chrome://settings shows), the
    // second is the one the renderers obey.
    args.push(format!(
      "--webrtc-ip-handling-policy={}",
      spec.webrtc_policy
    ));
    args.push(format!(
      "--force-webrtc-ip-handling-policy={}",
      spec.webrtc_policy
    ));
  }
  if let Some(first) = spec.languages.first() {
    args.push(format!("--lang={first}"));
    args.push(format!("--accept-lang={}", spec.languages.join(",")));
  }
  if let Some(proxy) = &spec.proxy_server {
    args.push(format!("--proxy-server={proxy}"));
  }

  match os {
    HostOs::Macos => args.push("--use-mock-keychain".to_string()),
    HostOs::Linux => {
      args.push("--password-store=basic".to_string());
      args.push("--class=FreeNutWalnut".to_string());
      if spec.no_sandbox {
        args.push("--no-sandbox".to_string());
      }
    }
    HostOs::Windows => {}
  }

  if spec.restore_last_session {
    args.push("--restore-last-session".to_string());
  }
  if spec.headless {
    args.push("--headless=new".to_string());
  }
  if let Some((width, height)) = spec.window_size {
    args.push(format!("--window-size={width},{height}"));
  }
  if !spec.extensions.is_empty() {
    args.push(format!("--load-extension={}", spec.extensions.join(",")));
  }
  for extra in &spec.extra {
    let name = switch_name(extra);
    if name != "--disable-features" && name != "--enable-features" {
      args.push(extra.clone());
    }
  }
  if !spec.urls.is_empty() {
    // Chromium reads no switches past "--" (and drops the "--" itself), so a
    // start page can never turn into a switch.
    args.push("--".to_string());
    args.extend(spec.urls.iter().cloned());
  }
  args
}

#[cfg(test)]
mod tests {
  use super::*;

  fn spec() -> LaunchSpec {
    LaunchSpec {
      user_data_dir: "/p".into(),
      fingerprint_file: "/p/walnut-fingerprint.json".into(),
      debug_port: 9333,
      proxy_server: Some("http://127.0.0.1:4000".into()),
      languages: vec!["de-DE".into(), "de".into(), "en-US".into(), "en".into()],
      webrtc_policy: "disable_non_proxied_udp".into(),
      ..Default::default()
    }
  }

  #[test]
  fn the_command_line_wires_profile_route_and_port() {
    let args = build(&spec(), HostOs::Windows);
    for expected in [
      "--user-data-dir=/p",
      "--walnut-fingerprint=/p/walnut-fingerprint.json",
      "--remote-debugging-port=9333",
      "--proxy-server=http://127.0.0.1:4000",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      "--lang=de-DE",
      "--accept-lang=de-DE,de,en-US,en",
    ] {
      assert!(
        args.iter().any(|a| a == expected),
        "missing {expected}: {args:?}"
      );
    }
    for forbidden in [
      "--enable-automation",
      "--remote-debugging-pipe",
      "--no-sandbox",
      "--headless=new",
    ] {
      assert!(
        !args.iter().any(|a| a.starts_with(forbidden)),
        "{forbidden} in {args:?}"
      );
    }
    assert!(!args.iter().any(|a| a.starts_with("--fingerprinting-")));
    assert!(!args.contains(&"--".to_string()));
  }

  #[test]
  fn start_pages_come_after_the_switch_terminator() {
    let mut spec = spec();
    spec.urls = vec![
      "--renderer-cmd-prefix=evil".into(),
      "https://example.com".into(),
    ];
    let args = build(&spec, HostOs::Linux);
    let terminator = args.iter().position(|a| a == "--").unwrap();
    assert_eq!(&args[terminator + 1..], &spec.urls[..]);
    assert!(args[..terminator].iter().all(|a| a.starts_with("--")));
  }

  #[test]
  fn user_feature_lists_are_merged_not_overriding() {
    let mut spec = spec();
    spec.extra = check_extra_args(&[
      "--disable-features=Translate".to_string(),
      "--enable-features=ParallelDownloading".to_string(),
      "--force-dark-mode".to_string(),
    ])
    .unwrap();
    let args = build(&spec, HostOs::Linux);
    let disabled: Vec<&String> = args
      .iter()
      .filter(|a| a.starts_with("--disable-features="))
      .collect();
    assert_eq!(disabled.len(), 1);
    assert!(disabled[0].contains("NoStatePrefetch") && disabled[0].ends_with(",Translate"));
    assert!(args.contains(&"--enable-features=ParallelDownloading".to_string()));
    assert!(args.contains(&"--force-dark-mode".to_string()));
    assert!(args.contains(&"--password-store=basic".to_string()));
  }

  #[test]
  fn reserved_and_unsafe_switches_are_refused() {
    for bad in [
      "--user-data-dir=/tmp/x",
      "--remote-debugging-pipe",
      "--enable-automation",
      "--proxy-server=socks5://1.2.3.4:1080",
      "--walnut-anything=1",
      "--fingerprinting-canvas-image-data-noise",
      "--USER-AGENT=x",
      "--enable-features=NoStatePrefetch",
      "https://example.com",
    ] {
      assert!(
        check_extra_args(&[bad.to_string()]).is_err(),
        "{bad} accepted"
      );
    }
    let many: Vec<String> = (0..=MAX_EXTRA_ARGS).map(|i| format!("--x{i}")).collect();
    assert!(check_extra_args(&many).is_err());
    assert_eq!(
      check_extra_args(&["  ".into()]).unwrap(),
      Vec::<String>::new()
    );
  }

  #[test]
  fn languages_expand_like_chrome() {
    assert_eq!(expand_languages("de-DE"), ["de-DE", "de", "en-US", "en"]);
    assert_eq!(expand_languages("en-US"), ["en-US", "en"]);
    assert_eq!(expand_languages("pt_BR"), ["pt-BR", "pt", "en-US", "en"]);
    assert_eq!(expand_languages("ja"), ["ja", "en-US", "en"]);
    assert_eq!(expand_languages(""), ["en-US", "en"]);
  }

  #[test]
  fn sandbox_and_headless_switches_follow_the_spec() {
    let mut spec = spec();
    spec.no_sandbox = true;
    spec.headless = true;
    spec.window_size = Some((1920, 1080));
    spec.restore_last_session = true;
    let linux = build(&spec, HostOs::Linux);
    assert!(linux.contains(&"--restore-last-session".to_string()));
    assert!(linux.contains(&"--no-sandbox".to_string()));
    assert!(linux.contains(&"--headless=new".to_string()));
    assert!(linux.contains(&"--window-size=1920,1080".to_string()));
    // The sandbox switch is Linux only.
    assert!(!build(&spec, HostOs::Windows).contains(&"--no-sandbox".to_string()));
    assert!(build(&spec, HostOs::Macos).contains(&"--use-mock-keychain".to_string()));
  }
}
