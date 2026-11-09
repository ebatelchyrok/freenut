//! The bridge between the FreeNut Accounts extension and the app.
//!
//! A tiny HTTP server on 127.0.0.1 (random port) lets a running Camoufox
//! profile's extension read the profile's accounts live, so edits in the app
//! reach the browser without a relaunch, and hand back the logins typed into
//! the browser, which land in Accounts linked to that profile.
//!
//! Every request needs the token baked into that profile's copy of the
//! extension for this launch; a token only sees its own profile's accounts
//! and dies when the browser exits. No CORS headers are sent, so a web page
//! can't read a response even if it guesses the port, and requests whose Host
//! isn't the bridge's own address are refused (DNS rebinding).

use axum::{
  extract::{Request, State},
  http::{header, HeaderMap, StatusCode},
  middleware::{self, Next},
  response::{IntoResponse, Response},
  routing::{get, post},
  Json, Router,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

struct Session {
  profile_id: String,
  /// Accounts this launch created, which its popup may still undo.
  created: Vec<String>,
}

static PORT: Mutex<Option<u16>> = Mutex::new(None);
static SESSIONS: LazyLock<Mutex<HashMap<String, Session>>> =
  LazyLock::new(|| Mutex::new(HashMap::new()));

fn sessions() -> std::sync::MutexGuard<'static, HashMap<String, Session>> {
  SESSIONS.lock().unwrap_or_else(|e| e.into_inner())
}

fn random_token() -> String {
  use rand::Rng;
  let mut rng = rand::rng();
  let mut bytes = [0u8; 24];
  rng.fill_bytes(&mut bytes);
  bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Start the server once; its port, or None when it can't listen.
pub fn ensure_started() -> Option<u16> {
  let mut port = PORT.lock().unwrap_or_else(|e| e.into_inner());
  if let Some(p) = *port {
    return Some(p);
  }
  let listener = match std::net::TcpListener::bind("127.0.0.1:0") {
    Ok(l) => l,
    Err(e) => {
      log::warn!("Accounts bridge could not listen err=\"{e}\"");
      return None;
    }
  };
  if let Err(e) = listener.set_nonblocking(true) {
    log::warn!("Accounts bridge could not listen err=\"{e}\"");
    return None;
  }
  let bound = listener.local_addr().ok()?.port();
  tauri::async_runtime::spawn(async move {
    let listener = match tokio::net::TcpListener::from_std(listener) {
      Ok(l) => l,
      Err(e) => {
        log::warn!("Accounts bridge stopped err=\"{e}\"");
        return;
      }
    };
    if let Err(e) = axum::serve(listener, router(bound)).await {
      log::warn!("Accounts bridge stopped err=\"{e}\"");
    }
  });
  *port = Some(bound);
  log::info!("Accounts bridge listening port={bound}");
  Some(bound)
}

/// A new token for one launch of the profile (the previous launch's tokens
/// stop working): the bridge address and the token, for the extension.
pub fn open_session(profile_id: &str) -> Option<(String, String)> {
  let port = ensure_started()?;
  let token = random_token();
  let mut all = sessions();
  all.retain(|_, s| s.profile_id != profile_id);
  all.insert(
    token.clone(),
    Session {
      profile_id: profile_id.to_string(),
      created: Vec::new(),
    },
  );
  Some((format!("http://127.0.0.1:{port}"), token))
}

/// The browser exited: its tokens stop working.
pub fn close_sessions(profile_id: &str) {
  sessions().retain(|_, s| s.profile_id != profile_id);
}

fn profile_of(headers: &HeaderMap) -> Option<(String, String)> {
  let token = headers
    .get(header::AUTHORIZATION)
    .and_then(|v| v.to_str().ok())
    .and_then(|v| v.strip_prefix("Bearer "))?
    .trim()
    .to_string();
  let all = sessions();
  all
    .get(&token)
    .map(|s| (token.clone(), s.profile_id.clone()))
}

fn router(port: u16) -> Router {
  Router::new()
    .route("/v1/state", get(state))
    .route("/v1/capture", post(capture))
    .route("/v1/status", post(status))
    .route("/v1/forget", post(forget))
    .route("/v1/alias/new", post(alias_new))
    .route("/v1/mail/code", get(mail_code))
    .layer(middleware::from_fn_with_state(port, guard))
    .with_state(port)
}

/// Refuse anything not addressed to the bridge itself or without a live token.
async fn guard(State(port): State<u16>, request: Request, next: Next) -> Response {
  let host_ok = request
    .headers()
    .get(header::HOST)
    .and_then(|v| v.to_str().ok())
    .is_some_and(|h| h == format!("127.0.0.1:{port}") || h == format!("localhost:{port}"));
  if !host_ok {
    return StatusCode::FORBIDDEN.into_response();
  }
  if profile_of(request.headers()).is_none() {
    return StatusCode::UNAUTHORIZED.into_response();
  }
  next.run(request).await
}

#[derive(Serialize)]
struct StateResponse {
  rev: u64,
  capture: crate::accounts::CaptureMode,
  accounts: Vec<serde_json::Value>,
  /// The profile's mail aliases (see `mail_hub`).
  aliases: Vec<serde_json::Value>,
  /// The profile's own 2FA keys.
  totp_keys: Vec<serde_json::Value>,
  /// Accounts this launch created (the popup offers to undo them).
  created: Vec<String>,
}

async fn state(headers: HeaderMap) -> Response {
  let Some((token, profile_id)) = profile_of(&headers) else {
    return StatusCode::UNAUTHORIZED.into_response();
  };
  let rev = crate::accounts::REV
    .load(std::sync::atomic::Ordering::Relaxed)
    .wrapping_add(crate::mail_hub::REV.load(std::sync::atomic::Ordering::Relaxed) << 20);
  let created = sessions()
    .get(&token)
    .map(|s| s.created.clone())
    .unwrap_or_default();
  let (accounts, aliases, totp_keys) = tokio::task::spawn_blocking(move || {
    (
      crate::accounts::extension_accounts(&profile_id),
      crate::mail_hub::extension_aliases(&profile_id),
      crate::accounts::extension_totp_keys(&profile_id),
    )
  })
  .await
  .unwrap_or_default();
  Json(StateResponse {
    rev,
    capture: crate::accounts::settings().capture,
    accounts,
    aliases,
    totp_keys,
    created,
  })
  .into_response()
}

fn error(status: StatusCode, message: impl Into<String>) -> Response {
  (status, Json(serde_json::json!({ "error": message.into() }))).into_response()
}

async fn capture(headers: HeaderMap, Json(input): Json<crate::accounts::CaptureInput>) -> Response {
  let Some((token, profile_id)) = profile_of(&headers) else {
    return StatusCode::UNAUTHORIZED.into_response();
  };
  if crate::accounts::settings().capture == crate::accounts::CaptureMode::Off {
    return error(StatusCode::CONFLICT, "Saving logins is off");
  }
  let pid = profile_id.clone();
  let result = tokio::task::spawn_blocking(move || crate::accounts::capture(&pid, &input)).await;
  match result {
    Ok(Ok(saved)) => {
      if saved.status == "created" {
        if let Some(s) = sessions().get_mut(&token) {
          s.created.push(saved.id.clone());
        }
      }
      if saved.status != "unchanged" {
        let _ = crate::events::emit(
          "account-captured",
          serde_json::json!({
            "profile_id": profile_id,
            "status": saved.status,
            "site": saved.site,
            "login": saved.login,
            "id": saved.id,
          }),
        );
      }
      Json(saved).into_response()
    }
    Ok(Err(e)) => error(StatusCode::UNPROCESSABLE_ENTITY, e),
    Err(e) => error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
  }
}

#[derive(Deserialize)]
struct StatusInput {
  id: String,
  status: String,
}

async fn status(headers: HeaderMap, Json(input): Json<StatusInput>) -> Response {
  let Some((_, profile_id)) = profile_of(&headers) else {
    return StatusCode::UNAUTHORIZED.into_response();
  };
  let result = tokio::task::spawn_blocking(move || {
    crate::accounts::set_status_for_profile(&profile_id, &input.id, &input.status)
  })
  .await;
  match result {
    Ok(Ok(())) => Json(serde_json::json!({ "ok": true })).into_response(),
    Ok(Err(e)) => error(StatusCode::NOT_FOUND, e),
    Err(e) => error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
  }
}

#[derive(Deserialize)]
struct ForgetInput {
  id: String,
}

/// Undo a login this launch saved (only those: the extension can't delete
/// accounts the person made in the app).
async fn forget(headers: HeaderMap, Json(input): Json<ForgetInput>) -> Response {
  let Some((token, _)) = profile_of(&headers) else {
    return StatusCode::UNAUTHORIZED.into_response();
  };
  let allowed = sessions()
    .get_mut(&token)
    .map(|s| {
      let had = s.created.contains(&input.id);
      s.created.retain(|id| id != &input.id);
      had
    })
    .unwrap_or(false);
  if !allowed {
    return error(
      StatusCode::FORBIDDEN,
      "Only logins saved in this session can be undone",
    );
  }
  let id = input.id.clone();
  match tokio::task::spawn_blocking(move || crate::accounts::delete(&[id])).await {
    Ok(Ok(())) => Json(serde_json::json!({ "ok": true })).into_response(),
    Ok(Err(e)) => error(StatusCode::INTERNAL_SERVER_ERROR, e),
    Err(e) => error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn sessions_are_per_launch() {
    let first = random_token();
    let second = random_token();
    assert_eq!(first.len(), 48);
    assert_ne!(first, second);
    {
      let mut all = sessions();
      all.insert(
        "a".into(),
        Session {
          profile_id: "p1".into(),
          created: vec![],
        },
      );
      all.insert(
        "b".into(),
        Session {
          profile_id: "p2".into(),
          created: vec![],
        },
      );
    }
    close_sessions("p1");
    let all = sessions();
    assert!(!all.contains_key("a"));
    assert!(all.contains_key("b"));
  }

  async fn request(port: u16, host: &str, token: Option<&str>, path: &str) -> (u16, String) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
      .await
      .unwrap();
    let auth = token
      .map(|t| format!("Authorization: Bearer {t}\r\n"))
      .unwrap_or_default();
    let head = format!("GET {path} HTTP/1.1\r\nHost: {host}\r\n{auth}Connection: close\r\n\r\n");
    stream.write_all(head.as_bytes()).await.unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).await.unwrap();
    let status = response
      .split_whitespace()
      .nth(1)
      .and_then(|s| s.parse().ok())
      .unwrap_or(0);
    (status, response)
  }

  #[tokio::test]
  async fn bridge_refuses_strangers() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move { axum::serve(listener, router(port)).await });
    sessions().insert(
      "bridge-test-token".into(),
      Session {
        profile_id: "33333333-3333-4333-8333-333333333333".into(),
        created: vec![],
      },
    );
    let own = format!("127.0.0.1:{port}");
    assert_eq!(request(port, &own, None, "/v1/state").await.0, 401);
    assert_eq!(request(port, &own, Some("wrong"), "/v1/state").await.0, 401);
    // DNS rebinding: a page's own host name pointing at 127.0.0.1.
    assert_eq!(
      request(
        port,
        "evil.example:80",
        Some("bridge-test-token"),
        "/v1/state"
      )
      .await
      .0,
      403
    );
    let (status, body) = request(port, &own, Some("bridge-test-token"), "/v1/state").await;
    assert_eq!(status, 200, "{body}");
    assert!(body.contains("\"capture\""), "{body}");
    assert!(
      !body
        .to_ascii_lowercase()
        .contains("access-control-allow-origin"),
      "{body}"
    );
  }

  #[test]
  fn token_comes_from_the_bearer_header() {
    sessions().insert(
      "tok".into(),
      Session {
        profile_id: "p9".into(),
        created: vec![],
      },
    );
    let mut headers = HeaderMap::new();
    headers.insert(header::AUTHORIZATION, "Bearer tok".parse().unwrap());
    assert_eq!(profile_of(&headers).map(|(_, p)| p).as_deref(), Some("p9"));
    headers.insert(header::AUTHORIZATION, "Bearer nope".parse().unwrap());
    assert!(profile_of(&headers).is_none());
  }
}

#[derive(serde::Deserialize, Default)]
struct AliasNewInput {
  /// "temp" (default), "plus" or "hme".
  #[serde(default)]
  kind: String,
  /// For "temp": the service ("mail.tm", "guerrilla"...).
  #[serde(default)]
  service: String,
  #[serde(default)]
  label: String,
}

/// The extension asks for a fresh alias for the profile's sign-up form.
async fn alias_new(headers: HeaderMap, Json(input): Json<AliasNewInput>) -> Response {
  let Some((_, profile_id)) = profile_of(&headers) else {
    return StatusCode::UNAUTHORIZED.into_response();
  };
  let kind = match input.kind.as_str() {
    "plus" | "hme" => input.kind.clone(),
    _ => "temp".to_string(),
  };
  let source_id = if kind == "temp" {
    String::new()
  } else {
    match crate::mail_hub::source_list() {
      Ok(list) => list
        .into_iter()
        .find(|s| kind == "plus" || (s.kind == "icloud" && s.has_icloud_cookies))
        .map(|s| s.id)
        .unwrap_or_default(),
      Err(e) => return error(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
  };
  let request = crate::mail_hub::CreateRequest {
    kind,
    source_id,
    service: input.service,
    label: input.label,
    profile_ids: vec![profile_id],
    count: 1,
    ..Default::default()
  };
  match crate::mail_hub::alias_create(request).await {
    Ok(list) => match list.first() {
      Some(alias) => Json(serde_json::json!({
        "id": alias.id,
        "address": alias.address,
        "kind": alias.kind,
        "label": alias.label,
      }))
      .into_response(),
      None => error(StatusCode::INTERNAL_SERVER_ERROR, "No alias was created"),
    },
    Err(e) => error(StatusCode::CONFLICT, e),
  }
}

/// The newest confirmation code or link that came to the profile's aliases.
async fn mail_code(headers: HeaderMap) -> Response {
  let Some((_, profile_id)) = profile_of(&headers) else {
    return StatusCode::UNAUTHORIZED.into_response();
  };
  match crate::mail_hub::latest_code_for_profile(&profile_id).await {
    Ok(Some((address, letter))) => Json(serde_json::json!({
      "address": address,
      "subject": letter.subject,
      "from": letter.from,
      "code": letter.code,
      "link": letter.link,
    }))
    .into_response(),
    Ok(None) => Json(serde_json::json!({ "code": "", "link": "" })).into_response(),
    Err(e) => error(StatusCode::CONFLICT, e),
  }
}
