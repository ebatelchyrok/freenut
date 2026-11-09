//! Whether a WebGL renderer suits the CPU core count of the same profile.
//!
//! Mirrors the core rules of `src/lib/device-plausibility.ts`: a profile with
//! an Apple M1 and 4 cores, or an RTX 4090 and 2, is a machine that never
//! existed, and anti-bot scripts compare the two.

/// Logical core counts a machine with some GPU reports.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoreRule {
  pub min: Option<u32>,
  pub max: Option<u32>,
  /// When set, the only counts that exist (Apple chips).
  pub exact: Option<&'static [u32]>,
}

impl CoreRule {
  fn range(min: Option<u32>, max: Option<u32>) -> Self {
    Self {
      min,
      max,
      exact: None,
    }
  }

  pub fn fits(&self, cores: u32) -> bool {
    if let Some(exact) = self.exact {
      return exact.contains(&cores);
    }
    if self.min.is_some_and(|min| cores < min) {
      return false;
    }
    !self.max.is_some_and(|max| cores > max)
  }
}

/// CPU cores of every Apple silicon chip, as macOS reports them.
const APPLE_CORES: &[(&str, &[u32])] = &[
  ("m1", &[8]),
  ("m1 pro", &[8, 10]),
  ("m1 max", &[10]),
  ("m1 ultra", &[20]),
  ("m2", &[8]),
  ("m2 pro", &[10, 12]),
  ("m2 max", &[12]),
  ("m2 ultra", &[24]),
  ("m3", &[8]),
  ("m3 pro", &[11, 12]),
  ("m3 max", &[14, 16]),
  ("m3 ultra", &[28, 32]),
  ("m4", &[8, 10]),
  ("m4 pro", &[12, 14]),
  ("m4 max", &[14, 16]),
];

/// Lower case without the (R) and (TM) marks, and the same text as words.
fn split_renderer(renderer: &str) -> (String, Vec<String>) {
  let lower = renderer
    .to_lowercase()
    .replace("(r)", "")
    .replace("(tm)", "")
    .replace(['®', '™'], "");
  let text = lower.split_whitespace().collect::<Vec<_>>().join(" ");
  let words = text
    .split(|c: char| !c.is_ascii_alphanumeric())
    .filter(|w| !w.is_empty())
    .map(str::to_string)
    .collect();
  (text, words)
}

fn is_number(word: &str, min_len: usize, max_len: usize) -> bool {
  (min_len..=max_len).contains(&word.len()) && word.bytes().all(|b| b.is_ascii_digit())
}

/// Every word that directly follows `word`.
fn after<'a>(words: &'a [String], word: &str) -> Vec<&'a str> {
  words
    .windows(2)
    .filter(|w| w[0] == word)
    .map(|w| w[1].as_str())
    .collect()
}

fn has_pair(words: &[String], first: &str, second: &str) -> bool {
  words.windows(2).any(|w| w[0] == first && w[1] == second)
}

fn apple_rule(words: &[String]) -> Option<CoreRule> {
  let (i, generation) = words.windows(2).enumerate().find_map(|(i, w)| {
    let digits = w[1].strip_prefix('m')?;
    (w[0] == "apple" && is_number(digits, 1, 2)).then(|| (i, digits.to_string()))
  })?;
  let chip = match words.get(i + 2).map(String::as_str) {
    Some(tier @ ("pro" | "max" | "ultra")) => format!("m{generation} {tier}"),
    _ => format!("m{generation}"),
  };
  // A chip newer than the table: every Apple silicon Mac has 8 cores or more.
  Some(match APPLE_CORES.iter().find(|entry| entry.0 == chip) {
    Some(entry) => {
      let exact: &'static [u32] = entry.1;
      CoreRule {
        min: exact.first().copied(),
        max: exact.last().copied(),
        exact: Some(exact),
      }
    }
    None => CoreRule::range(Some(8), None),
  })
}

/// RTX xx80 and xx90, Titan, RX x800 and x900, RX 9070: sold with 6+ cores.
fn is_top_discrete(text: &str, words: &[String]) -> bool {
  text.contains("titan")
    || after(words, "rtx").into_iter().any(|n| {
      is_number(n, 3, 4) && n.ends_with('0') && matches!(n.as_bytes()[n.len() - 2], b'8' | b'9')
    })
    || after(words, "rx").into_iter().any(|n| {
      n == "9070"
        || (is_number(n, 4, 4) && matches!(n.as_bytes()[1], b'8' | b'9') && n.ends_with("00"))
    })
}

/// Other current cards (RTX, RTX A, RX 5000 to 9000, Arc): 4+ cores.
fn is_modern_discrete(words: &[String]) -> bool {
  after(words, "rtx")
    .into_iter()
    .any(|n| is_number(n, 4, 4) || n.strip_prefix('a').is_some_and(|d| is_number(d, 3, 4)))
    || after(words, "rx")
      .into_iter()
      .any(|n| is_number(n, 4, 4) && n.as_bytes()[0] >= b'5')
    || after(words, "arc")
      .into_iter()
      .any(|n| (n.starts_with('a') || n.starts_with('b')) && is_number(&n[1..], 3, 3))
}

/// Older and workstation cards: any CPU is believable.
fn is_other_discrete(text: &str, words: &[String]) -> bool {
  ["geforce", "quadro", "nvidia", "firepro"]
    .iter()
    .any(|w| text.contains(w))
    || after(words, "radeon").into_iter().any(|n| {
      n.starts_with("rx")
        || n.starts_with("pro")
        || (n.starts_with('r') && n[1..].starts_with(|c: char| c.is_ascii_digit()))
    })
    || words
      .windows(3)
      .any(|w| w[0] == "radeon" && w[1] == "hd" && w[2].starts_with(|c: char| c.is_ascii_digit()))
}

/// The model in "<brand> graphics 620" or "<brand> graphics p630".
fn graphics_model(words: &[String], brand: &str) -> Option<u32> {
  words.windows(3).find_map(|w| {
    if w[0] != brand || w[1] != "graphics" {
      return None;
    }
    let model = w[2].strip_prefix('p').unwrap_or(w[2].as_str());
    if is_number(model, 3, 3) {
      model.parse().ok()
    } else {
      None
    }
  })
}

/// The core counts a machine with this WebGL renderer can report, or None
/// when any count is believable (unknown, software and older discrete GPUs).
pub fn core_rule(renderer: &str) -> Option<CoreRule> {
  let (text, words) = split_renderer(renderer);
  if ["swiftshader", "llvmpipe", "softpipe", "basic render"]
    .iter()
    .any(|w| text.contains(w))
  {
    return None;
  }
  if let Some(rule) = apple_rule(&words) {
    return Some(rule);
  }
  if is_top_discrete(&text, &words) {
    return Some(CoreRule::range(Some(6), None));
  }
  if is_modern_discrete(&words) {
    return Some(CoreRule::range(Some(4), None));
  }
  if is_other_discrete(&text, &words) {
    return None;
  }
  // Iris Xe ships only in Core i5, i7 and i9: 8 to 20 threads.
  if has_pair(&words, "iris", "xe") || has_pair(&words, "xe", "graphics") {
    return Some(CoreRule::range(Some(8), Some(20)));
  }
  // Integrated Arc: Core Ultra, up to 22 threads.
  if words.iter().any(|w| w == "arc") {
    return Some(CoreRule::range(None, Some(24)));
  }
  if let Some(model) = graphics_model(&words, "uhd") {
    return match model {
      // Celeron, Pentium and Core m: 2 to 4 threads.
      600..=617 => Some(CoreRule::range(None, Some(4))),
      // Kaby Lake R and Whiskey Lake laptops, up to a 6-core Comet Lake.
      620 => Some(CoreRule::range(None, Some(12))),
      // Coffee Lake and Comet Lake, up to the 10-core i9-10900K.
      630 => Some(CoreRule::range(None, Some(20))),
      _ => None,
    };
  }
  // HD Graphics ended with Kaby Lake and Iris (not Xe) with 4-core parts:
  // no such CPU had more than 8 threads.
  if has_pair(&words, "hd", "graphics") || words.iter().any(|w| w == "iris") {
    return Some(CoreRule::range(None, Some(8)));
  }
  // Radeon 610M to 890M: Ryzen laptops, up to 24 threads.
  if after(&words, "radeon")
    .into_iter()
    .any(|n| n.len() == 4 && n.ends_with('m') && is_number(&n[..3], 3, 3))
  {
    return Some(CoreRule::range(None, Some(24)));
  }
  // Vega-branded APUs: Ryzen 2000 to 4000.
  if after(&words, "vega")
    .into_iter()
    .any(|n| is_number(n, 1, 3))
  {
    return Some(CoreRule::range(None, Some(16)));
  }
  None
}

/// True when no real machine pairs this GPU with `cores` logical cores.
pub fn cores_conflict(renderer: &str, cores: Option<u32>) -> bool {
  match (cores, core_rule(renderer)) {
    (Some(cores), Some(rule)) => !rule.fits(cores),
    _ => false,
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn d3d(vendor: &str, card: &str) -> String {
    format!("ANGLE ({vendor}, {card} Direct3D11 vs_5_0 ps_5_0, D3D11)")
  }

  #[test]
  fn apple_chips_have_fixed_core_counts() {
    let m1 = "ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)";
    assert!(!cores_conflict(m1, Some(8)));
    assert!(cores_conflict(m1, Some(4)));
    let m1_pro = "ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, Unspecified Version)";
    assert!(!cores_conflict(m1_pro, Some(10)));
    assert!(cores_conflict(m1_pro, Some(12)));
    assert!(cores_conflict("Apple M5, or similar", Some(4)));
    assert!(!cores_conflict("Apple M5, or similar", Some(10)));
  }

  #[test]
  fn integrated_and_discrete_gpus() {
    assert!(cores_conflict(
      &d3d("Intel", "Intel(R) Iris(R) Xe Graphics"),
      Some(4)
    ));
    assert!(!cores_conflict(
      &d3d("Intel", "Intel(R) UHD Graphics 620"),
      Some(8)
    ));
    assert!(cores_conflict(
      &d3d("Intel", "Intel(R) UHD Graphics 620"),
      Some(16)
    ));
    assert!(cores_conflict(
      &d3d("NVIDIA", "NVIDIA GeForce RTX 4090 (0x00002684)"),
      Some(2)
    ));
    assert!(!cores_conflict(
      &d3d("NVIDIA", "NVIDIA GeForce RTX 3060 (0x00002504)"),
      Some(4)
    ));
    assert!(!cores_conflict(
      &d3d("NVIDIA", "NVIDIA GeForce GTX 980"),
      Some(2)
    ));
  }

  #[test]
  fn unknown_gpus_and_missing_cores_never_conflict() {
    assert!(!cores_conflict("Future GPU 9000", Some(1)));
    let swiftshader =
      "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)";
    assert!(!cores_conflict(swiftshader, Some(64)));
    assert!(!cores_conflict(
      &d3d("AMD", "AMD Radeon(TM) Graphics"),
      Some(32)
    ));
    assert!(!cores_conflict(
      &d3d("Intel", "Intel(R) Iris(R) Xe Graphics"),
      None
    ));
  }
}
