//! FreeNut: cookies of Camoufox (Firefox) profiles.
//!
//! Reads go straight to `cookies.sqlite`. Writes go there too when the store
//! already holds cookies, because then its `expiry` unit (seconds in older
//! Firefox, milliseconds in newer) can be read off the data. A profile whose
//! store is missing or empty is started headless for a moment and gets its
//! cookies through WebDriver BiDi `storage.setCookie`, so Firefox itself
//! writes them in whatever schema it uses.

use crate::cookie_manager::{CookieWriteCounts, CookieWriteMode, DomainCount, UnifiedCookie};
use crate::profile::BrowserProfile;
use rusqlite::{params, Connection, OpenFlags};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Anything above this is milliseconds: 1e11 seconds is the year 5138.
const MS_THRESHOLD: i64 = 100_000_000_000;
/// Imported session cookies live this long, so they survive a restart.
const SESSION_LIFETIME_SECS: i64 = 30 * 86400;

pub fn cookie_path(profile_data_path: &Path) -> PathBuf {
  profile_data_path.join("cookies.sqlite")
}

fn now_secs() -> i64 {
  std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|d| d.as_secs() as i64)
    .unwrap_or(0)
}

/// Open for reading. Tries a normal read-only connection first (sees the WAL
/// of a running browser), then an immutable snapshot that needs no lock.
fn open_readonly(db_path: &Path) -> Result<Connection, String> {
  let normal = Connection::open_with_flags(
    db_path,
    OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
  )
  .and_then(|conn| {
    conn.query_row("SELECT COUNT(*) FROM moz_cookies", [], |r| {
      r.get::<_, i64>(0)
    })?;
    Ok(conn)
  });
  if let Ok(conn) = normal {
    return Ok(conn);
  }
  let path = db_path.to_string_lossy();
  if path.contains('?') || path.contains('#') {
    return Err("profile path contains a reserved URI character".to_string());
  }
  Connection::open_with_flags(
    format!("file:{path}?mode=ro&immutable=1"),
    OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX,
  )
  .map_err(|e| e.to_string())
}

/// Whether `expiry` holds milliseconds. `None` when the store is empty.
fn expiry_in_ms(conn: &Connection) -> Option<bool> {
  conn
    .query_row("SELECT MAX(expiry) FROM moz_cookies", [], |r| {
      r.get::<_, Option<i64>>(0)
    })
    .ok()
    .flatten()
    .map(|max| max > MS_THRESHOLD)
}

/// Firefox: 0 none, 1 lax, 2 strict, 256 unset. Unified (Chromium): -1
/// unspecified, 0 none, 1 lax, 2 strict. A non-secure "none" can only be a
/// cookie that never had the attribute.
fn same_site_from_firefox(value: i32, secure: bool) -> i32 {
  match value {
    0 if secure => 0,
    1 => 1,
    2 => 2,
    _ => -1,
  }
}

fn same_site_to_firefox(value: i32) -> i32 {
  match value {
    1 => 1,
    2 => 2,
    _ => 0,
  }
}

pub fn read(db_path: &Path) -> Result<Vec<UnifiedCookie>, String> {
  let conn = open_readonly(db_path)?;
  let ms = expiry_in_ms(&conn).unwrap_or(false);
  let mut stmt = conn
    .prepare(
      "SELECT name, value, host, path, expiry, isSecure, isHttpOnly, sameSite,
              creationTime, lastAccessed
       FROM moz_cookies WHERE originAttributes = ''",
    )
    .map_err(|e| format!("Failed to prepare statement: {e}"))?;
  let rows = stmt
    .query_map([], |row| {
      let secure = row.get::<_, Option<i32>>(5)?.unwrap_or(0) != 0;
      let expiry = row.get::<_, Option<i64>>(4)?.unwrap_or(0);
      Ok(UnifiedCookie {
        name: row.get::<_, Option<String>>(0)?.unwrap_or_default(),
        value: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
        domain: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
        path: row
          .get::<_, Option<String>>(3)?
          .unwrap_or_else(|| "/".to_string()),
        expires: if ms { expiry / 1000 } else { expiry },
        is_secure: secure,
        is_http_only: row.get::<_, Option<i32>>(6)?.unwrap_or(0) != 0,
        same_site: same_site_from_firefox(row.get::<_, Option<i32>>(7)?.unwrap_or(0), secure),
        creation_time: row.get::<_, Option<i64>>(8)?.unwrap_or(0) / 1_000_000,
        last_accessed: row.get::<_, Option<i64>>(9)?.unwrap_or(0) / 1_000_000,
      })
    })
    .map_err(|e| format!("Failed to query cookies: {e}"))?;
  rows
    .collect::<Result<Vec<_>, _>>()
    .map_err(|e| format!("Failed to read cookies: {e}"))
}

pub fn stats(db_path: &Path) -> Result<(usize, Vec<DomainCount>), String> {
  let conn = open_readonly(db_path)?;
  let total: i64 = conn
    .query_row("SELECT COUNT(*) FROM moz_cookies", [], |r| r.get(0))
    .map_err(|e| e.to_string())?;
  let mut stmt = conn
    .prepare(
      "SELECT host, COUNT(*) FROM moz_cookies GROUP BY host ORDER BY COUNT(*) DESC, host ASC",
    )
    .map_err(|e| e.to_string())?;
  let domains = stmt
    .query_map([], |row| {
      Ok(DomainCount {
        domain: row.get::<_, Option<String>>(0)?.unwrap_or_default(),
        count: row.get::<_, i64>(1)? as usize,
      })
    })
    .and_then(|rows| rows.collect::<Result<Vec<_>, _>>())
    .map_err(|e| e.to_string())?;
  Ok((total as usize, domains))
}

pub fn count_replaceable(db_path: &Path, hosts: &[String]) -> Result<usize, String> {
  let conn = open_readonly(db_path)?;
  let mut total = 0usize;
  for host in hosts {
    let count: i64 = conn
      .query_row(
        "SELECT COUNT(*) FROM moz_cookies WHERE host = ?1",
        params![host],
        |r| r.get(0),
      )
      .map_err(|e| e.to_string())?;
    total += count as usize;
  }
  Ok(total)
}

/// Column name -> (not null, has default) of `moz_cookies`.
fn columns(conn: &Connection) -> Result<HashMap<String, (bool, bool)>, String> {
  let mut stmt = conn
    .prepare("PRAGMA table_info(moz_cookies)")
    .map_err(|e| e.to_string())?;
  let rows = stmt
    .query_map([], |row| {
      Ok((
        row.get::<_, String>(1)?,
        row.get::<_, i32>(3)? != 0,
        row.get::<_, Option<String>>(4)?.is_some(),
      ))
    })
    .map_err(|e| e.to_string())?;
  let mut map = HashMap::new();
  for row in rows {
    let (name, not_null, has_default) = row.map_err(|e| e.to_string())?;
    map.insert(name, (not_null, has_default));
  }
  Ok(map)
}

/// Write into an existing store. `Ok(None)` means the store is missing or
/// empty, so the unit of `expiry` is unknown and the caller should write
/// through the browser instead.
pub fn write_sqlite(
  db_path: &Path,
  cookies: &[UnifiedCookie],
  mode: CookieWriteMode,
  replace_hosts: &[String],
) -> Result<Option<CookieWriteCounts>, String> {
  if !db_path.exists() {
    return Ok(None);
  }
  let mut conn = Connection::open(db_path).map_err(|e| format!("Failed to open database: {e}"))?;
  conn
    .busy_timeout(Duration::from_secs(3))
    .map_err(|e| e.to_string())?;
  let Some(ms) = expiry_in_ms(&conn) else {
    return Ok(None);
  };
  let cols = columns(&conn)?;
  let now = now_secs();
  let now_us = now * 1_000_000;

  let tx = conn
    .transaction()
    .map_err(|e| format!("Failed to start cookie transaction: {e}"))?;
  let mut counts = CookieWriteCounts::default();
  if mode == CookieWriteMode::ReplaceMatchingSites {
    for host in replace_hosts {
      counts.deleted += tx
        .execute("DELETE FROM moz_cookies WHERE host = ?1", params![host])
        .map_err(|e| format!("Failed to clear existing cookies: {e}"))?;
    }
  }

  for cookie in cookies {
    let expiry_secs = if cookie.expires > 0 {
      cookie.expires
    } else {
      now + SESSION_LIFETIME_SECS
    };
    let expiry = if ms { expiry_secs * 1000 } else { expiry_secs };
    let same_site = same_site_to_firefox(cookie.same_site);
    let scheme_map: i64 = if cookie.is_secure { 2 } else { 1 };
    let last_accessed = if cookie.last_accessed > 0 {
      cookie.last_accessed * 1_000_000
    } else {
      now_us
    };
    let creation = if cookie.creation_time > 0 {
      cookie.creation_time * 1_000_000
    } else {
      now_us
    };

    let mut values: Vec<(&str, rusqlite::types::Value)> = vec![
      ("originAttributes", String::new().into()),
      ("name", cookie.name.clone().into()),
      ("value", cookie.value.clone().into()),
      ("host", cookie.domain.clone().into()),
      ("path", cookie.path.clone().into()),
      ("expiry", expiry.into()),
      ("lastAccessed", last_accessed.into()),
      ("creationTime", creation.into()),
      ("isSecure", (cookie.is_secure as i64).into()),
      ("isHttpOnly", (cookie.is_http_only as i64).into()),
      ("sameSite", (same_site as i64).into()),
    ];
    for (name, value) in [
      ("rawSameSite", same_site as i64),
      ("schemeMap", scheme_map),
      ("inBrowserElement", 0),
      ("isPartitionedAttributeSet", 0),
      ("updateTime", now_us),
    ] {
      if cols.contains_key(name) {
        values.push((name, value.into()));
      }
    }
    // A newer schema may add required columns; zero is what Firefox writes
    // for every flag it adds.
    for (name, (not_null, has_default)) in &cols {
      if *not_null && !*has_default && name != "id" && !values.iter().any(|(n, _)| n == name) {
        values.push((name.as_str(), 0i64.into()));
      }
    }

    let existing: Option<i64> = tx
      .query_row(
        "SELECT id FROM moz_cookies
         WHERE host = ?1 AND name = ?2 AND path = ?3 AND originAttributes = ''",
        params![&cookie.domain, &cookie.name, &cookie.path],
        |row| row.get(0),
      )
      .ok();

    if let Some(id) = existing {
      let updates: Vec<&(&str, rusqlite::types::Value)> = values
        .iter()
        .filter(|(n, _)| {
          !matches!(
            *n,
            "originAttributes" | "name" | "host" | "path" | "creationTime"
          )
        })
        .collect();
      let set = updates
        .iter()
        .enumerate()
        .map(|(i, (n, _))| format!("{n} = ?{}", i + 1))
        .collect::<Vec<_>>()
        .join(", ");
      let mut args: Vec<rusqlite::types::Value> = updates.iter().map(|(_, v)| v.clone()).collect();
      args.push(id.into());
      tx.execute(
        &format!("UPDATE moz_cookies SET {set} WHERE id = ?{}", args.len()),
        rusqlite::params_from_iter(args),
      )
      .map_err(|e| format!("Failed to update cookie: {e}"))?;
      counts.overwritten += 1;
    } else {
      let names = values
        .iter()
        .map(|(n, _)| *n)
        .collect::<Vec<_>>()
        .join(", ");
      let marks = (1..=values.len())
        .map(|i| format!("?{i}"))
        .collect::<Vec<_>>()
        .join(", ");
      tx.execute(
        &format!("INSERT INTO moz_cookies ({names}) VALUES ({marks})"),
        rusqlite::params_from_iter(values.into_iter().map(|(_, v)| v)),
      )
      .map_err(|e| format!("Failed to insert cookie: {e}"))?;
      counts.added += 1;
    }
  }
  tx.commit()
    .map_err(|e| format!("Failed to commit cookies: {e}"))?;
  Ok(Some(counts))
}

fn bidi_cookie(cookie: &UnifiedCookie, now: i64) -> Value {
  let same_site = match cookie.same_site {
    1 => "lax",
    2 => "strict",
    _ => "none",
  };
  let expiry = if cookie.expires > 0 {
    cookie.expires
  } else {
    now + SESSION_LIFETIME_SECS
  };
  json!({
    "name": cookie.name,
    "value": { "type": "string", "value": cookie.value },
    "domain": cookie.domain,
    "path": if cookie.path.is_empty() { "/" } else { cookie.path.as_str() },
    "httpOnly": cookie.is_http_only,
    "secure": cookie.is_secure,
    "sameSite": same_site,
    "expiry": expiry,
  })
}

/// Start the profile headless, write the cookies through the browser and
/// close it again.
pub async fn write_live(
  app: &tauri::AppHandle,
  profile: &BrowserProfile,
  cookies: &[UnifiedCookie],
  mode: CookieWriteMode,
  replace_hosts: &[String],
) -> Result<CookieWriteCounts, String> {
  use crate::freenut_automation::bidi::BidiClient;
  let port = crate::freenut_automation::runner::free_port()?;
  crate::browser_runner::launch_browser_profile_impl(
    app.clone(),
    profile.clone(),
    Some("about:blank".to_string()),
    crate::browser_runner::LaunchOptions::automation(Some(port), true),
  )
  .await?;
  let id = profile.id.to_string();

  let result: Result<CookieWriteCounts, String> = async {
    let client = BidiClient::connect(port, Duration::from_secs(45)).await?;
    let mut counts = CookieWriteCounts::default();
    if mode == CookieWriteMode::ReplaceMatchingSites {
      for host in replace_hosts {
        let existing = client
          .send(
            "storage.getCookies",
            json!({ "filter": { "domain": host.trim_start_matches('.') } }),
          )
          .await
          .ok()
          .and_then(|r| r.get("cookies").and_then(Value::as_array).map(|a| a.len()))
          .unwrap_or(0);
        client
          .send(
            "storage.deleteCookies",
            json!({ "filter": { "domain": host.trim_start_matches('.') } }),
          )
          .await?;
        counts.deleted += existing;
      }
    }
    let now = now_secs();
    let mut errors = Vec::new();
    for cookie in cookies {
      match client
        .send(
          "storage.setCookie",
          json!({ "cookie": bidi_cookie(cookie, now) }),
        )
        .await
      {
        Ok(_) => counts.added += 1,
        Err(e) => errors.push(format!("{} ({}): {e}", cookie.name, cookie.domain)),
      }
    }
    // A graceful quit flushes the store before the process exits.
    let _ = client
      .send_timeout("browser.close", json!({}), Duration::from_secs(10))
      .await;
    if counts.added == 0 && !errors.is_empty() {
      return Err(errors.join("; "));
    }
    Ok(counts)
  }
  .await;

  for _ in 0..40 {
    if !crate::browser_runner::browser_is_running_for(&id) {
      break;
    }
    tokio::time::sleep(Duration::from_millis(250)).await;
  }
  if crate::browser_runner::browser_is_running_for(&id) {
    let latest = crate::profile::manager::ProfileManager::instance()
      .list_profiles()
      .ok()
      .and_then(|all| all.into_iter().find(|p| p.id.to_string() == id));
    if let Some(latest) = latest {
      let _ = crate::browser_runner::kill_browser_profile(app.clone(), latest).await;
    }
  }
  result
}

#[cfg(test)]
mod tests {
  use super::*;

  fn make_db(path: &Path, extra: &str) {
    let conn = Connection::open(path).unwrap();
    conn
      .execute_batch(&format!(
        "CREATE TABLE moz_cookies (
          id INTEGER PRIMARY KEY,
          originAttributes TEXT NOT NULL DEFAULT '',
          name TEXT, value TEXT, host TEXT, path TEXT,
          expiry INTEGER, lastAccessed INTEGER, creationTime INTEGER,
          isSecure INTEGER, isHttpOnly INTEGER,
          inBrowserElement INTEGER DEFAULT 0,
          sameSite INTEGER DEFAULT 0, rawSameSite INTEGER DEFAULT 0,
          schemeMap INTEGER DEFAULT 0{extra},
          CONSTRAINT moz_uniqueid UNIQUE (name, host, path, originAttributes)
        );"
      ))
      .unwrap();
  }

  fn cookie(name: &str, value: &str, expires: i64, same_site: i32) -> UnifiedCookie {
    UnifiedCookie {
      name: name.to_string(),
      value: value.to_string(),
      domain: ".example.com".to_string(),
      path: "/".to_string(),
      expires,
      is_secure: true,
      is_http_only: true,
      same_site,
      creation_time: 1_700_000_000,
      last_accessed: 1_700_000_000,
    }
  }

  #[test]
  fn an_empty_store_defers_to_the_browser() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("cookies.sqlite");
    assert!(
      write_sqlite(&db, &[cookie("a", "1", 0, 0)], CookieWriteMode::Merge, &[])
        .unwrap()
        .is_none()
    );
    make_db(&db, "");
    assert!(
      write_sqlite(&db, &[cookie("a", "1", 0, 0)], CookieWriteMode::Merge, &[])
        .unwrap()
        .is_none()
    );
  }

  #[test]
  fn writes_follow_the_stores_expiry_unit() {
    for ms in [false, true] {
      let dir = tempfile::tempdir().unwrap();
      let db = dir.path().join("cookies.sqlite");
      make_db(&db, ", updateTime INTEGER NOT NULL");
      let seed: i64 = if ms { 1_900_000_000_000 } else { 1_900_000_000 };
      Connection::open(&db)
        .unwrap()
        .execute(
          "INSERT INTO moz_cookies (name, value, host, path, expiry, lastAccessed, creationTime,
             isSecure, isHttpOnly, updateTime) VALUES ('seed', 'x', 'seed.test', '/', ?1, 0, 0, 0, 0, 0)",
          params![seed],
        )
        .unwrap();

      let counts = write_sqlite(
        &db,
        &[
          cookie("sid", "abc", 1_800_000_000, 1),
          cookie("tmp", "t", 0, -1),
        ],
        CookieWriteMode::Merge,
        &[],
      )
      .unwrap()
      .unwrap();
      assert_eq!(counts.added, 2);

      let back = read(&db).unwrap();
      let sid = back.iter().find(|c| c.name == "sid").unwrap();
      assert_eq!(sid.expires, 1_800_000_000, "ms={ms}");
      assert_eq!(sid.value, "abc");
      assert_eq!(sid.same_site, 1);
      let tmp = back.iter().find(|c| c.name == "tmp").unwrap();
      assert!(tmp.expires > now_secs(), "session cookies persist");

      let again = write_sqlite(
        &db,
        &[cookie("sid", "new", 1_800_000_000, 1)],
        CookieWriteMode::Merge,
        &[],
      )
      .unwrap()
      .unwrap();
      assert_eq!(again.overwritten, 1);
      let back = read(&db).unwrap();
      assert_eq!(back.iter().find(|c| c.name == "sid").unwrap().value, "new");
    }
  }

  #[test]
  fn replace_mode_clears_the_named_sites_only() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("cookies.sqlite");
    make_db(&db, "");
    let conn = Connection::open(&db).unwrap();
    for (name, host) in [("old", ".example.com"), ("keep", "other.test")] {
      conn
        .execute(
          "INSERT INTO moz_cookies (name, value, host, path, expiry, lastAccessed, creationTime,
             isSecure, isHttpOnly) VALUES (?1, 'v', ?2, '/', 1900000000, 0, 0, 0, 0)",
          params![name, host],
        )
        .unwrap();
    }
    let hosts = vec!["example.com".to_string(), ".example.com".to_string()];
    assert_eq!(count_replaceable(&db, &hosts).unwrap(), 1);
    let counts = write_sqlite(
      &db,
      &[cookie("new", "1", 1_800_000_000, 2)],
      CookieWriteMode::ReplaceMatchingSites,
      &hosts,
    )
    .unwrap()
    .unwrap();
    assert_eq!((counts.added, counts.deleted), (1, 1));
    let names: Vec<String> = read(&db).unwrap().into_iter().map(|c| c.name).collect();
    assert!(names.contains(&"keep".to_string()) && names.contains(&"new".to_string()));
    assert!(!names.contains(&"old".to_string()));
    let (total, domains) = stats(&db).unwrap();
    assert_eq!(total, 2);
    assert_eq!(domains.len(), 2);
  }

  #[test]
  fn same_site_maps_both_ways() {
    assert_eq!(same_site_from_firefox(0, false), -1);
    assert_eq!(same_site_from_firefox(0, true), 0);
    assert_eq!(same_site_from_firefox(256, true), -1);
    assert_eq!(same_site_to_firefox(-1), 0);
    assert_eq!(same_site_to_firefox(2), 2);
  }
}
