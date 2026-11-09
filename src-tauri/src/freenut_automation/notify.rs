//! Run reports to Telegram and/or any webhook (Discord, Slack, n8n, Make,
//! a script of your own) when an automation run ends. Sent straight from
//! this machine; nothing goes through a FreeNut server.

use serde::{Deserialize, Serialize};

use super::runner::RunState;
use super::scenario::automation_dir;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NotifySettings {
  #[serde(default)]
  pub telegram_bot_token: String,
  #[serde(default)]
  pub telegram_chat_id: String,
  #[serde(default)]
  pub webhook_url: String,
  /// "all", "problems" (failed, partial, cancelled) or "off".
  #[serde(default = "default_when")]
  pub notify_on: String,
}

fn default_when() -> String {
  "all".to_string()
}

fn file() -> std::path::PathBuf {
  automation_dir().join("notifications.json")
}

pub fn load() -> NotifySettings {
  std::fs::read_to_string(file())
    .ok()
    .and_then(|text| serde_json::from_str(&text).ok())
    .unwrap_or(NotifySettings {
      notify_on: default_when(),
      ..Default::default()
    })
}

pub fn save(settings: &NotifySettings) -> Result<(), String> {
  let path = file();
  if let Some(parent) = path.parent() {
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
  }
  let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
  std::fs::write(path, text).map_err(|e| e.to_string())
}

fn status_icon(status: &str) -> &'static str {
  match status {
    "completed" => "✅",
    "partial" => "⚠️",
    "cancelled" => "⏹",
    _ => "❌",
  }
}

pub fn summary(run: &RunState) -> String {
  let ok = run
    .profiles
    .iter()
    .filter(|p| p.status == "success")
    .count();
  let failed: Vec<&str> = run
    .profiles
    .iter()
    .filter(|p| p.status == "failed")
    .map(|p| p.profile_name.as_str())
    .collect();
  let secs = run
    .finished_at
    .unwrap_or(run.started_at)
    .saturating_sub(run.started_at);
  let mut text = format!(
    "{} FreeNut: {}\n{} / {} OK, {} failed, {}m {}s",
    status_icon(&run.status),
    run.scenario_name,
    ok,
    run.profiles.len(),
    failed.len(),
    secs / 60,
    secs % 60
  );
  if !failed.is_empty() {
    let shown: Vec<&str> = failed.iter().take(10).copied().collect();
    text.push_str(&format!("\nFailed: {}", shown.join(", ")));
    if failed.len() > shown.len() {
      text.push_str(&format!(" +{}", failed.len() - shown.len()));
    }
  }
  text
}

fn wants(settings: &NotifySettings, status: &str) -> bool {
  match settings.notify_on.as_str() {
    "off" => false,
    "problems" => status != "completed",
    _ => true,
  }
}

async fn send(settings: &NotifySettings, text: &str, run: Option<&RunState>) -> Result<(), String> {
  let client = reqwest::Client::builder()
    .timeout(std::time::Duration::from_secs(20))
    .build()
    .map_err(|e| e.to_string())?;
  let mut sent = false;
  if !settings.telegram_bot_token.trim().is_empty() && !settings.telegram_chat_id.trim().is_empty()
  {
    let url = format!(
      "https://api.telegram.org/bot{}/sendMessage",
      settings.telegram_bot_token.trim()
    );
    let response = client
      .post(url)
      .json(&serde_json::json!({
        "chat_id": settings.telegram_chat_id.trim(),
        "text": text,
        "disable_web_page_preview": true,
      }))
      .send()
      .await
      .map_err(|e| format!("Telegram: {e}"))?;
    if !response.status().is_success() {
      let body = response.text().await.unwrap_or_default();
      return Err(format!(
        "Telegram: {}",
        body.chars().take(200).collect::<String>()
      ));
    }
    sent = true;
  }
  let webhook = settings.webhook_url.trim();
  if !webhook.is_empty() {
    // `text` suits Slack-style hooks, `content` suits Discord.
    let response = client
      .post(webhook)
      .json(&serde_json::json!({ "text": text, "content": text, "run": run }))
      .send()
      .await
      .map_err(|e| format!("Webhook: {e}"))?;
    if !response.status().is_success() {
      return Err(format!("Webhook: HTTP {}", response.status()));
    }
    sent = true;
  }
  if sent {
    Ok(())
  } else {
    Err("no Telegram chat or webhook configured".to_string())
  }
}

/// Called by the runner when a run ends.
pub fn run_finished(run: RunState) {
  let settings = load();
  if !wants(&settings, &run.status) {
    return;
  }
  if settings.webhook_url.trim().is_empty()
    && (settings.telegram_bot_token.trim().is_empty()
      || settings.telegram_chat_id.trim().is_empty())
  {
    return;
  }
  tauri::async_runtime::spawn(async move {
    if let Err(e) = send(&settings, &summary(&run), Some(&run)).await {
      log::warn!("Automation run report not sent run={} err=\"{e}\"", run.id);
    }
  });
}

/// For the settings form's "Send test" button.
pub async fn send_test(settings: &NotifySettings) -> Result<(), String> {
  send(settings, "✅ FreeNut: test notification", None).await
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn problems_only_skips_clean_runs() {
    let settings = NotifySettings {
      notify_on: "problems".into(),
      ..Default::default()
    };
    assert!(!wants(&settings, "completed"));
    assert!(wants(&settings, "partial"));
    let off = NotifySettings {
      notify_on: "off".into(),
      ..Default::default()
    };
    assert!(!wants(&off, "failed"));
  }
}
