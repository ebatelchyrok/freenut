//! iCloud "Hide My Email": create, list and switch off the random
//! `xxxx_yyy@icloud.com` addresses of an iCloud+ subscription.
//!
//! Apple has no public API for it; this talks to the same web service the
//! icloud.com page uses (as pyicloud does). It needs the cookies of a
//! signed-in icloud.com session, which the person pastes once (the browser's
//! "Cookie" header or a JSON cookie export). The session lasts weeks; when
//! Apple ends it the calls fail with a clear "sign in again" error.

use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE, COOKIE, ORIGIN, REFERER};
use serde_json::{json, Value};

const SETUP: &str = "https://setup.icloud.com/setup/ws/1";
const BUILD: &str = "2517Project37";
const MASTERING: &str = "2517B20";

/// An open connection to the service of one iCloud session.
pub struct Hme {
  client: reqwest::Client,
  root: String,
  query: Vec<(String, String)>,
  headers: HeaderMap,
}

/// `name=value; name2=value2` from what the person pasted: a Cookie header,
/// a JSON array of cookies (`name`/`value`), or Netscape lines.
pub fn cookie_header(input: &str) -> String {
  let input = input.trim();
  if input.starts_with('[') || input.starts_with('{') {
    if let Ok(value) = serde_json::from_str::<Value>(input) {
      let list = match &value {
        Value::Array(list) => list.clone(),
        Value::Object(o) => o
          .get("cookies")
          .and_then(Value::as_array)
          .cloned()
          .unwrap_or_default(),
        _ => Vec::new(),
      };
      let pairs: Vec<String> = list
        .iter()
        .filter_map(|c| {
          let domain = c
            .get("domain")
            .and_then(Value::as_str)
            .unwrap_or("icloud.com");
          if !domain.contains("icloud.com") && !domain.contains("apple.com") {
            return None;
          }
          Some(format!(
            "{}={}",
            c.get("name")?.as_str()?,
            c.get("value")?.as_str()?
          ))
        })
        .collect();
      return pairs.join("; ");
    }
  }
  if input.contains('\t') {
    let pairs: Vec<String> = input
      .lines()
      .filter(|l| !l.trim_start().starts_with('#'))
      .filter_map(|l| {
        let f: Vec<&str> = l.split('\t').collect();
        (f.len() >= 7 && (f[0].contains("icloud.com") || f[0].contains("apple.com")))
          .then(|| format!("{}={}", f[5], f[6].trim()))
      })
      .collect();
    return pairs.join("; ");
  }
  input
    .trim_start_matches("Cookie:")
    .trim_start_matches("cookie:")
    .trim()
    .replace(['\r', '\n'], "")
}

/// `url` with `query` appended (reqwest's own `query` is an optional feature).
fn with_query(url: &str, query: &[(String, String)]) -> String {
  match url::Url::parse_with_params(url, query.iter().map(|(k, v)| (k.as_str(), v.as_str()))) {
    Ok(parsed) => parsed.to_string(),
    Err(_) => url.to_string(),
  }
}

fn result_of(answer: &Value) -> Result<&Value, String> {
  if answer.get("success").and_then(Value::as_bool) == Some(true) {
    return Ok(answer.get("result").unwrap_or(&Value::Null));
  }
  let reason = answer
    .pointer("/error/errorMessage")
    .or_else(|| answer.pointer("/error/message"))
    .or_else(|| answer.get("reason"))
    .and_then(Value::as_str)
    .unwrap_or("the request was refused");
  Err(format!("iCloud: {reason}"))
}

impl Hme {
  pub async fn connect(client: reqwest::Client, cookies: &str) -> Result<Hme, String> {
    let cookie = cookie_header(cookies);
    if cookie.is_empty() {
      return Err("iCloud: the session cookies are empty".to_string());
    }
    let mut headers = HeaderMap::new();
    headers.insert(
      COOKIE,
      HeaderValue::from_str(&cookie)
        .map_err(|_| "iCloud: the cookies are not valid".to_string())?,
    );
    headers.insert(ORIGIN, HeaderValue::from_static("https://www.icloud.com"));
    headers.insert(REFERER, HeaderValue::from_static("https://www.icloud.com/"));
    headers.insert(
      CONTENT_TYPE,
      HeaderValue::from_static("text/plain;charset=UTF-8"),
    );
    let client_id = uuid::Uuid::new_v4().to_string().to_uppercase();
    let mut query = vec![
      ("clientBuildNumber".to_string(), BUILD.to_string()),
      ("clientMasteringNumber".to_string(), MASTERING.to_string()),
      ("clientId".to_string(), client_id),
    ];
    let response = client
      .post(with_query(&format!("{SETUP}/validate"), &query))
      .headers(headers.clone())
      .body("null")
      .send()
      .await
      .map_err(|e| format!("iCloud: {e}"))?;
    let status = response.status();
    if status.as_u16() == 421 || status.as_u16() == 401 || status.as_u16() == 403 {
      return Err(
        "iCloud: the session has ended; sign in to icloud.com and paste fresh cookies".to_string(),
      );
    }
    let data: Value = response.json().await.map_err(|_| {
      "iCloud: the session has ended; sign in to icloud.com and paste fresh cookies".to_string()
    })?;
    let root = data
      .pointer("/webservices/premiummailsettings/url")
      .and_then(Value::as_str)
      .ok_or("iCloud: Hide My Email is not available for this Apple ID (iCloud+ is required)")?
      .trim_end_matches('/')
      .to_string();
    if let Some(dsid) = data.pointer("/dsInfo/dsid").and_then(|v| {
      v.as_str()
        .map(str::to_string)
        .or_else(|| v.as_u64().map(|n| n.to_string()))
    }) {
      query.push(("dsid".to_string(), dsid));
    }
    Ok(Hme {
      client,
      root,
      query,
      headers,
    })
  }

  async fn call(&self, method: &str, path: &str, body: Value) -> Result<Value, String> {
    let url = with_query(&format!("{}{path}", self.root), &self.query);
    let request = if method == "GET" {
      self.client.get(url)
    } else {
      self.client.post(url).body(body.to_string())
    };
    let response = request
      .headers(self.headers.clone())
      .send()
      .await
      .map_err(|e| format!("iCloud: {e}"))?;
    let status = response.status().as_u16();
    if status == 401 || status == 421 {
      return Err(
        "iCloud: the session has ended; sign in to icloud.com and paste fresh cookies".to_string(),
      );
    }
    let answer: Value = response.json().await.unwrap_or(Value::Null);
    result_of(&answer).cloned()
  }

  /// A new address with the label, ready to receive letters.
  pub async fn create(&self, label: &str, note: &str) -> Result<HmeAddress, String> {
    let generated = self
      .call("POST", "/v1/hme/generate", json!({ "langCode": "en-us" }))
      .await?;
    let hme = generated
      .get("hme")
      .and_then(Value::as_str)
      .ok_or("iCloud: no address was generated")?
      .to_string();
    let label = if label.trim().is_empty() {
      "FreeNut"
    } else {
      label.trim()
    };
    let reserved = self
      .call(
        "POST",
        "/v1/hme/reserve",
        json!({ "hme": hme, "label": label, "note": note }),
      )
      .await?;
    let anonymous_id = reserved
      .pointer("/hme/anonymousId")
      .and_then(Value::as_str)
      .unwrap_or("")
      .to_string();
    Ok(HmeAddress {
      address: hme,
      anonymous_id,
      label: label.to_string(),
      active: true,
    })
  }

  pub async fn list(&self) -> Result<Vec<HmeAddress>, String> {
    let result = self.call("GET", "/v2/hme/list", Value::Null).await?;
    Ok(
      result
        .get("hmeEmails")
        .and_then(Value::as_array)
        .map(|list| {
          list
            .iter()
            .filter_map(|e| {
              Some(HmeAddress {
                address: e.get("hme")?.as_str()?.to_string(),
                anonymous_id: e
                  .get("anonymousId")
                  .and_then(Value::as_str)
                  .unwrap_or("")
                  .to_string(),
                label: e
                  .get("label")
                  .and_then(Value::as_str)
                  .unwrap_or("")
                  .to_string(),
                active: e.get("isActive").and_then(Value::as_bool).unwrap_or(true),
              })
            })
            .collect()
        })
        .unwrap_or_default(),
    )
  }

  /// Stop forwarding to the address (`delete` removes it for good).
  pub async fn deactivate(&self, anonymous_id: &str, delete: bool) -> Result<(), String> {
    self
      .call(
        "POST",
        "/v1/hme/deactivate",
        json!({ "anonymousId": anonymous_id }),
      )
      .await?;
    if delete {
      self
        .call(
          "POST",
          "/v1/hme/delete",
          json!({ "anonymousId": anonymous_id }),
        )
        .await?;
    }
    Ok(())
  }

  #[allow(dead_code)]
  pub async fn reactivate(&self, anonymous_id: &str) -> Result<(), String> {
    self
      .call(
        "POST",
        "/v1/hme/reactivate",
        json!({ "anonymousId": anonymous_id }),
      )
      .await
      .map(|_| ())
  }
}

#[derive(Debug, Clone)]
pub struct HmeAddress {
  pub address: String,
  pub anonymous_id: String,
  pub label: String,
  pub active: bool,
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn cookies_from_every_format() {
    assert_eq!(cookie_header("Cookie: a=1; b=2\n"), "a=1; b=2");
    let json = r#"[{"name":"a","value":"1","domain":".icloud.com"},{"name":"x","value":"9","domain":"other.com"}]"#;
    assert_eq!(cookie_header(json), "a=1");
    let netscape =
      ".icloud.com\tTRUE\t/\tTRUE\t0\tsess\tabc\n# comment\nother.com\tTRUE\t/\tTRUE\t0\tz\t1";
    assert_eq!(cookie_header(netscape), "sess=abc");
  }

  #[test]
  fn answers_are_checked() {
    let ok = json!({ "success": true, "result": { "hme": "a@icloud.com" } });
    assert_eq!(result_of(&ok).unwrap()["hme"], "a@icloud.com");
    let bad = json!({ "success": false, "error": { "errorMessage": "nope" } });
    assert!(result_of(&bad).unwrap_err().contains("nope"));
  }
}
