//! Xray-core JSON → share links.
//!
//! People paste what their panel or another client exported: a whole Xray
//! `config.json`, one outbound object, a list of either, or a v2rayN-style
//! `{ "remarks": …, "outbounds": […] }`. Every proxy outbound in it becomes
//! the share link FreeNut already stores and validates, so the JSON path
//! cannot accept anything the link path would refuse.

use serde_json::Value;
use url::form_urlencoded::Serializer;

use super::{parse_share_link, XrayError, XrayResult};

const PROTOCOLS: &[&str] = &["vless", "vmess", "trojan", "hysteria", "hysteria2"];

/// Whether the text is a JSON object or array (so callers can try this before
/// the line-by-line formats; `[2001:db8::1]:3128` is not JSON).
pub fn looks_like_json(text: &str) -> bool {
  let trimmed = text.trim();
  (trimmed.starts_with('{') || trimmed.starts_with('['))
    && serde_json::from_str::<Value>(trimmed).is_ok()
}

/// Every proxy outbound of an Xray JSON document as a validated share link.
pub fn share_links_from_json(text: &str) -> XrayResult<Vec<String>> {
  let value: Value = serde_json::from_str(text.trim()).map_err(|_| XrayError::InvalidUri)?;
  let mut found = Vec::new();
  collect(&value, None, &mut found);
  let mut links = Vec::new();
  for (outbound, name) in found {
    if let Some(link) = outbound_link(outbound, name.as_deref())? {
      parse_share_link(&link)?;
      links.push(link);
    }
  }
  if links.is_empty() {
    return Err(XrayError::UnsupportedScheme);
  }
  Ok(links)
}

fn protocol_of(outbound: &Value) -> Option<String> {
  outbound
    .get("protocol")
    .and_then(Value::as_str)
    .map(str::to_ascii_lowercase)
    .filter(|p| PROTOCOLS.contains(&p.as_str()))
}

fn collect<'a>(
  value: &'a Value,
  label: Option<&'a str>,
  out: &mut Vec<(&'a Value, Option<String>)>,
) {
  match value {
    Value::Array(items) => {
      for item in items {
        collect(item, None, out);
      }
    }
    Value::Object(map) => {
      let label = ["remarks", "ps", "name"]
        .iter()
        .find_map(|key| map.get(*key).and_then(Value::as_str))
        .filter(|l| !l.trim().is_empty())
        .or(label);
      if let Some(Value::Array(outbounds)) = map.get("outbounds") {
        for outbound in outbounds {
          if protocol_of(outbound).is_some() {
            let tag = outbound
              .get("tag")
              .and_then(Value::as_str)
              .filter(|t| !matches!(*t, "proxy" | "out" | "outbound" | "direct"));
            out.push((outbound, label.or(tag).map(str::to_string)));
          }
        }
      } else if protocol_of(value).is_some() {
        let tag = map.get("tag").and_then(Value::as_str);
        out.push((value, label.or(tag).map(str::to_string)));
      } else if let Some(inner) = map.get("outbound") {
        collect(inner, label, out);
      }
    }
    _ => {}
  }
}

fn text(value: &Value, key: &str) -> Option<String> {
  match value.get(key)? {
    Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
    Value::Number(n) => Some(n.to_string()),
    _ => None,
  }
}

/// A string, or an array of strings joined by commas.
fn list(value: &Value, key: &str) -> Option<String> {
  match value.get(key)? {
    Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
    Value::Array(items) => {
      let joined = items
        .iter()
        .filter_map(Value::as_str)
        .collect::<Vec<_>>()
        .join(",");
      (!joined.is_empty()).then_some(joined)
    }
    _ => None,
  }
}

fn first<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
  value.get(key)?.as_array()?.first()
}

fn authority(host: &str) -> String {
  if host.contains(':') && !host.starts_with('[') {
    format!("[{host}]")
  } else {
    host.to_string()
  }
}

fn outbound_link(outbound: &Value, name: Option<&str>) -> XrayResult<Option<String>> {
  let Some(protocol) = protocol_of(outbound) else {
    return Ok(None);
  };
  let null = Value::Null;
  let settings = outbound.get("settings").unwrap_or(&null);
  let stream = outbound.get("streamSettings").unwrap_or(&null);
  // `vnext`/`servers` is the classic shape, the flat one the current docs show.
  let entry = first(settings, "vnext")
    .or_else(|| first(settings, "servers"))
    .unwrap_or(settings);
  let user = first(entry, "users").unwrap_or(entry);
  let address = text(entry, "address").ok_or(XrayError::MissingField("address"))?;
  let port = text(entry, "port").ok_or(XrayError::MissingField("port"))?;
  let mut query: Vec<(String, String)> = Vec::new();
  let secret;
  let scheme;
  match protocol.as_str() {
    "vless" => {
      scheme = "vless";
      secret = text(user, "id").ok_or(XrayError::MissingField("id"))?;
      match text(user, "encryption") {
        None => {}
        Some(e) if e == "none" => {}
        Some(_) => {
          return Err(XrayError::UnsupportedValue {
            field: "encryption",
            expected: "none",
          })
        }
      }
      query.push(("encryption".into(), "none".into()));
      if let Some(flow) = text(user, "flow") {
        query.push(("flow".into(), flow));
      }
    }
    "vmess" => {
      scheme = "vmess";
      secret = text(user, "id").ok_or(XrayError::MissingField("id"))?;
      if let Some(security) = text(user, "security") {
        query.push(("encryption".into(), security));
      }
    }
    "trojan" => {
      scheme = "trojan";
      secret = text(entry, "password")
        .or_else(|| text(user, "password"))
        .ok_or(XrayError::MissingField("password"))?;
    }
    _ => return hysteria_link(&address, &port, stream, name).map(Some),
  }
  stream_query(stream, &mut query);
  let mut link = format!(
    "{scheme}://{}@{}:{port}?{}",
    urlencoding::encode(&secret),
    authority(&address),
    Serializer::new(String::new()).extend_pairs(&query).finish()
  );
  if let Some(name) = name {
    link.push('#');
    link.push_str(&urlencoding::encode(name));
  }
  Ok(Some(link))
}

fn stream_query(stream: &Value, query: &mut Vec<(String, String)>) {
  let null = Value::Null;
  let network = text(stream, "network")
    .unwrap_or_else(|| "tcp".to_string())
    .to_ascii_lowercase();
  query.push(("type".into(), network.clone()));
  let security = text(stream, "security")
    .unwrap_or_else(|| "none".to_string())
    .to_ascii_lowercase();
  query.push(("security".into(), security.clone()));
  let mut put = |key: &str, value: Option<String>| {
    if let Some(value) = value {
      query.push((key.to_string(), value));
    }
  };
  match security.as_str() {
    "tls" => {
      let tls = stream.get("tlsSettings").unwrap_or(&null);
      put("sni", text(tls, "serverName"));
      put("alpn", list(tls, "alpn"));
      put("fp", text(tls, "fingerprint"));
      put("pcs", list(tls, "pinnedPeerCertSha256"));
      put("vcn", list(tls, "verifyPeerCertByName"));
    }
    "reality" => {
      let reality = stream.get("realitySettings").unwrap_or(&null);
      put("sni", text(reality, "serverName"));
      put("fp", text(reality, "fingerprint"));
      put("pbk", text(reality, "publicKey"));
      put("sid", text(reality, "shortId"));
      put("spx", text(reality, "spiderX"));
    }
    _ => {}
  }
  let section = |names: &[&str]| -> Value {
    names
      .iter()
      .find_map(|n| stream.get(*n))
      .cloned()
      .unwrap_or(Value::Null)
  };
  match network.as_str() {
    "ws" | "websocket" => {
      let ws = section(&["wsSettings"]);
      put("path", text(&ws, "path"));
      put(
        "host",
        text(&ws, "host").or_else(|| ws.get("headers").and_then(|h| text(h, "Host"))),
      );
    }
    "httpupgrade" => {
      let hu = section(&["httpupgradeSettings"]);
      put("path", text(&hu, "path"));
      put("host", text(&hu, "host"));
    }
    "xhttp" | "splithttp" => {
      let xh = section(&["xhttpSettings", "splithttpSettings"]);
      put("path", text(&xh, "path"));
      put("host", text(&xh, "host"));
      put("mode", text(&xh, "mode"));
      // Panels keep the tuning either in an `extra` object or as plain keys.
      let mut extra = match xh.get("extra") {
        Some(Value::Object(map)) => map.clone(),
        _ => serde_json::Map::new(),
      };
      if let Some(xmux) = xh.get("xmux") {
        extra
          .entry("xmux".to_string())
          .or_insert_with(|| xmux.clone());
      }
      if !extra.is_empty() {
        put("extra", Some(Value::Object(extra).to_string()));
      }
    }
    "grpc" => {
      let grpc = section(&["grpcSettings"]);
      put("serviceName", text(&grpc, "serviceName"));
      put("authority", text(&grpc, "authority"));
      if grpc.get("multiMode").and_then(Value::as_bool) == Some(true) {
        put("mode", Some("multi".to_string()));
      }
    }
    "tcp" | "raw" => {
      let tcp = section(&["rawSettings", "tcpSettings"]);
      if let Some(header) = tcp.get("header") {
        if let Some(kind) = text(header, "type") {
          if kind == "http" {
            let request = header.get("request").unwrap_or(&null);
            put("headerType", Some(kind));
            put("path", list(request, "path"));
            put("host", request.get("headers").and_then(|h| list(h, "Host")));
          } else if kind != "none" {
            put("headerType", Some(kind));
          }
        }
      }
    }
    _ => {}
  }
}

fn hysteria_link(
  address: &str,
  port: &str,
  stream: &Value,
  name: Option<&str>,
) -> XrayResult<String> {
  let null = Value::Null;
  let auth = stream
    .get("hysteriaSettings")
    .and_then(|h| text(h, "auth"))
    .ok_or(XrayError::MissingField("auth"))?;
  let tls = stream.get("tlsSettings").unwrap_or(&null);
  let mut query: Vec<(String, String)> = Vec::new();
  if let Some(sni) = text(tls, "serverName") {
    query.push(("sni".into(), sni));
  }
  if let Some(pins) = list(tls, "pinnedPeerCertSha256") {
    query.push(("pinSHA256".into(), pins));
  }
  let salamander = stream
    .get("finalmask")
    .and_then(|f| f.get("udp"))
    .and_then(Value::as_array)
    .and_then(|masks| {
      masks
        .iter()
        .find(|m| m.get("type").and_then(Value::as_str) == Some("salamander"))
    })
    .and_then(|m| m.get("settings"))
    .and_then(|s| text(s, "password"));
  if let Some(password) = salamander {
    query.push(("obfs".into(), "salamander".into()));
    query.push(("obfs-password".into(), password));
  }
  let mut link = format!(
    "hysteria2://{}@{}:{port}/?{}",
    urlencoding::encode(&auth),
    authority(address),
    Serializer::new(String::new()).extend_pairs(&query).finish()
  );
  if let Some(name) = name {
    link.push('#');
    link.push_str(&urlencoding::encode(name));
  }
  Ok(link)
}

#[cfg(test)]
mod tests {
  use super::*;

  const ID: &str = "6d6e21a1-4829-4d2b-bc7f-1b25707b61e4";

  #[test]
  fn a_whole_client_config_yields_its_proxy_outbounds() {
    let config = serde_json::json!({
      "remarks": "Node A",
      "inbounds": [{ "protocol": "socks", "port": 1080 }],
      "outbounds": [
        {
          "tag": "proxy",
          "protocol": "vless",
          "settings": { "vnext": [{ "address": "a.example.com", "port": 443,
            "users": [{ "id": ID, "encryption": "none", "flow": "xtls-rprx-vision" }] }] },
          "streamSettings": { "network": "tcp", "security": "reality",
            "realitySettings": { "serverName": "www.microsoft.com", "fingerprint": "chrome",
              "publicKey": "jNXHt1yRo0vDuchQlIP6Z0ZvjT3KtzVI-T4E7RoLJS0", "shortId": "ab" } }
        },
        { "tag": "direct", "protocol": "freedom" }
      ]
    });
    let links = share_links_from_json(&config.to_string()).unwrap();
    assert_eq!(links.len(), 1);
    let parsed = parse_share_link(&links[0]).unwrap();
    assert_eq!(parsed.config.address, "a.example.com");
    assert_eq!(parsed.name.as_deref(), Some("Node A"));
  }

  #[test]
  fn flat_settings_and_lists_work() {
    let one = serde_json::json!({
      "protocol": "vless",
      "settings": { "address": "b.example.com", "port": 443, "id": ID },
      "streamSettings": { "network": "ws", "security": "tls",
        "tlsSettings": { "serverName": "b.example.com", "alpn": ["h2", "http/1.1"] },
        "wsSettings": { "path": "/ws", "headers": { "Host": "b.example.com" } } }
    });
    let two = serde_json::json!({
      "protocol": "trojan",
      "settings": { "servers": [{ "address": "c.example.com", "port": 443, "password": "p w" }] },
      "streamSettings": { "network": "tcp", "security": "tls" }
    });
    let list = serde_json::json!([one, two]).to_string();
    assert_eq!(share_links_from_json(&list).unwrap().len(), 2);
  }

  #[test]
  fn hysteria_and_refusals() {
    let hy = serde_json::json!({
      "protocol": "hysteria",
      "settings": { "version": 2, "address": "h.example.com", "port": 8443 },
      "streamSettings": { "network": "hysteria", "hysteriaSettings": { "version": 2, "auth": "pw" },
        "security": "tls", "tlsSettings": { "serverName": "h.example.com" },
        "finalmask": { "udp": [{ "type": "salamander", "settings": { "password": "abcd" } }] } }
    });
    assert!(share_links_from_json(&hy.to_string()).unwrap()[0].starts_with("hysteria2://"));
    let kcp = serde_json::json!({
      "protocol": "vless",
      "settings": { "address": "k.example.com", "port": 443, "id": ID },
      "streamSettings": { "network": "kcp", "security": "none" }
    });
    assert!(share_links_from_json(&kcp.to_string()).is_err());
    assert!(share_links_from_json("{\"outbounds\": []}").is_err());
    assert!(share_links_from_json("nonsense").is_err());
  }
}
