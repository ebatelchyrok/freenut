//! AI endpoint classification and extraction of JSON from model responses.
use serde_json::Value;
use url::Url;

/// Bind stored keys to a scheme, host and port, not paths or lookalikes.
pub(super) fn endpoint_origin(base_url: &str) -> Option<String> {
  let url = Url::parse(base_url.trim()).ok()?;
  if !matches!(url.scheme(), "http" | "https") || url.host().is_none() {
    return None;
  }
  Some(url.origin().ascii_serialization())
}

fn host(base_url: &str) -> Option<String> {
  let url = Url::parse(base_url.trim()).ok()?;
  if !matches!(url.scheme(), "http" | "https") {
    return None;
  }
  Some(
    url
      .host_str()?
      .trim_matches(['[', ']'])
      .to_ascii_lowercase(),
  )
}

pub(super) fn is_local(base_url: &str) -> bool {
  host(base_url)
    .is_some_and(|h| matches!(h.as_str(), "localhost" | "127.0.0.1" | "::1" | "0.0.0.0"))
}

pub(super) fn is_free(base_url: &str) -> bool {
  host(base_url).is_some_and(|h| h == "pollinations.ai" || h.ends_with(".pollinations.ai"))
}

/// Parse a complete JSON answer or the first valid object/array embedded in prose.
pub fn extract_json(text: &str) -> Option<Value> {
  let trimmed = text.trim();
  if let Ok(value) = serde_json::from_str::<Value>(trimmed) {
    return Some(value);
  }
  // Bound candidate scans; indices from char_indices are always UTF-8 boundaries.
  for (start, _) in trimmed
    .char_indices()
    .filter(|(_, c)| matches!(c, '{' | '['))
    .take(128)
  {
    let mut values = serde_json::Deserializer::from_str(&trimmed[start..]).into_iter::<Value>();
    if let Some(Ok(value @ (Value::Array(_) | Value::Object(_)))) = values.next() {
      return Some(value);
    }
  }
  None
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn detects_endpoint_by_host_not_by_path_or_prefix() {
    assert!(is_local("http://localhost:1234/v1"));
    assert!(is_local("http://[::1]:1234/v1"));
    assert!(is_free("https://text.pollinations.ai/openai"));
    for s in [
      "https://localhost.attacker.test/v1",
      "https://attacker.test/?q=localhost",
      "https://pollinations.ai.attacker.test",
      "https://attacker.test/pollinations.ai",
      "file://localhost/",
      "not a url",
    ] {
      assert!(!is_local(s), "{s}");
      assert!(!is_free(s), "{s}");
    }
  }
  #[test]
  fn key_binding_distinguishes_origin_not_path() {
    assert_eq!(
      endpoint_origin("https://EXAMPLE.com/v1"),
      endpoint_origin("https://example.com/other")
    );
    assert_ne!(
      endpoint_origin("https://example.com"),
      endpoint_origin("https://example.com:8443")
    );
    assert_ne!(
      endpoint_origin("https://example.com"),
      endpoint_origin("http://example.com")
    );
    assert_eq!(endpoint_origin("file://localhost/path"), None);
  }

  #[test]
  fn extracts_fenced_and_embedded_json_without_swallowing_trailing_text() {
    assert_eq!(
      extract_json("Ответ: ```json\n{\"steps\":[]}\n``` [note]"),
      Some(serde_json::json!({"steps":[]}))
    );
    assert_eq!(
      extract_json("[not json] then [1,2] after [note]"),
      Some(serde_json::json!([1, 2]))
    );
    assert_eq!(
      extract_json("{\"x\":\"} ]\"} trailing }"),
      Some(serde_json::json!({"x":"} ]"}))
    );
    assert_eq!(extract_json("nothing useful"), None);
    assert_eq!(extract_json(" 42 "), Some(serde_json::json!(42)));
  }
}
