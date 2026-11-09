//! Local schedules: run a scenario on its profiles every N minutes, or daily
//! at set times on chosen weekdays. Everything runs on this machine; the app
//! only has to be open (it can sit in the tray).

use std::sync::{LazyLock, Mutex};

use chrono::{Datelike, Duration, Local, NaiveTime, TimeZone};
use serde::{Deserialize, Serialize};

use super::runner::{self, RunRequest};
use super::scenario::automation_dir;

const TICK_SECS: u64 = 20;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Schedule {
  #[serde(default)]
  pub id: String,
  #[serde(default)]
  pub name: String,
  #[serde(default = "yes")]
  pub enabled: bool,
  pub request: RunRequest,
  /// "interval" or "daily".
  #[serde(default = "interval_kind")]
  pub kind: String,
  #[serde(default)]
  pub interval_minutes: Option<u32>,
  /// Local times "HH:MM" for daily schedules.
  #[serde(default)]
  pub times: Vec<String>,
  /// ISO weekdays 1 (Monday) to 7 (Sunday); empty means every day.
  #[serde(default)]
  pub days: Vec<u8>,
  /// Skip a slot while the previous run of this schedule is still going.
  #[serde(default = "yes")]
  pub skip_if_running: bool,
  /// Unix ms.
  #[serde(default)]
  pub next_run_at: Option<i64>,
  #[serde(default)]
  pub last_run_at: Option<i64>,
  #[serde(default)]
  pub last_run_id: Option<String>,
  #[serde(default)]
  pub last_error: Option<String>,
}

fn yes() -> bool {
  true
}

fn interval_kind() -> String {
  "interval".to_string()
}

// Preserve malformed/unreadable files instead of interpreting them as an empty
// list and overwriting them at the next save. Restart after fixing the file.
static SCHEDULES: LazyLock<Mutex<Result<Vec<Schedule>, String>>> =
  LazyLock::new(|| Mutex::new(load()));

fn file() -> std::path::PathBuf {
  automation_dir().join("schedules.json")
}

fn load_from(path: &std::path::Path) -> Result<Vec<Schedule>, String> {
  match std::fs::read_to_string(path) {
    Ok(text) => serde_json::from_str(&text).map_err(|e| {
      format!(
        "Could not parse schedules file {}: {e}. File preserved; restore it and restart FreeNut.",
        path.display()
      )
    }),
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
    Err(e) => Err(format!(
      "Could not read schedules file {}: {e}. File preserved; fix access and restart FreeNut.",
      path.display()
    )),
  }
}

fn load() -> Result<Vec<Schedule>, String> {
  load_from(&file())
}

fn persist(schedules: &[Schedule]) -> Result<(), String> {
  let path = file();
  let json =
    serde_json::to_vec_pretty(schedules).map_err(|e| format!("Could not encode schedules: {e}"))?;
  super::storage::write_atomic(&path, &json)
    .map_err(|e| format!("Could not save schedules to {}: {e}", path.display()))
}

// Commit the in-memory snapshot only after the on-disk replacement succeeds.
fn commit_snapshot(
  current: &mut Vec<Schedule>,
  updated: Vec<Schedule>,
  write: impl FnOnce(&[Schedule]) -> Result<(), String>,
) -> Result<(), String> {
  write(&updated)?;
  *current = updated;
  Ok(())
}

fn parse_time(value: &str) -> Option<NaiveTime> {
  NaiveTime::parse_from_str(value.trim(), "%H:%M").ok()
}

/// The first slot strictly after `after_ms`, in local time.
pub fn next_slot(schedule: &Schedule, after_ms: i64) -> Option<i64> {
  match schedule.kind.as_str() {
    "daily" => {
      let times: Vec<NaiveTime> = schedule
        .times
        .iter()
        .filter_map(|t| parse_time(t))
        .collect();
      if times.is_empty() {
        return None;
      }
      let after = Local.timestamp_millis_opt(after_ms).single()?;
      // Eight days covers every weekday set.
      for offset in 0..8 {
        let date = after.date_naive() + Duration::days(offset);
        let weekday = date.weekday().number_from_monday() as u8;
        if !schedule.days.is_empty() && !schedule.days.contains(&weekday) {
          continue;
        }
        let mut slots: Vec<i64> = times
          .iter()
          .filter_map(|time| {
            Local
              .from_local_datetime(&date.and_time(*time))
              .earliest()
              .map(|dt| dt.timestamp_millis())
          })
          .filter(|ms| *ms > after_ms)
          .collect();
        slots.sort_unstable();
        if let Some(first) = slots.first() {
          return Some(*first);
        }
      }
      None
    }
    _ => {
      let minutes = schedule.interval_minutes.unwrap_or(60).max(1) as i64;
      Some(after_ms + minutes * 60_000)
    }
  }
}

fn now_ms() -> i64 {
  Local::now().timestamp_millis()
}

fn validate(schedule: &Schedule) -> Result<(), String> {
  if schedule.request.scenario_id.is_none() && schedule.request.scenario.is_none() {
    return Err("schedule needs a scenario".to_string());
  }
  if schedule.request.profile_ids.is_empty() {
    return Err("schedule needs at least one profile".to_string());
  }
  match schedule.kind.as_str() {
    "interval" => {
      if schedule.interval_minutes.unwrap_or(0) == 0 {
        return Err("interval must be at least 1 minute".to_string());
      }
    }
    "daily" => {
      if schedule.times.iter().filter_map(|t| parse_time(t)).count() == 0 {
        return Err("add at least one time as HH:MM".to_string());
      }
      if schedule.days.iter().any(|d| !(1..=7).contains(d)) {
        return Err("weekdays are 1 (Monday) to 7 (Sunday)".to_string());
      }
    }
    other => return Err(format!("unknown schedule kind '{other}'")),
  }
  Ok(())
}

pub fn list() -> Result<Vec<Schedule>, String> {
  SCHEDULES.lock().map_err(|e| e.to_string())?.clone()
}

pub fn save(mut schedule: Schedule) -> Result<Schedule, String> {
  validate(&schedule)?;
  if schedule.id.is_empty() {
    schedule.id = uuid::Uuid::new_v4().to_string();
  }
  if schedule.name.trim().is_empty() {
    schedule.name = "Schedule".to_string();
  }
  schedule.times = schedule
    .times
    .iter()
    .filter_map(|t| parse_time(t).map(|t| t.format("%H:%M").to_string()))
    .collect();
  schedule.days.sort_unstable();
  schedule.days.dedup();
  schedule.next_run_at = if schedule.enabled {
    next_slot(&schedule, now_ms())
  } else {
    None
  };
  let mut store = SCHEDULES.lock().map_err(|e| e.to_string())?;
  let schedules = store.as_mut().map_err(|e| e.clone())?;
  let mut updated = schedules.clone();
  match updated.iter_mut().find(|s| s.id == schedule.id) {
    Some(existing) => {
      schedule.last_run_at = existing.last_run_at;
      schedule.last_run_id = existing.last_run_id.clone();
      schedule.last_error = existing.last_error.clone();
      *existing = schedule.clone();
    }
    None => updated.push(schedule.clone()),
  }
  commit_snapshot(schedules, updated, persist)?;
  Ok(schedule)
}

pub fn delete(id: &str) -> Result<(), String> {
  let mut store = SCHEDULES.lock().map_err(|e| e.to_string())?;
  let schedules = store.as_mut().map_err(|e| e.clone())?;
  let mut updated = schedules.clone();
  updated.retain(|s| s.id != id);
  commit_snapshot(schedules, updated, persist)?;
  Ok(())
}

fn run_is_active(run_id: Option<&str>) -> bool {
  run_id
    .and_then(runner::get_run)
    .is_some_and(|run| run.finished_at.is_none())
}

/// Start one schedule's run now and record it.
pub async fn fire(id: &str) -> Result<Schedule, String> {
  let schedule = list()?
    .into_iter()
    .find(|s| s.id == id)
    .ok_or_else(|| format!("schedule {id} not found"))?;
  let outcome = runner::start_run(schedule.request.clone()).await;
  let now = now_ms();
  let mut store = SCHEDULES.lock().map_err(|e| e.to_string())?;
  let schedules = store.as_mut().map_err(|e| e.clone())?;
  let Some(entry) = schedules.iter_mut().find(|s| s.id == id) else {
    return Err(format!("schedule {id} not found"));
  };
  entry.last_run_at = Some(now);
  match &outcome {
    Ok(run) => {
      entry.last_run_id = Some(run.id.clone());
      entry.last_error = None;
    }
    Err(e) => entry.last_error = Some(e.clone()),
  }
  if entry.enabled {
    entry.next_run_at = next_slot(entry, now);
  }
  let updated = entry.clone();
  if let Err(e) = persist(schedules) {
    // The run may already have started. Keep its state in memory to avoid an
    // immediate duplicate and make the partial success explicit to the caller.
    return Err(match &outcome {
      Ok(run) => format!(
        "Run {} started, but schedule state was not saved: {e}",
        run.id
      ),
      Err(run_error) => format!("Run failed: {run_error}; schedule state was not saved: {e}"),
    });
  }
  outcome.map(|_| updated)
}

async fn tick() {
  let now = now_ms();
  let due: Vec<Schedule> = match list() {
    Ok(schedules) => schedules,
    Err(e) => {
      log::warn!("Automation schedules unavailable: {e}");
      return;
    }
  }
  .into_iter()
  .filter(|s| s.enabled && s.next_run_at.is_some_and(|at| at <= now))
  .collect();
  for schedule in due {
    if schedule.skip_if_running && run_is_active(schedule.last_run_id.as_deref()) {
      log::info!(
        "Automation schedule skipped, previous run still going schedule={}",
        schedule.id
      );
      if let Ok(mut store) = SCHEDULES.lock() {
        if let Ok(schedules) = store.as_mut() {
          if let Some(entry) = schedules.iter_mut().find(|s| s.id == schedule.id) {
            entry.next_run_at = next_slot(entry, now);
          }
          if let Err(e) = persist(schedules) {
            log::warn!("{e}");
          }
        }
      }
      continue;
    }
    log::info!(
      "Automation schedule firing schedule={} name=\"{}\"",
      schedule.id,
      schedule.name
    );
    if let Err(e) = fire(&schedule.id).await {
      log::warn!(
        "Automation schedule run failed schedule={} err=\"{e}\"",
        schedule.id
      );
    }
  }
}

/// Start the background loop. Slots missed while the app was closed are not
/// replayed: each schedule moves on to its next slot.
pub fn start() {
  {
    let now = now_ms();
    if let Ok(mut store) = SCHEDULES.lock() {
      if let Ok(schedules) = store.as_mut() {
        let mut changed = false;
        for schedule in schedules.iter_mut().filter(|s| s.enabled) {
          if schedule.next_run_at.is_none_or(|at| at < now - 60_000) {
            schedule.next_run_at = next_slot(schedule, now);
            changed = true;
          }
        }
        if changed {
          if let Err(e) = persist(schedules) {
            log::warn!("{e}");
          }
        }
      } else if let Err(e) = store.as_ref() {
        log::warn!("Automation schedules unavailable: {e}");
      }
    }
  }
  tauri::async_runtime::spawn(async {
    loop {
      tokio::time::sleep(std::time::Duration::from_secs(TICK_SECS)).await;
      tick().await;
    }
  });
}

#[cfg(test)]
mod tests {
  use super::*;

  fn schedule(kind: &str) -> Schedule {
    Schedule {
      id: "s".into(),
      name: "s".into(),
      enabled: true,
      request: RunRequest {
        scenario_id: Some("x".into()),
        profile_ids: vec!["p".into()],
        ..Default::default()
      },
      kind: kind.into(),
      interval_minutes: Some(30),
      times: vec!["09:00".into(), "18:30".into()],
      days: vec![],
      skip_if_running: true,
      next_run_at: None,
      last_run_at: None,
      last_run_id: None,
      last_error: None,
    }
  }

  #[test]
  fn failed_commit_leaves_live_state_unchanged() {
    let mut current = vec![schedule("interval")];
    let mut changed = schedule("interval");
    changed.name = "changed".into();
    let result = commit_snapshot(&mut current, vec![changed], |_| Err("disk full".into()));
    assert!(result.is_err());
    assert_eq!(current[0].name, "s");
  }

  #[test]
  fn missing_is_empty_but_corrupt_schedule_file_is_preserved() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("schedules.json");
    assert!(load_from(&path).unwrap().is_empty());
    std::fs::write(&path, b"broken {").unwrap();
    assert!(load_from(&path).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), b"broken {");
  }

  #[test]
  fn interval_slots_follow_the_last_one() {
    assert_eq!(
      next_slot(&schedule("interval"), 1_000),
      Some(1_000 + 30 * 60_000)
    );
  }

  #[test]
  fn daily_slots_pick_the_next_listed_time() {
    let s = schedule("daily");
    let morning = Local
      .with_ymd_and_hms(2030, 1, 7, 8, 0, 0)
      .unwrap()
      .timestamp_millis();
    let expected = Local
      .with_ymd_and_hms(2030, 1, 7, 9, 0, 0)
      .unwrap()
      .timestamp_millis();
    assert_eq!(next_slot(&s, morning), Some(expected));
    let evening = Local
      .with_ymd_and_hms(2030, 1, 7, 19, 0, 0)
      .unwrap()
      .timestamp_millis();
    let tomorrow = Local
      .with_ymd_and_hms(2030, 1, 8, 9, 0, 0)
      .unwrap()
      .timestamp_millis();
    assert_eq!(next_slot(&s, evening), Some(tomorrow));
  }

  #[test]
  fn weekdays_limit_daily_slots() {
    // 2030-01-07 is a Monday; only Fridays allowed.
    let mut s = schedule("daily");
    s.days = vec![5];
    let monday = Local
      .with_ymd_and_hms(2030, 1, 7, 8, 0, 0)
      .unwrap()
      .timestamp_millis();
    let friday = Local
      .with_ymd_and_hms(2030, 1, 11, 9, 0, 0)
      .unwrap()
      .timestamp_millis();
    assert_eq!(next_slot(&s, monday), Some(friday));
  }

  #[test]
  fn validation_rejects_empty_schedules() {
    let mut s = schedule("daily");
    s.times = vec!["25:00".into()];
    assert!(validate(&s).is_err());
    let mut s = schedule("interval");
    s.request.profile_ids.clear();
    assert!(validate(&s).is_err());
  }
}
