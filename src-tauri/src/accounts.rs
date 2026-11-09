//! Accounts: the logins, passwords, 2FA keys, e-mails and cookies of the
//! sites the profiles work with (AdsPower's "platform accounts", Dolphin's
//! account fields), linked to profiles.
//!
//! Everything is sealed with this installation's vault key in one file and
//! never synced. Scenarios see a profile's account as `{{account.*}}`
//! variables, and the profile's browser gets a small extension that fills
//! sign-in forms and 2FA codes, and hands logins typed in the browser back to
//! the app through [`crate::accounts_bridge`].

use crate::totp::{TotpCode, TotpKey};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const MAGIC: &[u8; 6] = b"FNACC1";
const MAX_ACCOUNTS: usize = 20_000;
pub const EXTENSION_ID: &str = "accounts@freenut.local";

static LOCK: Mutex<()> = Mutex::new(());
/// Bumped on every change, so a running browser's extension knows when to
/// reload its accounts.
pub static REV: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn default_true() -> bool {
  true
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Account {
  #[serde(default)]
  pub id: String,
  #[serde(default)]
  pub label: String,
  /// Domain or address of the site ("facebook.com").
  #[serde(default)]
  pub site: String,
  #[serde(default)]
  pub login: String,
  #[serde(default)]
  pub password: String,
  #[serde(default)]
  pub email: String,
  #[serde(default)]
  pub email_password: String,
  #[serde(default)]
  pub phone: String,
  /// 2FA key: Base32 secret or an otpauth:// URI.
  #[serde(default)]
  pub totp: String,
  /// Recovery phrase or backup codes kept with the account (a wallet's
  /// BIP39 seed, a site's spare 2FA codes). Encrypted like the password and
  /// never sent to the list.
  #[serde(default)]
  pub seed: String,
  /// Cookies to put into the linked profiles (JSON or Netscape).
  #[serde(default)]
  pub cookies: String,
  #[serde(default)]
  pub notes: String,
  #[serde(default)]
  pub tags: Vec<String>,
  /// Free text: "active", "warming", "banned"...
  #[serde(default)]
  pub status: String,
  #[serde(default)]
  pub profile_ids: Vec<String>,
  /// Offer it in the browser extension of the linked profiles.
  #[serde(default = "default_true")]
  pub in_extension: bool,
  #[serde(default)]
  pub created_at: u64,
  #[serde(default)]
  pub updated_at: u64,
}

/// What the list shows: no passwords, keys or cookies.
#[derive(Debug, Clone, Serialize)]
pub struct AccountView {
  pub id: String,
  pub label: String,
  pub site: String,
  pub login: String,
  pub email: String,
  pub phone: String,
  pub notes: String,
  pub tags: Vec<String>,
  pub status: String,
  pub profile_ids: Vec<String>,
  pub in_extension: bool,
  pub has_password: bool,
  pub has_email_password: bool,
  pub has_totp: bool,
  pub has_seed: bool,
  pub has_cookies: bool,
  pub created_at: u64,
  pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct AccountCode {
  pub id: String,
  #[serde(flatten)]
  pub code: TotpCode,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct ImportResult {
  pub added: usize,
  pub updated: usize,
  pub skipped: usize,
  pub errors: Vec<String>,
}

fn now() -> u64 {
  std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|d| d.as_secs())
    .unwrap_or(0)
}

fn file() -> PathBuf {
  crate::app_dirs::data_subdir()
    .join("accounts")
    .join("accounts.dat")
}

fn read_all() -> Result<Vec<Account>, String> {
  match crate::vault::open(&file(), MAGIC)? {
    None => Ok(Vec::new()),
    Some(json) => {
      serde_json::from_str(&json).map_err(|e| format!("The accounts file is unreadable: {e}"))
    }
  }
}

fn write_all(accounts: &[Account]) -> Result<(), String> {
  let path = file();
  if accounts.is_empty() {
    return match std::fs::remove_file(&path) {
      Ok(()) => Ok(()),
      Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
      Err(e) => Err(e.to_string()),
    };
  }
  let json = serde_json::to_string(accounts).map_err(|e| e.to_string())?;
  crate::vault::seal(&path, MAGIC, &json)?;
  crate::app_dirs::restrict_to_owner(&path);
  Ok(())
}

fn with_accounts<R>(f: impl FnOnce(&mut Vec<Account>) -> Result<R, String>) -> Result<R, String> {
  let _guard = LOCK.lock().map_err(|_| "Accounts are busy".to_string())?;
  let mut accounts = read_all()?;
  let result = f(&mut accounts)?;
  write_all(&accounts)?;
  REV.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
  // The table's smart tags and the accounts page follow every change,
  // including ones the browser extension makes.
  if let Err(e) = crate::events::emit_empty("accounts-changed") {
    log::debug!("Event emit failed event=accounts-changed err=\"{e}\"");
  }
  Ok(result)
}

fn read_locked() -> Result<Vec<Account>, String> {
  let _guard = LOCK.lock().map_err(|_| "Accounts are busy".to_string())?;
  read_all()
}

fn view(a: &Account) -> AccountView {
  AccountView {
    id: a.id.clone(),
    label: a.label.clone(),
    site: a.site.clone(),
    login: a.login.clone(),
    email: a.email.clone(),
    phone: a.phone.clone(),
    notes: a.notes.clone(),
    tags: a.tags.clone(),
    status: a.status.clone(),
    profile_ids: a.profile_ids.clone(),
    in_extension: a.in_extension,
    has_password: !a.password.is_empty(),
    has_email_password: !a.email_password.is_empty(),
    has_totp: !a.totp.trim().is_empty(),
    has_seed: !a.seed.trim().is_empty(),
    has_cookies: !a.cookies.trim().is_empty(),
    created_at: a.created_at,
    updated_at: a.updated_at,
  }
}

fn parse_totp(input: &str) -> Option<TotpKey> {
  let trimmed = input.trim();
  if trimmed.is_empty() {
    return None;
  }
  TotpKey::parse(trimmed).ok()
}

/// Clean up what the person typed and check the 2FA key.
fn normalize(mut a: Account) -> Result<Account, String> {
  for field in [
    &mut a.label,
    &mut a.site,
    &mut a.login,
    &mut a.email,
    &mut a.phone,
    &mut a.status,
  ] {
    *field = field.trim().to_string();
  }
  a.totp = a.totp.trim().to_string();
  // Only trimmed: backup codes keep their lines.
  a.seed = a.seed.trim().to_string();
  if !a.totp.is_empty() && parse_totp(&a.totp).is_none() {
    return Err(crate::backend_error("TOTP_KEY_INVALID"));
  }
  a.tags = a
    .tags
    .iter()
    .map(|t| t.trim().to_string())
    .filter(|t| !t.is_empty())
    .collect();
  a.tags.dedup();
  let mut seen = std::collections::HashSet::new();
  a.profile_ids
    .retain(|p| uuid::Uuid::parse_str(p).is_ok() && seen.insert(p.clone()));
  Ok(a)
}

pub fn list() -> Result<Vec<AccountView>, String> {
  Ok(read_locked()?.iter().map(view).collect())
}

pub fn get(id: &str) -> Result<Account, String> {
  read_locked()?
    .into_iter()
    .find(|a| a.id == id)
    .ok_or_else(|| "Account not found".to_string())
}

pub fn save(account: Account) -> Result<AccountView, String> {
  let mut account = normalize(account)?;
  with_accounts(|accounts| {
    let stamp = now();
    account.updated_at = stamp;
    if let Some(existing) = accounts
      .iter_mut()
      .find(|a| !account.id.is_empty() && a.id == account.id)
    {
      account.created_at = existing.created_at;
      *existing = account.clone();
    } else {
      if accounts.len() >= MAX_ACCOUNTS {
        return Err("Too many accounts".to_string());
      }
      account.id = uuid::Uuid::new_v4().to_string();
      account.created_at = stamp;
      accounts.push(account.clone());
    }
    Ok(view(&account))
  })
}

pub fn delete(ids: &[String]) -> Result<(), String> {
  with_accounts(|accounts| {
    accounts.retain(|a| !ids.contains(&a.id));
    Ok(())
  })
}

/// Link the accounts to the profiles. `mode`: "pair" gives the N-th
/// account to the N-th profile, "all" links every account to every profile,
/// "unlink" removes the profiles from the accounts.
pub fn link(account_ids: &[String], profile_ids: &[String], mode: &str) -> Result<(), String> {
  with_accounts(|accounts| {
    let stamp = now();
    match mode {
      "pair" => {
        for (account_id, profile_id) in account_ids.iter().zip(profile_ids.iter()) {
          if let Some(a) = accounts.iter_mut().find(|a| &a.id == account_id) {
            if !a.profile_ids.contains(profile_id) {
              a.profile_ids.push(profile_id.clone());
              a.updated_at = stamp;
            }
          }
        }
      }
      "unlink" => {
        for a in accounts.iter_mut().filter(|a| account_ids.contains(&a.id)) {
          a.profile_ids.retain(|p| !profile_ids.contains(p));
          a.updated_at = stamp;
        }
      }
      _ => {
        for a in accounts.iter_mut().filter(|a| account_ids.contains(&a.id)) {
          for p in profile_ids {
            if !a.profile_ids.contains(p) {
              a.profile_ids.push(p.clone());
            }
          }
          a.updated_at = stamp;
        }
      }
    }
    for a in accounts.iter_mut() {
      a.profile_ids.retain(|p| uuid::Uuid::parse_str(p).is_ok());
    }
    Ok(())
  })
}

const IMPORT_FIELDS: &[&str] = &[
  "login",
  "password",
  "email",
  "email_password",
  "phone",
  "totp",
  "seed",
  "site",
  "label",
  "notes",
  "cookies",
  "user_agent",
  "token",
  "skip",
];

/// Spellings sellers use in their format lines ("2fa", "mailpass", "ua").
fn canonical_field(field: &str) -> &str {
  match field {
    "pass" | "pwd" | "pw" => "password",
    "mail" | "e-mail" => "email",
    "mail_password" | "mailpass" | "emailpass" | "email_pass" | "mail_pass" => "email_password",
    "2fa" | "otp" | "mfa" | "secret" => "totp",
    "mnemonic" | "seed_phrase" | "seedphrase" | "recovery_phrase" | "backup_codes" => "seed",
    "cookie" => "cookies",
    "ua" | "useragent" | "user-agent" => "user_agent",
    "access_token" => "token",
    "url" | "domain" => "site",
    "note" | "comment" => "notes",
    "-" | "_" | "x" | "ignore" => "skip",
    other => other,
  }
}

/// Add one more line to the notes (several columns may land there).
fn append_note(notes: &mut String, line: String) {
  if line.is_empty() {
    return;
  }
  if !notes.is_empty() {
    notes.push('\n');
  }
  notes.push_str(&line);
}

/// Cookies sold as base64 of a JSON export are kept as the JSON itself.
fn decode_cookie_blob(value: String) -> String {
  use base64::Engine;
  if value.len() < 16 || value.starts_with(['[', '{']) {
    return value;
  }
  let engines = [
    base64::engine::general_purpose::STANDARD,
    base64::engine::general_purpose::STANDARD_NO_PAD,
    base64::engine::general_purpose::URL_SAFE,
    base64::engine::general_purpose::URL_SAFE_NO_PAD,
  ];
  for engine in engines {
    let Ok(bytes) = engine.decode(value.as_bytes()) else {
      continue;
    };
    let Ok(text) = String::from_utf8(bytes) else {
      continue;
    };
    let text = text.trim();
    if text.starts_with(['[', '{']) && serde_json::from_str::<serde_json::Value>(text).is_ok() {
      return text.to_string();
    }
  }
  value
}

fn set_field(a: &mut Account, field: &str, value: &str) {
  let value = value.trim().to_string();
  match field {
    "login" => a.login = value,
    "password" => a.password = value,
    "email" => a.email = value,
    "email_password" => a.email_password = value,
    "phone" => a.phone = value,
    "totp" => a.totp = value,
    "seed" => a.seed = value,
    "site" => a.site = value,
    "label" => a.label = value,
    "notes" => append_note(&mut a.notes, value),
    "user_agent" if !value.is_empty() => append_note(&mut a.notes, format!("User-Agent: {value}")),
    "token" if !value.is_empty() => append_note(&mut a.notes, format!("Token: {value}")),
    "cookies" => a.cookies = decode_cookie_blob(value),
    _ => {}
  }
}

/// The byte index just past the bracket that closes the JSON value at the
/// start of `s` (`[` or `{`); brackets inside strings don't count.
fn json_end(s: &str) -> Option<usize> {
  let mut depth = 0usize;
  let mut in_string = false;
  let mut escaped = false;
  for (i, c) in s.char_indices() {
    if in_string {
      if escaped {
        escaped = false;
      } else if c == '\\' {
        escaped = true;
      } else if c == '"' {
        in_string = false;
      }
      continue;
    }
    match c {
      '"' => in_string = true,
      '[' | '{' => depth += 1,
      ']' | '}' => {
        depth = depth.checked_sub(1)?;
        if depth == 0 {
          return Some(i + c.len_utf8());
        }
      }
      _ => {}
    }
  }
  None
}

/// Split one import line into `count` parts. The last field takes the rest
/// of the line, so notes may contain the separator, and a field that starts
/// with `[` or `{` (cookies JSON) stays whole wherever it stands.
fn split_line(line: &str, separator: &str, count: usize) -> Vec<String> {
  if count <= 1 || separator.is_empty() {
    return vec![line.to_string()];
  }
  let mut parts = Vec::new();
  let mut rest = line;
  while parts.len() + 1 < count {
    let field = rest.trim_start();
    if field.starts_with(['[', '{']) {
      if let Some(end) = json_end(field) {
        let after = field[end..].trim_start();
        if after.is_empty() {
          break;
        }
        if let Some(next) = after.strip_prefix(separator) {
          parts.push(field[..end].to_string());
          rest = next;
          continue;
        }
      }
    }
    match rest.find(separator) {
      Some(at) => {
        parts.push(rest[..at].to_string());
        rest = &rest[at + separator.len()..];
      }
      None => break,
    }
  }
  parts.push(rest.to_string());
  parts
}

/// The separator that splits every line into enough fields: tab, ";", "|",
/// ":" or ",". A ";" inside one password doesn't win over ":" on all lines.
fn detect_separator(lines: &[&str], fields: usize) -> &'static str {
  let sample: Vec<&str> = lines.iter().take(20).copied().collect();
  if sample.is_empty() {
    return ":";
  }
  let needed = fields.saturating_sub(1).max(1);
  let mut best = (":", 0usize);
  for candidate in ["\t", ";", "|", ":", ","] {
    // Separators inside cookies JSON don't count.
    let fits = sample
      .iter()
      .filter(|l| split_line(l, candidate, usize::MAX).len() > needed)
      .count();
    if fits == sample.len() {
      return candidate;
    }
    if fits > best.1 {
      best = (candidate, fits);
    }
  }
  best.0
}

/// Import lines like `login:password:email:email_password:2fa`.
/// `format` names the fields in order, separated by ":" or ","
/// (`login:password:totp`); `separator` empty = detect.
#[allow(clippy::too_many_arguments)]
pub fn import(
  text: &str,
  format: &str,
  separator: &str,
  site: &str,
  tags: &[String],
  profile_ids: &[String],
  update_existing: bool,
) -> Result<ImportResult, String> {
  let fields: Vec<String> = format
    .split([':', ',', ';', '|', ' '])
    .map(|f| canonical_field(&f.trim().to_ascii_lowercase()).to_string())
    .filter(|f| !f.is_empty())
    .collect();
  if fields.is_empty() {
    return Err("Choose the field order of the lines".to_string());
  }
  if let Some(bad) = fields.iter().find(|f| !IMPORT_FIELDS.contains(&f.as_str())) {
    return Err(format!("Unknown field \"{bad}\""));
  }
  let lines: Vec<&str> = text
    .lines()
    .map(str::trim)
    .filter(|l| !l.is_empty() && !l.starts_with('#'))
    .collect();
  let separator = if separator.is_empty() {
    detect_separator(&lines, fields.len())
  } else if separator == "\\t" || separator.eq_ignore_ascii_case("tab") {
    "\t"
  } else {
    separator
  };
  let mut result = ImportResult::default();
  let mut parsed: Vec<Account> = Vec::new();
  for (n, line) in lines.iter().enumerate() {
    let parts = split_line(line, separator, fields.len());
    let mut a = Account {
      site: site.trim().to_string(),
      tags: tags.to_vec(),
      in_extension: true,
      ..Default::default()
    };
    for (field, value) in fields.iter().zip(parts.iter()) {
      set_field(&mut a, field, value);
    }
    if a.login.is_empty() && a.email.is_empty() && a.phone.is_empty() {
      result.skipped += 1;
      result
        .errors
        .push(format!("Line {}: no login, e-mail or phone", n + 1));
      continue;
    }
    if !a.totp.is_empty() && parse_totp(&a.totp).is_none() {
      result.errors.push(format!(
        "Line {}: the 2FA key is not valid, skipped it",
        n + 1
      ));
      a.totp.clear();
    }
    parsed.push(a);
  }
  let mut profiles = profile_ids.iter();
  with_accounts(|accounts| {
    let stamp = now();
    for mut a in parsed {
      if let Some(profile) = profiles.next() {
        if uuid::Uuid::parse_str(profile).is_ok() {
          a.profile_ids.push(profile.clone());
        }
      }
      let key = |x: &Account| {
        (
          x.site.to_ascii_lowercase(),
          if x.login.is_empty() {
            x.email.to_ascii_lowercase()
          } else {
            x.login.to_ascii_lowercase()
          },
        )
      };
      let wanted = key(&a);
      if let Some(existing) = accounts.iter_mut().find(|x| key(x) == wanted) {
        if update_existing {
          // Fields the line leaves empty keep what the account had (and
          // the login, the match key, keeps its spelling).
          for (field, value) in [
            (&mut existing.password, a.password),
            (&mut existing.email, a.email),
            (&mut existing.email_password, a.email_password),
            (&mut existing.phone, a.phone),
            (&mut existing.totp, a.totp),
            (&mut existing.seed, a.seed),
            (&mut existing.label, a.label),
            (&mut existing.notes, a.notes),
            (&mut existing.cookies, a.cookies),
          ] {
            if !value.is_empty() {
              *field = value;
            }
          }
          for tag in a.tags {
            if !existing.tags.contains(&tag) {
              existing.tags.push(tag);
            }
          }
          for p in a.profile_ids {
            if !existing.profile_ids.contains(&p) {
              existing.profile_ids.push(p);
            }
          }
          existing.updated_at = stamp;
          result.updated += 1;
        } else {
          result.skipped += 1;
        }
        continue;
      }
      if accounts.len() >= MAX_ACCOUNTS {
        result.skipped += 1;
        continue;
      }
      a.id = uuid::Uuid::new_v4().to_string();
      a.created_at = stamp;
      a.updated_at = stamp;
      accounts.push(a);
      result.added += 1;
    }
    Ok(result)
  })
}

/// Lines for a spreadsheet or another tool, in the given field order.
pub fn export(ids: &[String], format: &str, separator: &str) -> Result<String, String> {
  let fields: Vec<String> = format
    .split([':', ',', ';', '|', ' '])
    .map(|f| f.trim().to_ascii_lowercase())
    .filter(|f| !f.is_empty())
    .collect();
  let separator = if separator.is_empty() { ":" } else { separator };
  let accounts = read_locked()?;
  let mut out = String::new();
  for a in accounts
    .iter()
    .filter(|a| ids.is_empty() || ids.contains(&a.id))
  {
    let values: Vec<String> = fields
      .iter()
      .map(|f| match f.as_str() {
        "login" => a.login.clone(),
        "password" => a.password.clone(),
        "email" => a.email.clone(),
        "email_password" => a.email_password.clone(),
        "phone" => a.phone.clone(),
        "totp" => a.totp.clone(),
        "seed" => a.seed.replace(['\n', '\r'], " "),
        "site" => a.site.clone(),
        "label" => a.label.clone(),
        "notes" => a.notes.replace(['\n', '\r'], " "),
        "cookies" => a.cookies.replace(['\n', '\r'], " "),
        _ => String::new(),
      })
      .collect();
    out.push_str(&values.join(separator));
    out.push('\n');
  }
  Ok(out)
}

pub fn codes() -> Result<Vec<AccountCode>, String> {
  Ok(
    read_locked()?
      .iter()
      .filter_map(|a| {
        parse_totp(&a.totp).map(|key| AccountCode {
          id: a.id.clone(),
          code: key.code_now(),
        })
      })
      .collect(),
  )
}

pub fn for_profile(profile_id: &str) -> Vec<Account> {
  read_locked()
    .unwrap_or_default()
    .into_iter()
    .filter(|a| a.profile_ids.iter().any(|p| p == profile_id))
    .collect()
}

fn site_matches(site: &str, hint: &str) -> bool {
  let clean = |s: &str| {
    let s = s.trim().to_ascii_lowercase();
    let s = s.split_once("://").map(|(_, r)| r.to_string()).unwrap_or(s);
    s.split(['/', '?', '#'])
      .next()
      .unwrap_or("")
      .trim_start_matches("www.")
      .to_string()
  };
  let (a, b) = (clean(site), clean(hint));
  !a.is_empty()
    && !b.is_empty()
    && (a == b || a.ends_with(&format!(".{b}")) || b.ends_with(&format!(".{a}")))
}

/// Variables of the profile's account for a scenario run: the account
/// whose site matches `site_hint`, else the first linked one.
pub fn run_vars(
  profile_id: &str,
  site_hint: Option<&str>,
) -> (HashMap<String, String>, Option<TotpKey>) {
  let accounts = for_profile(profile_id);
  let chosen = site_hint
    .filter(|h| !h.trim().is_empty())
    .and_then(|hint| accounts.iter().find(|a| site_matches(&a.site, hint)))
    .or_else(|| accounts.first());
  let mut vars = HashMap::new();
  let Some(a) = chosen else {
    return (vars, None);
  };
  for (key, value) in [
    ("account.login", &a.login),
    ("account.password", &a.password),
    ("account.email", &a.email),
    ("account.email_password", &a.email_password),
    ("account.seed", &a.seed),
    ("account.phone", &a.phone),
    ("account.site", &a.site),
    ("account.label", &a.label),
    ("account.notes", &a.notes),
    ("account.status", &a.status),
  ] {
    vars.insert(key.to_string(), value.clone());
  }
  vars.insert("account.id".to_string(), a.id.clone());
  vars.insert("accounts.count".to_string(), accounts.len().to_string());
  (vars, parse_totp(&a.totp))
}

/// Forget a deleted profile in every account.
pub fn forget_profile(profile_id: &str) {
  let _ = with_accounts(|accounts| {
    for a in accounts.iter_mut() {
      a.profile_ids.retain(|p| p != profile_id);
    }
    Ok(())
  });
}

/// Put the account's cookies into its linked profiles.
pub async fn apply_cookies(
  app: &tauri::AppHandle,
  account_id: &str,
) -> Result<Vec<(String, Result<usize, String>)>, String> {
  let account = get(account_id)?;
  if account.cookies.trim().is_empty() {
    return Err("This account has no cookies".to_string());
  }
  let site = if account.site.trim().is_empty() {
    None
  } else {
    Some(account.site.clone())
  };
  let mut out = Vec::new();
  for profile_id in &account.profile_ids {
    let result = crate::cookie_manager::CookieManager::import_paste(
      app,
      profile_id,
      &account.cookies,
      site.as_deref(),
      crate::cookie_manager::CookieWriteMode::Merge,
      false,
    )
    .await
    .map(|r| r.added + r.overwritten);
    out.push((profile_id.clone(), result));
  }
  Ok(out)
}

// --- Browser extension ---------------------------------------------------

const EXT_MANIFEST: &str = include_str!("accounts_ext/manifest.json");
const EXT_CHROMIUM_MANIFEST: &str = include_str!("accounts_ext/manifest.chromium.json");
const EXT_ICON_PNG: &[u8] = include_bytes!("accounts_ext/icon.png");
const EXT_FILES: &[(&str, &str)] = &[
  ("compat.js", include_str!("accounts_ext/compat.js")),
  ("selectors.js", include_str!("accounts_ext/selectors.js")),
  ("pick.js", include_str!("accounts_ext/pick.js")),
  (
    "frame-diagnostics.js",
    include_str!("accounts_ext/frame-diagnostics.js"),
  ),
  (
    "frame-report.js",
    include_str!("accounts_ext/frame-report.js"),
  ),
  ("sw.js", include_str!("accounts_ext/sw.js")),
  ("totp.js", include_str!("accounts_ext/totp.js")),
  ("fill.js", include_str!("accounts_ext/fill.js")),
  ("gen.js", include_str!("accounts_ext/gen.js")),
  ("capture.js", include_str!("accounts_ext/capture.js")),
  ("background.js", include_str!("accounts_ext/background.js")),
  ("popup.html", include_str!("accounts_ext/popup.html")),
  ("popup.css", include_str!("accounts_ext/popup.css")),
  ("popup.js", include_str!("accounts_ext/popup.js")),
  ("icon.svg", include_str!("accounts_ext/icon.svg")),
];

/// One account as the extension sees it.
pub fn extension_account(a: &Account) -> serde_json::Value {
  let totp = parse_totp(&a.totp).map(|k| {
    serde_json::json!({
      "secret": k.secret,
      "algorithm": serde_json::to_value(k.algorithm).unwrap_or(serde_json::json!("SHA1")),
      "digits": k.digits,
      "period": k.period,
    })
  });
  serde_json::json!({
    "id": a.id,
    "label": a.label,
    "site": a.site,
    "login": a.login,
    "email": a.email,
    "password": a.password,
    "phone": a.phone,
    "notes": a.notes,
    "status": a.status,
    "totp": totp,
  })
}

/// The profile's own 2FA keys as the extension sees them.
pub fn extension_totp_keys(profile_id: &str) -> Vec<serde_json::Value> {
  crate::profile_totp::keys(profile_id)
    .into_iter()
    .map(|(label, k)| {
      serde_json::json!({
        "label": label,
        "totp": {
          "secret": k.secret,
          "algorithm": serde_json::to_value(k.algorithm).unwrap_or(serde_json::json!("SHA1")),
          "digits": k.digits,
          "period": k.period,
        },
      })
    })
    .collect()
}

/// The accounts of a profile that its extension offers.
pub fn extension_accounts(profile_id: &str) -> Vec<serde_json::Value> {
  for_profile(profile_id)
    .iter()
    .filter(|a| a.in_extension)
    .map(extension_account)
    .collect()
}

/// `data.js`: the accounts as of the launch (used until the extension reaches
/// the app), how to reach the app, what to do with typed logins, and the
/// profile's name for the window titles.
fn extension_data(
  accounts: &[Account],
  bridge: Option<(&str, &str)>,
  capture: CaptureMode,
  profile_name: &str,
) -> String {
  let list: Vec<serde_json::Value> = accounts
    .iter()
    .filter(|a| a.in_extension)
    .map(extension_account)
    .collect();
  let bridge = bridge
    .map(|(url, token)| serde_json::json!({ "url": url, "token": token }))
    .unwrap_or(serde_json::Value::Null);
  let name: String = profile_name.trim().chars().take(60).collect();
  let profile = if name.is_empty() {
    serde_json::Value::Null
  } else {
    serde_json::json!({ "name": name })
  };
  format!(
    "const FREENUT_ACCOUNTS = {};\nconst FREENUT_BRIDGE = {};\nconst FREENUT_CAPTURE = {};\nconst FREENUT_PROFILE = {};\n",
    serde_json::to_string(&list).unwrap_or_else(|_| "[]".to_string()),
    bridge,
    serde_json::to_string(&capture).unwrap_or_else(|_| "\"auto\"".to_string()),
    profile,
  )
}

fn build_xpi(
  accounts: &[Account],
  bridge: Option<(&str, &str)>,
  capture: CaptureMode,
  profile_name: &str,
) -> Result<Vec<u8>, String> {
  let mut buffer = std::io::Cursor::new(Vec::new());
  {
    let mut writer = zip::ZipWriter::new(&mut buffer);
    let options: zip::write::SimpleFileOptions =
      zip::write::FileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut add = |name: &str, data: &[u8]| -> Result<(), String> {
      writer
        .start_file(name, options)
        .map_err(|e| e.to_string())?;
      writer.write_all(data).map_err(|e| e.to_string())
    };
    add("manifest.json", EXT_MANIFEST.as_bytes())?;
    add(
      "data.js",
      extension_data(accounts, bridge, capture, profile_name).as_bytes(),
    )?;
    for (name, content) in EXT_FILES {
      add(name, content.as_bytes())?;
    }
    writer.finish().map_err(|e| e.to_string())?;
  }
  Ok(buffer.into_inner())
}

fn extension_path(profile_data_path: &Path) -> PathBuf {
  profile_data_path
    .join("extensions")
    .join(format!("{EXTENSION_ID}.xpi"))
}

/// Before a Camoufox launch: give the profile the extension with its
/// accounts and a fresh bridge token, or take it away when it has no
/// accounts and saving typed logins is off. The extension also starts every
/// window title with the profile's name, so many windows stay tellable apart.
pub fn install_extension(profile_id: &str, profile_name: &str, profile_data_path: &Path) {
  let accounts: Vec<Account> = for_profile(profile_id)
    .into_iter()
    .filter(|a| a.in_extension)
    .collect();
  let capture = settings().capture;
  let path = extension_path(profile_data_path);
  // The assistant is always there: besides accounts it brings mail aliases,
  // 2FA codes and the selector helper.
  let session = crate::accounts_bridge::open_session(profile_id);
  let bridge = session
    .as_ref()
    .map(|(url, token)| (url.as_str(), token.as_str()));
  match build_xpi(&accounts, bridge, capture, profile_name) {
    Ok(data) => {
      if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
      }
      if let Err(e) = std::fs::write(&path, data) {
        log::warn!("Accounts extension was not written profile={profile_id} err=\"{e}\"");
      } else {
        crate::app_dirs::restrict_to_owner(&path);
      }
    }
    Err(e) => log::warn!("Accounts extension was not built profile={profile_id} err=\"{e}\""),
  }
}

fn chromium_extension_dir(profile_data_path: &Path) -> PathBuf {
  profile_data_path
    .join("extensions")
    .join("freenut-assistant")
}

/// Before a Walnut (Chromium) launch: the same assistant as an unpacked MV3
/// extension. Returns the folder to pass to `--load-extension`.
pub fn install_chromium_extension(
  profile_id: &str,
  profile_name: &str,
  profile_data_path: &Path,
) -> Option<PathBuf> {
  let accounts: Vec<Account> = for_profile(profile_id)
    .into_iter()
    .filter(|a| a.in_extension)
    .collect();
  let capture = settings().capture;
  let session = crate::accounts_bridge::open_session(profile_id);
  let bridge = session
    .as_ref()
    .map(|(url, token)| (url.as_str(), token.as_str()));
  let dir = chromium_extension_dir(profile_data_path);
  let _ = std::fs::remove_dir_all(&dir);
  let write = || -> Result<(), String> {
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let put = |name: &str, data: &[u8]| -> Result<(), String> {
      std::fs::write(dir.join(name), data).map_err(|e| e.to_string())
    };
    put("manifest.json", EXT_CHROMIUM_MANIFEST.as_bytes())?;
    put(
      "data.js",
      extension_data(&accounts, bridge, capture, profile_name).as_bytes(),
    )?;
    put("icon.png", EXT_ICON_PNG)?;
    for (name, content) in EXT_FILES {
      put(name, content.as_bytes())?;
    }
    Ok(())
  };
  match write() {
    Ok(()) => {
      crate::app_dirs::restrict_to_owner(&dir);
      Some(dir)
    }
    Err(e) => {
      log::warn!("Assistant extension was not written profile={profile_id} err=\"{e}\"");
      None
    }
  }
}

/// After the browser exited: don't leave the passwords in the profile, and
/// retire the launch's bridge token.
pub fn remove_extension(profile_id: &str, profile_data_path: &Path) {
  let _ = std::fs::remove_file(extension_path(profile_data_path));
  let _ = std::fs::remove_dir_all(chromium_extension_dir(profile_data_path));
  crate::accounts_bridge::close_sessions(profile_id);
}

// --- Logins typed in the browser -------------------------------------------

/// What happens to a login the person types into a profile's browser.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum CaptureMode {
  /// Saved to Accounts right away, linked to the profile.
  #[default]
  Auto,
  /// Kept in the extension until the person clicks "Save" in its popup.
  Ask,
  Off,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AccountsSettings {
  #[serde(default)]
  pub capture: CaptureMode,
}

fn settings_file() -> PathBuf {
  crate::app_dirs::data_subdir()
    .join("accounts")
    .join("settings.json")
}

pub fn settings() -> AccountsSettings {
  std::fs::read_to_string(settings_file())
    .ok()
    .and_then(|s| serde_json::from_str(&s).ok())
    .unwrap_or_default()
}

pub fn save_settings(value: &AccountsSettings) -> Result<(), String> {
  let path = settings_file();
  if let Some(parent) = path.parent() {
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
  }
  let json = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
  std::fs::write(&path, json).map_err(|e| e.to_string())?;
  REV.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
  Ok(())
}

#[derive(Debug, Clone, Deserialize)]
pub struct CaptureInput {
  /// The page the form was on.
  pub url: String,
  #[serde(default)]
  pub login: String,
  pub password: String,
  /// "login", "signup" or "change".
  #[serde(default)]
  pub kind: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CaptureResult {
  /// "created", "updated" or "unchanged".
  pub status: String,
  pub id: String,
  pub site: String,
  pub login: String,
}

/// Prefixes that name a sign-in host rather than the site itself
/// ("accounts.google.com" is google.com's account).
const AUTH_PREFIXES: &[&str] = &[
  "www.",
  "m.",
  "mobile.",
  "login.",
  "signin.",
  "auth.",
  "accounts.",
  "account.",
  "id.",
  "sso.",
  "secure.",
  "passport.",
];

/// The site an account is saved under for a page address.
pub fn capture_site(url: &str) -> String {
  let host = url::Url::parse(url)
    .ok()
    .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
    .unwrap_or_else(|| url.trim().to_ascii_lowercase());
  let mut site = host.as_str();
  while let Some(prefix) = AUTH_PREFIXES.iter().find(|p| site.starts_with(**p)) {
    let rest = &site[prefix.len()..];
    // Keep at least "name.tld".
    if !rest.contains('.') {
      break;
    }
    site = rest;
  }
  site.to_string()
}

fn same_login(a: &Account, login: &str) -> bool {
  let login = login.trim();
  !login.is_empty() && (a.login.eq_ignore_ascii_case(login) || a.email.eq_ignore_ascii_case(login))
}

fn captured_login(a: &Account) -> String {
  if a.login.is_empty() {
    a.email.clone()
  } else {
    a.login.clone()
  }
}

/// The capture itself, on a list in memory: update the password of the
/// matching account linked to the profile, or add a new account.
fn apply_capture(
  accounts: &mut Vec<Account>,
  profile_id: &str,
  input: &CaptureInput,
  stamp: u64,
) -> Result<CaptureResult, String> {
  let password = &input.password;
  if password.is_empty() || password.len() > 1024 {
    return Err("No password".to_string());
  }
  let login = input.login.trim().to_string();
  if login.len() > 512 {
    return Err("Login is too long".to_string());
  }
  let site = capture_site(&input.url);
  if site.is_empty() {
    return Err("Unknown site".to_string());
  }
  let on_site =
    |a: &Account| a.profile_ids.iter().any(|p| p == profile_id) && site_matches(&a.site, &site);
  let existing_index = if login.is_empty() {
    // A page that asks only for the password: it can only be the profile's
    // one account on this site.
    let mut matching = accounts.iter().enumerate().filter(|(_, a)| on_site(a));
    match (matching.next(), matching.next()) {
      (Some((i, _)), None) => Some(i),
      (Some(_), Some(_)) => {
        return Err("Several accounts of this site; which one is unclear".to_string())
      }
      _ => None,
    }
  } else {
    accounts
      .iter()
      .position(|a| on_site(a) && same_login(a, &login))
  };
  if let Some(a) = existing_index.and_then(|i| accounts.get_mut(i)) {
    let status = if &a.password == password {
      "unchanged"
    } else {
      a.password = password.clone();
      a.updated_at = stamp;
      "updated"
    };
    return Ok(CaptureResult {
      status: status.into(),
      id: a.id.clone(),
      site: a.site.clone(),
      login: captured_login(a),
    });
  }
  if accounts.len() >= MAX_ACCOUNTS {
    return Err("Too many accounts".to_string());
  }
  let looks_like_email = login.contains('@') && !login.starts_with('@');
  let account = Account {
    id: uuid::Uuid::new_v4().to_string(),
    site: site.clone(),
    login: login.clone(),
    email: if looks_like_email {
      login.clone()
    } else {
      String::new()
    },
    password: password.clone(),
    tags: vec!["captured".to_string()],
    status: if input.kind == "signup" {
      "new".into()
    } else {
      String::new()
    },
    profile_ids: vec![profile_id.to_string()],
    in_extension: true,
    created_at: stamp,
    updated_at: stamp,
    ..Default::default()
  };
  let result = CaptureResult {
    status: "created".into(),
    id: account.id.clone(),
    site: account.site.clone(),
    login: account.login.clone(),
  };
  accounts.push(account);
  Ok(result)
}

/// Save a login typed in a profile's browser into Accounts.
pub fn capture(profile_id: &str, input: &CaptureInput) -> Result<CaptureResult, String> {
  // A dry run first: a login FreeNut already knows needs no vault write and
  // no change event.
  let mut snapshot = read_locked()?;
  let probe = apply_capture(&mut snapshot, profile_id, input, now())?;
  if probe.status == "unchanged" {
    return Ok(probe);
  }
  with_accounts(|accounts| apply_capture(accounts, profile_id, input, now()))
}

/// What a scenario's "Save account" step hands over, placeholders resolved.
#[derive(Debug, Clone, Default)]
pub struct RunAccount {
  pub site: String,
  pub login: String,
  pub password: String,
  pub email: String,
  pub email_password: String,
  pub phone: String,
  pub totp: String,
  pub seed: String,
  pub notes: String,
  pub status: String,
  pub tags: Vec<String>,
  pub cookies: String,
}

fn apply_run_account(
  accounts: &mut Vec<Account>,
  profile_id: &str,
  input: &RunAccount,
  stamp: u64,
) -> Result<CaptureResult, String> {
  let site = if input.site.trim().is_empty() {
    String::new()
  } else {
    capture_site(input.site.trim())
  };
  let key = if input.login.trim().is_empty() {
    input.email.trim()
  } else {
    input.login.trim()
  };
  let on_site =
    |a: &Account| a.profile_ids.iter().any(|p| p == profile_id) && site_matches(&a.site, &site);
  let index = if key.is_empty() {
    let mut matching = accounts.iter().enumerate().filter(|(_, a)| on_site(a));
    match (matching.next(), matching.next()) {
      (Some((i, _)), None) => Some(i),
      _ => None,
    }
  } else {
    accounts
      .iter()
      .position(|a| on_site(a) && same_login(a, key))
  };
  let created = index.is_none();
  if created && accounts.len() >= MAX_ACCOUNTS {
    return Err("Too many accounts".to_string());
  }
  let i = match index {
    Some(i) => i,
    None => {
      accounts.push(Account {
        id: uuid::Uuid::new_v4().to_string(),
        site: site.clone(),
        profile_ids: vec![profile_id.to_string()],
        in_extension: true,
        created_at: stamp,
        ..Default::default()
      });
      accounts.len() - 1
    }
  };
  let a = &mut accounts[i];
  for (field, value) in [
    (&mut a.login, &input.login),
    (&mut a.password, &input.password),
    (&mut a.email, &input.email),
    (&mut a.email_password, &input.email_password),
    (&mut a.phone, &input.phone),
    (&mut a.totp, &input.totp),
    (&mut a.seed, &input.seed),
    (&mut a.notes, &input.notes),
    (&mut a.status, &input.status),
    (&mut a.cookies, &input.cookies),
  ] {
    let value = value.trim();
    if !value.is_empty() {
      *field = value.to_string();
    }
  }
  for tag in &input.tags {
    if !a.tags.contains(tag) {
      a.tags.push(tag.clone());
    }
  }
  a.updated_at = stamp;
  Ok(CaptureResult {
    status: if created { "created" } else { "updated" }.to_string(),
    id: a.id.clone(),
    site: a.site.clone(),
    login: captured_login(a),
  })
}

/// Save the account a scenario run signed up for or used, linked to the
/// profile.
pub fn save_from_run(profile_id: &str, input: RunAccount) -> Result<CaptureResult, String> {
  if !input.totp.trim().is_empty() && parse_totp(&input.totp).is_none() {
    return Err(crate::backend_error("TOTP_KEY_INVALID"));
  }
  if input.login.trim().is_empty() && input.email.trim().is_empty() && input.password.is_empty() {
    return Err("Nothing to save: no login, e-mail or password".to_string());
  }
  with_accounts(|accounts| apply_run_account(accounts, profile_id, &input, now()))
}

/// Set the status of an account linked to the profile ("banned"...), from
/// the extension.
pub fn set_status_for_profile(profile_id: &str, id: &str, status: &str) -> Result<(), String> {
  let status = status.trim().chars().take(40).collect::<String>();
  with_accounts(|accounts| {
    let a = accounts
      .iter_mut()
      .find(|a| a.id == id && a.profile_ids.iter().any(|p| p == profile_id))
      .ok_or_else(|| "Account not found".to_string())?;
    a.status = status;
    a.updated_at = now();
    Ok(())
  })
}

// --- Commands ------------------------------------------------------------

#[tauri::command]
pub async fn accounts_list() -> Result<Vec<AccountView>, String> {
  list()
}

#[tauri::command]
pub async fn accounts_get(id: String) -> Result<Account, String> {
  get(&id)
}

#[tauri::command]
pub async fn accounts_save(account: Account) -> Result<AccountView, String> {
  save(account)
}

#[tauri::command]
pub async fn accounts_delete(ids: Vec<String>) -> Result<(), String> {
  delete(&ids)
}

#[tauri::command]
pub async fn accounts_link(
  account_ids: Vec<String>,
  profile_ids: Vec<String>,
  mode: String,
) -> Result<(), String> {
  link(&account_ids, &profile_ids, &mode)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn accounts_import(
  text: String,
  format: String,
  separator: Option<String>,
  site: Option<String>,
  tags: Option<Vec<String>>,
  profile_ids: Option<Vec<String>>,
  update_existing: Option<bool>,
) -> Result<ImportResult, String> {
  import(
    &text,
    &format,
    separator.as_deref().unwrap_or(""),
    site.as_deref().unwrap_or(""),
    &tags.unwrap_or_default(),
    &profile_ids.unwrap_or_default(),
    update_existing.unwrap_or(false),
  )
}

#[tauri::command]
pub async fn accounts_export(
  ids: Vec<String>,
  format: String,
  separator: Option<String>,
) -> Result<String, String> {
  export(&ids, &format, separator.as_deref().unwrap_or(":"))
}

#[tauri::command]
pub async fn accounts_totp_codes() -> Result<Vec<AccountCode>, String> {
  codes()
}

#[tauri::command]
pub async fn accounts_get_settings() -> Result<AccountsSettings, String> {
  Ok(settings())
}

#[tauri::command]
pub async fn accounts_set_settings(settings: AccountsSettings) -> Result<(), String> {
  save_settings(&settings)
}

#[derive(Debug, Clone, Serialize)]
pub struct CookieApplyResult {
  pub profile_id: String,
  pub written: usize,
  pub error: Option<String>,
}

#[tauri::command]
pub async fn accounts_apply_cookies(
  app: tauri::AppHandle,
  id: String,
) -> Result<Vec<CookieApplyResult>, String> {
  Ok(
    apply_cookies(&app, &id)
      .await?
      .into_iter()
      .map(|(profile_id, result)| match result {
        Ok(written) => CookieApplyResult {
          profile_id,
          written,
          error: None,
        },
        Err(e) => CookieApplyResult {
          profile_id,
          written: 0,
          error: Some(e),
        },
      })
      .collect(),
  )
}

/// A made-up person for a new account: the name, birthday and home town of
/// the automation's identities, with the name in latin letters for logins.
#[derive(Debug, Clone, Serialize)]
pub struct Persona {
  pub first_name: String,
  pub last_name: String,
  pub latin_first: String,
  pub latin_last: String,
  pub female: bool,
  /// YYYY-MM-DD
  pub birth_date: String,
  pub username: String,
  pub city: String,
  pub country: String,
}

fn persona_of(person: &crate::freenut_automation::identity::Identity) -> Persona {
  use crate::freenut_automation::identity::latinize;
  let (year, month, day) = person.birth;
  Persona {
    first_name: person.first_name.clone(),
    last_name: person.last_name.clone(),
    latin_first: latinize(&person.first_name),
    latin_last: latinize(&person.last_name),
    female: person.female,
    birth_date: format!("{year:04}-{month:02}-{day:02}"),
    username: person.username.clone(),
    city: person.city.clone(),
    country: person.country.clone(),
  }
}

/// A new persona with the names of `locale` ("ru", "de-DE"...).
#[tauri::command]
pub async fn accounts_persona(locale: String) -> Result<Persona, String> {
  use chrono::Datelike;
  let today = chrono::Local::now().date_naive();
  let person = crate::freenut_automation::identity::Identity::generate(
    &locale,
    (today.year(), today.month(), today.day()),
    None,
  );
  Ok(persona_of(&person))
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn seed_phrases_are_kept_imported_and_never_listed() {
    assert_eq!(canonical_field("mnemonic"), "seed");
    assert_eq!(canonical_field("seed_phrase"), "seed");
    assert_eq!(canonical_field("seedphrase"), "seed");
    assert_eq!(canonical_field("recovery_phrase"), "seed");
    assert_eq!(canonical_field("backup_codes"), "seed");
    assert_eq!(canonical_field("seed"), "seed");
    assert!(IMPORT_FIELDS.contains(&"seed"));
    let mut a = Account {
      login: "user".into(),
      ..Account::default()
    };
    set_field(
      &mut a,
      "seed",
      "  legal winner thank year wave sausage worth useful legal winner thank yellow ",
    );
    assert_eq!(
      a.seed,
      "legal winner thank year wave sausage worth useful legal winner thank yellow"
    );
    // Backup codes keep their lines; only the ends are trimmed.
    a.seed = "\n 1111-2222\n3333-4444 \n".to_string();
    let a = normalize(a).expect("a valid account");
    assert_eq!(a.seed, "1111-2222\n3333-4444");
    let listed = view(&a);
    assert!(listed.has_seed);
    let json = serde_json::to_value(&listed).expect("the list entry serializes");
    assert!(
      json.get("seed").is_none(),
      "the list never carries the phrase"
    );
    assert_eq!(json.get("has_seed"), Some(&serde_json::Value::Bool(true)));
    assert!(!view(&Account::default()).has_seed);
    // Files saved before the field existed still load.
    let old: Account =
      serde_json::from_str(r#"{"login":"u","password":"p"}"#).expect("an old account");
    assert_eq!(old.seed, "");
  }

  #[test]
  fn personas_have_latin_names_and_real_birthdays() {
    use chrono::Datelike;
    let today = (2025, 6, 15);
    let limit = chrono::NaiveDate::from_ymd_opt(2025, 6, 15).expect("a date");
    for locale in ["en", "ru-RU", "uk", "de", "fr", "es", "tr", "pl", "xx"] {
      for _ in 0..20 {
        let person = crate::freenut_automation::identity::Identity::generate(locale, today, None);
        let p = persona_of(&person);
        assert!(
          !p.first_name.is_empty() && !p.last_name.is_empty(),
          "{locale}: {p:?}"
        );
        for latin in [&p.latin_first, &p.latin_last] {
          assert!(!latin.is_empty(), "{locale}: {p:?}");
          assert!(
            latin
              .chars()
              .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit()),
            "{locale}: {p:?}"
          );
        }
        let birth =
          chrono::NaiveDate::parse_from_str(&p.birth_date, "%Y-%m-%d").expect("an ISO birthday");
        assert!(birth < limit && birth.year() > 1900, "{locale}: {p:?}");
        assert_eq!(p.female, person.female);
        assert_eq!(p.username, person.username);
      }
    }
  }

  #[test]
  fn split_keeps_the_rest_in_the_last_field() {
    assert_eq!(
      split_line("user:pa:ss", ":", 2),
      vec!["user".to_string(), "pa:ss".to_string()]
    );
    assert_eq!(split_line("a;b;c", ";", 5).len(), 3);
  }

  #[test]
  fn cookies_json_stays_whole_in_any_column() {
    let line = r#"user|pass|[{"name":"c_user","value":"1|2"}]|mail@x.com|mp"#;
    let parts = split_line(line, "|", 5);
    assert_eq!(parts.len(), 5);
    assert_eq!(parts[2], r#"[{"name":"c_user","value":"1|2"}]"#);
    assert_eq!(parts[3], "mail@x.com");
    // ":" inside the JSON doesn't split it either.
    let parts = split_line(r#"u:p:{"a":"b:c"}:note"#, ":", 4);
    assert_eq!(parts[2], r#"{"a":"b:c"}"#);
    assert_eq!(parts[3], "note");
    // Unbalanced brackets in a password split as plain text.
    assert_eq!(split_line("u:[pa:ss", ":", 3), vec!["u", "[pa", "ss"]);
    // The separator count ignores the JSON.
    assert_eq!(
      detect_separator(&[r#"u;p;[{"a":"1|2|3|4"}]"#, "v;q;[]"], 3),
      ";"
    );
  }

  #[test]
  fn seller_field_names_and_extra_columns() {
    assert_eq!(canonical_field("2fa"), "totp");
    assert_eq!(canonical_field("mailpass"), "email_password");
    assert_eq!(canonical_field("ua"), "user_agent");
    let mut a = Account::default();
    set_field(&mut a, "user_agent", "Mozilla/5.0 (X11; Linux)");
    set_field(&mut a, "token", "EAAB123");
    set_field(&mut a, "notes", "bought 01.02");
    assert_eq!(
      a.notes,
      "User-Agent: Mozilla/5.0 (X11; Linux)\nToken: EAAB123\nbought 01.02"
    );
    // Base64 of a JSON cookie export is stored decoded.
    use base64::Engine;
    let json = r#"[{"name":"sid","value":"1","domain":".x.com"}]"#;
    let b64 = base64::engine::general_purpose::STANDARD.encode(json);
    set_field(&mut a, "cookies", &b64);
    assert_eq!(a.cookies, json);
    set_field(&mut a, "cookies", "sid=1; lang=en");
    assert_eq!(a.cookies, "sid=1; lang=en");
  }

  #[test]
  fn separator_detection() {
    assert_eq!(detect_separator(&["a\tb"], 2), "\t");
    assert_eq!(detect_separator(&["a;b"], 2), ";");
    assert_eq!(detect_separator(&["a:b"], 2), ":");
    assert_eq!(detect_separator(&["a,b"], 2), ",");
    // A ";" inside one password doesn't beat ":" on every line.
    assert_eq!(
      detect_separator(&["user1:pa;ss:KEY", "user2:pass:KEY"], 3),
      ":"
    );
    assert_eq!(detect_separator(&["user1;pa:ss", "user2;pass"], 2), ";");
  }

  #[test]
  fn sites_match_with_subdomains_and_urls() {
    assert!(site_matches(
      "facebook.com",
      "https://www.facebook.com/login"
    ));
    assert!(site_matches("mail.google.com", "google.com"));
    assert!(!site_matches("google.com", "notgoogle.com"));
    assert!(!site_matches("", "google.com"));
  }

  #[test]
  fn extension_package_has_manifest_and_data() {
    let account = Account {
      login: "me".into(),
      password: "pw".into(),
      totp: "JBSWY3DPEHPK3PXP".into(),
      in_extension: true,
      ..Default::default()
    };
    let data = build_xpi(
      &[account],
      Some(("http://127.0.0.1:1", "t0ken")),
      CaptureMode::Auto,
      "Shop 1",
    )
    .unwrap();
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(data)).unwrap();
    for name in [
      "manifest.json",
      "data.js",
      "background.js",
      "popup.html",
      "capture.js",
      "gen.js",
    ] {
      assert!(archive.by_name(name).is_ok(), "{name} is missing");
    }
    let manifest: serde_json::Value = serde_json::from_str(EXT_MANIFEST).unwrap();
    assert_eq!(
      manifest
        .pointer("/browser_specific_settings/gecko/id")
        .and_then(|v| v.as_str()),
      Some(EXTENSION_ID)
    );
    let js = extension_data(
      &[Account {
        login: "me".into(),
        totp: "JBSWY3DPEHPK3PXP".into(),
        in_extension: true,
        ..Default::default()
      }],
      Some(("http://127.0.0.1:1", "t0ken")),
      CaptureMode::Ask,
      "  FB \"farm\" 07 ",
    );
    assert!(js.contains("\"secret\":\"JBSWY3DPEHPK3PXP\""), "{js}");
    assert!(js.contains("\"algorithm\":\"SHA1\""), "{js}");
    assert!(js.contains("const FREENUT_BRIDGE = {"), "{js}");
    assert!(js.contains("\"token\":\"t0ken\""), "{js}");
    assert!(js.contains("const FREENUT_CAPTURE = \"ask\";"), "{js}");
    assert!(
      js.contains(r#"const FREENUT_PROFILE = {"name":"FB \"farm\" 07"};"#),
      "{js}"
    );
    let offline = extension_data(&[], None, CaptureMode::Off, " ");
    assert!(
      offline.contains("const FREENUT_BRIDGE = null;"),
      "{offline}"
    );
    assert!(
      offline.contains("const FREENUT_PROFILE = null;"),
      "{offline}"
    );
  }

  #[test]
  fn extension_files_are_all_packed() {
    let manifest: serde_json::Value = serde_json::from_str(EXT_MANIFEST).unwrap();
    let mut needed: Vec<String> = Vec::new();
    for script in manifest
      .pointer("/background/scripts")
      .and_then(|v| v.as_array())
      .unwrap()
    {
      needed.push(script.as_str().unwrap().to_string());
    }
    for entry in manifest["content_scripts"].as_array().unwrap() {
      for script in entry["js"].as_array().unwrap() {
        needed.push(script.as_str().unwrap().to_string());
      }
    }
    let popup = include_str!("accounts_ext/popup.html");
    for part in popup.split("src=\"").skip(1) {
      needed.push(part.split('"').next().unwrap().to_string());
    }
    for name in needed {
      assert!(
        name == "data.js" || EXT_FILES.iter().any(|(file, _)| *file == name),
        "{name} is referenced but not packed"
      );
    }
  }

  fn capture_input(url: &str, login: &str, password: &str) -> CaptureInput {
    CaptureInput {
      url: url.into(),
      login: login.into(),
      password: password.into(),
      kind: "login".into(),
    }
  }

  #[test]
  fn captured_logins_create_then_update() {
    let profile = "11111111-1111-4111-8111-111111111111";
    let mut accounts = Vec::new();
    let first = apply_capture(
      &mut accounts,
      profile,
      &capture_input(
        "https://accounts.google.com/v3/signin",
        "me@gmail.com",
        "one",
      ),
      1,
    )
    .unwrap();
    assert_eq!(first.status, "created");
    assert_eq!(accounts[0].site, "google.com");
    assert_eq!(accounts[0].email, "me@gmail.com");
    assert_eq!(accounts[0].profile_ids, vec![profile.to_string()]);
    assert!(accounts[0].tags.contains(&"captured".to_string()));

    let again = apply_capture(
      &mut accounts,
      profile,
      &capture_input("https://mail.google.com/", "ME@gmail.com", "one"),
      2,
    )
    .unwrap();
    assert_eq!(again.status, "unchanged");

    let changed = apply_capture(
      &mut accounts,
      profile,
      &capture_input("https://google.com/", "me@gmail.com", "two"),
      3,
    )
    .unwrap();
    assert_eq!(changed.status, "updated");
    assert_eq!(accounts.len(), 1);
    assert_eq!(accounts[0].password, "two");

    // Password-only page: the one account of the site.
    let only_password = apply_capture(
      &mut accounts,
      profile,
      &capture_input("https://google.com/", "", "three"),
      4,
    )
    .unwrap();
    assert_eq!(only_password.status, "updated");
    assert_eq!(accounts[0].password, "three");

    // Another profile gets its own account.
    let other = apply_capture(
      &mut accounts,
      "22222222-2222-4222-8222-222222222222",
      &capture_input("https://google.com/", "me@gmail.com", "three"),
      5,
    )
    .unwrap();
    assert_eq!(other.status, "created");
    assert_eq!(accounts.len(), 2);

    assert!(apply_capture(
      &mut accounts,
      profile,
      &capture_input("https://google.com/", "x", ""),
      6
    )
    .is_err());
  }

  #[test]
  fn run_accounts_keep_their_seed() {
    let mut accounts = Vec::new();
    let run = |seed: &str| RunAccount {
      site: "wallet.example".into(),
      login: "holder".into(),
      seed: seed.into(),
      ..Default::default()
    };
    apply_run_account(&mut accounts, "p1", &run(" alpha beta \n"), 1).unwrap();
    assert_eq!(accounts[0].seed, "alpha beta");
    apply_run_account(&mut accounts, "p1", &run(""), 2).unwrap();
    assert_eq!(accounts.len(), 1);
    assert_eq!(
      accounts[0].seed, "alpha beta",
      "an empty seed keeps the saved one"
    );
    apply_run_account(&mut accounts, "p1", &run("gamma"), 3).unwrap();
    assert_eq!(accounts[0].seed, "gamma");
  }

  #[test]
  fn run_accounts_merge_into_existing_ones() {
    let profile = "11111111-1111-4111-8111-111111111111";
    let mut accounts = Vec::new();
    let first = apply_run_account(
      &mut accounts,
      profile,
      &RunAccount {
        site: "https://www.tiktok.com/signup".into(),
        login: "dancer_01".into(),
        password: "pw".into(),
        status: "new".into(),
        tags: vec!["autoreg".into()],
        ..Default::default()
      },
      1,
    )
    .unwrap();
    assert_eq!(first.status, "created");
    assert_eq!(accounts[0].site, "tiktok.com");
    let second = apply_run_account(
      &mut accounts,
      profile,
      &RunAccount {
        site: "tiktok.com".into(),
        login: "dancer_01".into(),
        phone: "+15550100".into(),
        tags: vec!["autoreg".into(), "phone".into()],
        ..Default::default()
      },
      2,
    )
    .unwrap();
    assert_eq!(second.status, "updated");
    assert_eq!(accounts.len(), 1);
    assert_eq!(accounts[0].password, "pw", "empty fields keep old values");
    assert_eq!(accounts[0].phone, "+15550100");
    assert_eq!(
      accounts[0].tags,
      vec!["autoreg".to_string(), "phone".to_string()]
    );
  }

  #[test]
  fn capture_sites_drop_sign_in_hosts() {
    assert_eq!(
      capture_site("https://accounts.google.com/signin/v2"),
      "google.com"
    );
    assert_eq!(
      capture_site("https://www.facebook.com/login"),
      "facebook.com"
    );
    assert_eq!(capture_site("https://m.vk.com/"), "vk.com");
    assert_eq!(
      capture_site("https://login.example.co.uk/"),
      "example.co.uk"
    );
    // "id.me" is a site, not a prefix of one.
    assert_eq!(capture_site("https://id.me/"), "id.me");
    assert_eq!(
      capture_site("https://shop.example.com/a"),
      "shop.example.com"
    );
  }
}
