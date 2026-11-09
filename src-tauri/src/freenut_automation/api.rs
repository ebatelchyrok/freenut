//! HTTP endpoints for scenarios and runs, plus Dolphin{anty}-compatible
//! profile start/stop so existing scripts keep working.
//!
//! Merged into the local API server, so the same Bearer token applies.

use super::runner::{self, RunRequest};
use super::scenario::{self, Scenario};
use axum::extract::{Path, Query};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::Duration;

type ApiResult = Result<Json<Value>, (StatusCode, Json<Value>)>;

fn fail(status: StatusCode, message: impl Into<String>) -> (StatusCode, Json<Value>) {
  (
    status,
    Json(json!({ "success": false, "error": message.into() })),
  )
}

fn bad_request(message: String) -> (StatusCode, Json<Value>) {
  let status = if message.contains("NOT_FOUND") || message.contains("not found") {
    StatusCode::NOT_FOUND
  } else {
    StatusCode::BAD_REQUEST
  };
  fail(status, message)
}

fn to_json<T: serde::Serialize>(value: T) -> ApiResult {
  serde_json::to_value(value)
    .map(Json)
    .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

pub fn router<S: Clone + Send + Sync + 'static>() -> Router<S> {
  Router::new()
    .route("/v1/scenarios", get(list_scenarios).post(create_scenario))
    .route(
      "/v1/scenarios/{id}",
      get(get_scenario)
        .put(update_scenario)
        .delete(delete_scenario),
    )
    .route("/v1/scenarios/{id}/run", post(run_scenario))
    .route("/v1/automation/execute", post(execute))
    .route("/v1/automation/runs", get(list_runs))
    .route("/v1/automation/runs/{id}", get(get_run))
    .route("/v1/automation/runs/{id}/cancel", post(cancel_run))
    .route("/v1.0/browser_profiles/{id}/start", get(dolphin_start))
    .route("/v1.0/browser_profiles/{id}/stop", get(dolphin_stop))
}

async fn list_scenarios() -> ApiResult {
  to_json(scenario::list_scenarios())
}

async fn get_scenario(Path(id): Path<String>) -> ApiResult {
  scenario::get_scenario(&id)
    .map_err(bad_request)
    .and_then(to_json)
}

async fn create_scenario(Json(scenario): Json<Scenario>) -> ApiResult {
  scenario::save_scenario(scenario)
    .map_err(bad_request)
    .and_then(to_json)
}

async fn update_scenario(Path(id): Path<String>, Json(mut scenario): Json<Scenario>) -> ApiResult {
  scenario.id = id;
  scenario::save_scenario(scenario)
    .map_err(bad_request)
    .and_then(to_json)
}

async fn delete_scenario(Path(id): Path<String>) -> ApiResult {
  scenario::delete_scenario(&id).map_err(bad_request)?;
  Ok(Json(json!({ "success": true })))
}

async fn run_scenario(Path(id): Path<String>, Json(mut request): Json<RunRequest>) -> ApiResult {
  request.scenario_id = Some(id);
  request.scenario = None;
  runner::start_run(request)
    .await
    .map_err(bad_request)
    .and_then(to_json)
}

#[derive(Deserialize)]
struct ExecuteRequest {
  #[serde(flatten)]
  run: RunRequest,
  /// Wait for the run to finish (default true).
  #[serde(default)]
  wait: Option<bool>,
  /// Give up waiting after this many seconds (default 600).
  #[serde(default)]
  timeout_sec: Option<u64>,
}

/// Run an inline or saved scenario. Waits for the result by default, so a
/// script gets extracted variables back in one call.
async fn execute(Json(request): Json<ExecuteRequest>) -> ApiResult {
  if request.wait.unwrap_or(true) {
    let timeout = Duration::from_secs(request.timeout_sec.unwrap_or(600).clamp(1, 24 * 3600));
    runner::run_and_wait(request.run, timeout)
      .await
      .map_err(bad_request)
      .and_then(to_json)
  } else {
    runner::start_run(request.run)
      .await
      .map_err(bad_request)
      .and_then(to_json)
  }
}

async fn list_runs() -> ApiResult {
  // Logs can be long; the list carries the summary only.
  let runs: Vec<Value> = runner::list_runs()
    .into_iter()
    .map(|run| {
      let mut value = serde_json::to_value(&run).unwrap_or(Value::Null);
      if let Some(profiles) = value.get_mut("profiles").and_then(Value::as_array_mut) {
        for p in profiles {
          if let Some(obj) = p.as_object_mut() {
            obj.remove("logs");
          }
        }
      }
      value
    })
    .collect();
  Ok(Json(Value::Array(runs)))
}

async fn get_run(Path(id): Path<String>) -> ApiResult {
  runner::get_run(&id)
    .ok_or_else(|| fail(StatusCode::NOT_FOUND, "Run not found"))
    .and_then(to_json)
}

async fn cancel_run(Path(id): Path<String>) -> ApiResult {
  runner::cancel_run(&id).map_err(bad_request)?;
  Ok(Json(json!({ "success": true })))
}

fn flag(query: &HashMap<String, String>, name: &str) -> bool {
  query
    .get(name)
    .map(|v| matches!(v.as_str(), "1" | "true" | "yes" | ""))
    .unwrap_or(false)
}

fn find_profile(id: &str) -> Result<crate::profile::BrowserProfile, (StatusCode, Json<Value>)> {
  crate::profile::ProfileManager::instance()
    .list_profiles()
    .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .into_iter()
    .find(|p| p.id.to_string() == id || p.name == id)
    .ok_or_else(|| fail(StatusCode::NOT_FOUND, "Profile not found"))
}

/// `GET /v1.0/browser_profiles/{id}/start?automation=1&headless=1`, like
/// Dolphin{anty}'s local API. Connect with
/// `ws://127.0.0.1:{port}{wsEndpoint}`: WebDriver BiDi for Camoufox
/// (Puppeteer with `protocol: "webDriverBiDi"`, Selenium 4), CDP for Wayfern.
async fn dolphin_start(
  Path(id): Path<String>,
  Query(query): Query<HashMap<String, String>>,
) -> ApiResult {
  let app =
    super::app().ok_or_else(|| fail(StatusCode::SERVICE_UNAVAILABLE, "App is not ready"))?;
  let profile = find_profile(&id)?;
  if profile.is_cross_os() {
    return Err(fail(StatusCode::BAD_REQUEST, "Profile is for another OS"));
  }
  let headless = flag(&query, "headless");
  let is_camoufox = profile.browser == "camoufox";
  let port = match crate::browser_tabs::local_port(&profile).await {
    Some(port) => port,
    None => {
      let port = {
        let listener = std::net::TcpListener::bind("127.0.0.1:0")
          .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        listener
          .local_addr()
          .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
          .port()
      };
      crate::team_lock::acquire_team_lock_if_needed(&profile)
        .await
        .map_err(|e| fail(StatusCode::CONFLICT, e))?;
      crate::browser_runner::launch_browser_profile_impl(
        app,
        profile.clone(),
        None,
        crate::browser_runner::LaunchOptions::automation(Some(port), headless),
      )
      .await
      .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e))?;
      port
    }
  };
  let ws_endpoint = if is_camoufox {
    "/session".to_string()
  } else {
    // Chromium: resolve the browser target like Dolphin returns it.
    let version: Option<Value> = async {
      reqwest::Client::new()
        .get(format!("http://127.0.0.1:{port}/json/version"))
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()
    }
    .await;
    version
      .as_ref()
      .and_then(|v| v.get("webSocketDebuggerUrl"))
      .and_then(Value::as_str)
      .and_then(|url| url.find("/devtools/").map(|i| url[i..].to_string()))
      .unwrap_or_else(|| "/devtools/browser".to_string())
  };
  Ok(Json(json!({
    "success": true,
    "automation": {
      "port": port,
      "wsEndpoint": ws_endpoint,
      "protocol": if is_camoufox { "webDriverBiDi" } else { "cdp" },
    },
  })))
}

async fn dolphin_stop(Path(id): Path<String>) -> ApiResult {
  let app =
    super::app().ok_or_else(|| fail(StatusCode::SERVICE_UNAVAILABLE, "App is not ready"))?;
  let profile = find_profile(&id)?;
  crate::browser_runner::kill_browser_profile(app, profile)
    .await
    .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e))?;
  Ok(Json(json!({ "success": true })))
}
