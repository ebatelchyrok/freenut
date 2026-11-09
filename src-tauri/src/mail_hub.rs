//! The mail hub: every address a profile can sign up with, in one place.
//!
//! * **Sources** are real mailboxes the letters arrive in: an iCloud account
//!   (IMAP with an app-specific password, plus the web session that creates
//!   "Hide My Email" addresses) or any IMAP mailbox.
//! * **Aliases** are the addresses themselves: iCloud Hide My Email
//!   (`xxx_yyy@icloud.com`), `name+tag@` plus-addresses, throwaway mailboxes
//!   of the temp-mail services, or addresses typed in by hand. An alias may be
//!   linked to any number of profiles; a profile sees its own aliases in its
//!   dialog, in its browser extension and in scenarios.
//!
//! Everything is sealed with the installation's vault key, like accounts.

use crate::freenut_automation::temp_mail::{self, Mailbox};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

const MAGIC: &[u8; 6] = b"FNMAI1";
const MAX_ALIASES: usize = 50_000;

static LOCK: Mutex<()> = Mutex::new(());
pub static REV: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MailSource {
  #[serde(default)]
  pub id: String,
  #[serde(default)]
  pub name: String,
  /// "icloud" or "imap".
  #[serde(default)]
  pub kind: String,
  /// The mailbox's own address (an Apple ID, `name@icloud.com`).
  #[serde(default)]
  pub address: String,
  #[serde(default)]
  pub imap_host: String,
  #[serde(default)]
  pub imap_port: u16,
  #[serde(default)]
  pub imap_user: String,
  /// App-specific password (iCloud) or the mailbox password.
  #[serde(default)]
  pub imap_password: String,
  /// Cookies of a signed-in icloud.com session (creates Hide My Email).
  #[serde(default)]
  pub icloud_cookies: String,
  #[serde(default)]
  pub created_at: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SourceView {
  pub id: String,
  pub name: String,
  pub kind: String,
  pub address: String,
  pub imap_host: String,
  pub imap_port: u16,
  pub imap_user: String,
  pub has_imap_password: bool,
  pub has_icloud_cookies: bool,
  pub alias_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Alias {
  #[serde(default)]
  pub id: String,
  #[serde(default)]
  pub address: String,
  /// "hme", "plus", "temp" or "manual".
  #[serde(default)]
  pub kind: String,
  /// For "temp": the service that holds the mailbox.
  #[serde(default)]
  pub service: String,
  #[serde(default)]
  pub source_id: String,
  #[serde(default)]
  pub label: String,
  #[serde(default)]
  pub note: String,
  /// iCloud's id of the address (to switch it off later).
  #[serde(default)]
  pub anonymous_id: String,
  #[serde(default)]
  pub profile_ids: Vec<String>,
  #[serde(default = "yes")]
  pub active: bool,
  /// What a temp mailbox needs to be read again (session, token...).
  #[serde(default)]
  pub secret: HashMap<String, String>,
  #[serde(default)]
  pub created_at: u64,
}

fn yes() -> bool {
  true
}

/// What the table shows: the secrets stay in the vault.
#[derive(Debug, Clone, Serialize)]
pub struct AliasView {
  pub id: String,
  pub address: String,
  pub kind: String,
  pub service: String,
  pub source_id: String,
  pub label: String,
  pub note: String,
  pub profile_ids: Vec<String>,
  pub active: bool,
  pub readable: bool,
  pub has_password: bool,
  pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct LetterView {
  pub id: String,
  pub from: String,
  pub subject: String,
  pub text: String,
  pub code: String,
  pub link: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ServiceView {
  pub id: String,
  pub name: String,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct SourceTest {
  /// Letters in the inbox (None: IMAP is not set up).
  pub imap_messages: Option<usize>,
  /// Hide My Email addresses of the account (None: no web session).
  pub hme_addresses: Option<usize>,
  pub imap_error: Option<String>,
  pub hme_error: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct CreateRequest {
  /// "hme", "plus" or "temp".
  pub kind: String,
  #[serde(default)]
  pub source_id: String,
  /// For "temp": the service id (see [`temp_mail::SERVICES`]).
  #[serde(default)]
  pub service: String,
  #[serde(default)]
  pub label: String,
  #[serde(default)]
  pub note: String,
  #[serde(default)]
  pub profile_ids: Vec<String>,
  #[serde(default = "one")]
  pub count: u32,
}

fn one() -> u32 {
  1
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct Store {
  #[serde(default)]
  sources: Vec<MailSource>,
  #[serde(default)]
  aliases: Vec<Alias>,
}

fn now() -> u64 {
  std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|d| d.as_secs())
    .unwrap_or(0)
}

fn file() -> PathBuf {
  crate::app_dirs::data_subdir().join("mail").join("hub.dat")
}

fn read_all() -> Result<Store, String> {
  match crate::vault::open(&file(), MAGIC)? {
    None => Ok(Store::default()),
    Some(json) => {
      serde_json::from_str(&json).map_err(|e| format!("The mail file is unreadable: {e}"))
    }
  }
}

fn write_all(store: &Store) -> Result<(), String> {
  let path = file();
  if store.sources.is_empty() && store.aliases.is_empty() {
    return match std::fs::remove_file(&path) {
      Ok(()) => Ok(()),
      Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
      Err(e) => Err(e.to_string()),
    };
  }
  let json = serde_json::to_string(store).map_err(|e| e.to_string())?;
  crate::vault::seal(&path, MAGIC, &json)?;
  crate::app_dirs::restrict_to_owner(&path);
  Ok(())
}

fn with_store<R>(f: impl FnOnce(&mut Store) -> Result<R, String>) -> Result<R, String> {
  let _guard = LOCK.lock().map_err(|_| "Mail is busy".to_string())?;
  let mut store = read_all()?;
  let result = f(&mut store)?;
  write_all(&store)?;
  REV.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
  if let Err(e) = crate::events::emit_empty("mail-changed") {
    log::debug!("Event emit failed event=mail-changed err=\"{e}\"");
  }
  Ok(result)
}

fn read_locked() -> Result<Store, String> {
  let _guard = LOCK.lock().map_err(|_| "Mail is busy".to_string())?;
  read_all()
}

fn fail(detail: impl std::fmt::Display) -> String {
  crate::backend_error_with_detail("MAIL_FAILED", detail)
}

fn alias_view(a: &Alias, sources: &[MailSource]) -> AliasView {
  let readable = match a.kind.as_str() {
    "temp" => !a.secret.is_empty() || !a.service.is_empty(),
    _ => sources
      .iter()
      .any(|s| s.id == a.source_id && !s.imap_password.is_empty()),
  };
  AliasView {
    id: a.id.clone(),
    address: a.address.clone(),
    kind: a.kind.clone(),
    service: a.service.clone(),
    source_id: a.source_id.clone(),
    label: a.label.clone(),
    note: a.note.clone(),
    profile_ids: a.profile_ids.clone(),
    active: a.active,
    readable,
    has_password: a.secret.contains_key("password"),
    created_at: a.created_at,
  }
}

fn source_view(s: &MailSource, aliases: &[Alias]) -> SourceView {
  SourceView {
    id: s.id.clone(),
    name: s.name.clone(),
    kind: s.kind.clone(),
    address: s.address.clone(),
    imap_host: s.imap_host.clone(),
    imap_port: s.imap_port,
    imap_user: s.imap_user.clone(),
    has_imap_password: !s.imap_password.is_empty(),
    has_icloud_cookies: !s.icloud_cookies.trim().is_empty(),
    alias_count: aliases.iter().filter(|a| a.source_id == s.id).count(),
  }
}

pub fn services() -> Vec<ServiceView> {
  temp_mail::SERVICES
    .iter()
    .map(|(id, name)| ServiceView {
      id: (*id).to_string(),
      name: (*name).to_string(),
    })
    .collect()
}

// --- Sources -------------------------------------------------------------

/// Fill in what a kind implies (iCloud's server) and check the rest.
fn normalize_source(mut s: MailSource) -> Result<MailSource, String> {
  s.name = s.name.trim().to_string();
  s.address = s.address.trim().to_string();
  s.imap_host = s.imap_host.trim().to_string();
  s.imap_user = s.imap_user.trim().to_string();
  if s.kind != "imap" {
    s.kind = "icloud".to_string();
  }
  if s.kind == "icloud" {
    if s.imap_host.is_empty() {
      s.imap_host = "imap.mail.me.com".to_string();
    }
    if s.imap_user.is_empty() {
      s.imap_user = s.address.clone();
    }
  }
  if s.imap_port == 0 {
    s.imap_port = 993;
  }
  if s.name.is_empty() {
    s.name = if s.address.is_empty() {
      s.imap_host.clone()
    } else {
      s.address.clone()
    };
  }
  if s.address.is_empty() && s.imap_user.contains('@') {
    s.address = s.imap_user.clone();
  }
  if s.name.is_empty() {
    return Err(crate::backend_error("MAIL_SOURCE_INVALID"));
  }
  Ok(s)
}

pub fn source_list() -> Result<Vec<SourceView>, String> {
  let store = read_locked()?;
  Ok(
    store
      .sources
      .iter()
      .map(|s| source_view(s, &store.aliases))
      .collect(),
  )
}

/// Saving keeps the stored secrets when the form leaves them empty.
pub fn source_save(source: MailSource) -> Result<SourceView, String> {
  let mut source = normalize_source(source)?;
  with_store(|store| {
    if let Some(old) = store.sources.iter().find(|s| s.id == source.id) {
      if source.imap_password.is_empty() {
        source.imap_password = old.imap_password.clone();
      }
      if source.icloud_cookies.trim().is_empty() {
        source.icloud_cookies = old.icloud_cookies.clone();
      }
      source.created_at = old.created_at;
    } else {
      source.id = uuid::Uuid::new_v4().to_string();
      source.created_at = now();
    }
    let view = source_view(&source, &store.aliases);
    match store.sources.iter_mut().find(|s| s.id == source.id) {
      Some(slot) => *slot = source,
      None => store.sources.push(source),
    }
    Ok(view)
  })
}

pub fn source_delete(id: &str) -> Result<(), String> {
  with_store(|store| {
    store.sources.retain(|s| s.id != id);
    // Their aliases stay (the addresses still exist) but can't be read.
    Ok(())
  })
}

fn source_get(id: &str) -> Result<MailSource, String> {
  read_locked()?
    .sources
    .into_iter()
    .find(|s| s.id == id)
    .ok_or_else(|| crate::backend_error("MAIL_SOURCE_NOT_FOUND"))
}

fn imap_of(s: &MailSource) -> crate::mail_imap::ImapAccount {
  crate::mail_imap::ImapAccount {
    host: s.imap_host.clone(),
    port: s.imap_port,
    user: if s.imap_user.is_empty() {
      s.address.clone()
    } else {
      s.imap_user.clone()
    },
    password: s.imap_password.clone(),
  }
}

fn http() -> Result<reqwest::Client, String> {
  reqwest::Client::builder()
    .timeout(std::time::Duration::from_secs(45))
    .build()
    .map_err(fail)
}

pub async fn source_test(id: &str) -> Result<SourceTest, String> {
  let source = source_get(id)?;
  let mut out = SourceTest::default();
  if !source.imap_password.is_empty() {
    match crate::mail_imap::test(&imap_of(&source)).await {
      Ok(n) => out.imap_messages = Some(n),
      Err(e) => out.imap_error = Some(e),
    }
  }
  if source.kind == "icloud" && !source.icloud_cookies.trim().is_empty() {
    match crate::icloud_hme::Hme::connect(http()?, &source.icloud_cookies).await {
      Ok(hme) => match hme.list().await {
        Ok(list) => out.hme_addresses = Some(list.len()),
        Err(e) => out.hme_error = Some(e),
      },
      Err(e) => out.hme_error = Some(e),
    }
  }
  Ok(out)
}

// --- Aliases -------------------------------------------------------------

pub fn alias_list() -> Result<Vec<AliasView>, String> {
  let store = read_locked()?;
  Ok(
    store
      .aliases
      .iter()
      .map(|a| alias_view(a, &store.sources))
      .collect(),
  )
}

pub fn alias_get(id: &str) -> Result<Alias, String> {
  read_locked()?
    .aliases
    .into_iter()
    .find(|a| a.id == id)
    .ok_or_else(|| crate::backend_error("MAIL_ALIAS_NOT_FOUND"))
}

pub fn for_profile(profile_id: &str) -> Vec<Alias> {
  read_locked()
    .map(|s| {
      s.aliases
        .into_iter()
        .filter(|a| a.active && a.profile_ids.iter().any(|p| p == profile_id))
        .collect()
    })
    .unwrap_or_default()
}

fn clean_profiles(ids: &[String]) -> Vec<String> {
  let mut seen = std::collections::HashSet::new();
  ids
    .iter()
    .filter(|p| uuid::Uuid::parse_str(p).is_ok() && seen.insert((*p).clone()))
    .cloned()
    .collect()
}

fn insert_alias(mut alias: Alias) -> Result<AliasView, String> {
  alias.id = uuid::Uuid::new_v4().to_string();
  alias.created_at = now();
  alias.profile_ids = clean_profiles(&alias.profile_ids);
  with_store(|store| {
    if store.aliases.len() >= MAX_ALIASES {
      return Err(crate::backend_error("MAIL_LIMIT_REACHED"));
    }
    let view = alias_view(&alias, &store.sources);
    store.aliases.push(alias);
    Ok(view)
  })
}

/// Edit what a person can edit (label, note, profiles, on/off), or add an
/// address by hand (empty id).
pub fn alias_save(input: Alias) -> Result<AliasView, String> {
  let address = input.address.trim().to_string();
  if input.id.is_empty() {
    if !address.contains('@') {
      return Err(crate::backend_error("MAIL_ADDRESS_INVALID"));
    }
    return insert_alias(Alias {
      address,
      kind: if input.kind == "plus" {
        "plus"
      } else {
        "manual"
      }
      .to_string(),
      source_id: input.source_id,
      label: input.label.trim().to_string(),
      note: input.note,
      profile_ids: input.profile_ids,
      active: true,
      ..Alias::default()
    });
  }
  with_store(|store| {
    let sources = store.sources.clone();
    let alias = store
      .aliases
      .iter_mut()
      .find(|a| a.id == input.id)
      .ok_or_else(|| crate::backend_error("MAIL_ALIAS_NOT_FOUND"))?;
    alias.label = input.label.trim().to_string();
    alias.note = input.note;
    alias.profile_ids = clean_profiles(&input.profile_ids);
    alias.active = input.active;
    if matches!(alias.kind.as_str(), "manual" | "plus") && !input.source_id.is_empty() {
      alias.source_id = input.source_id;
    }
    Ok(alias_view(alias, &sources))
  })
}

/// Link the aliases to the profiles: "add" (default), "unlink", "replace".
pub fn alias_link(ids: &[String], profile_ids: &[String], mode: &str) -> Result<(), String> {
  let profiles = clean_profiles(profile_ids);
  with_store(|store| {
    for a in store.aliases.iter_mut().filter(|a| ids.contains(&a.id)) {
      match mode {
        "unlink" => a.profile_ids.retain(|p| !profiles.contains(p)),
        "replace" => a.profile_ids = profiles.clone(),
        _ => {
          for p in &profiles {
            if !a.profile_ids.contains(p) {
              a.profile_ids.push(p.clone());
            }
          }
        }
      }
    }
    Ok(())
  })
}

pub fn forget_profile(profile_id: &str) {
  let _ = with_store(|store| {
    for a in store.aliases.iter_mut() {
      a.profile_ids.retain(|p| p != profile_id);
    }
    Ok(())
  });
}

/// Delete aliases; with `remove_remote` also switch the iCloud addresses off.
pub async fn alias_delete(ids: Vec<String>, remove_remote: bool) -> Result<(), String> {
  if remove_remote {
    let store = read_locked()?;
    let mut hmes: HashMap<String, crate::icloud_hme::Hme> = HashMap::new();
    for alias in store.aliases.iter().filter(|a| ids.contains(&a.id)) {
      if alias.kind != "hme" || alias.anonymous_id.is_empty() {
        continue;
      }
      let Some(source) = store.sources.iter().find(|s| s.id == alias.source_id) else {
        continue;
      };
      if !hmes.contains_key(&source.id) {
        let hme = crate::icloud_hme::Hme::connect(http()?, &source.icloud_cookies)
          .await
          .map_err(fail)?;
        hmes.insert(source.id.clone(), hme);
      }
      hmes[&source.id]
        .deactivate(&alias.anonymous_id, true)
        .await
        .map_err(fail)?;
    }
  }
  with_store(|store| {
    store.aliases.retain(|a| !ids.contains(&a.id));
    Ok(())
  })
}

fn plus_address(base: &str, tag: &str) -> Result<String, String> {
  let (local, domain) = base
    .split_once('@')
    .ok_or_else(|| crate::backend_error("MAIL_ADDRESS_INVALID"))?;
  let local = local.split('+').next().unwrap_or(local);
  let tag: String = tag
    .to_ascii_lowercase()
    .chars()
    .filter(|c| c.is_ascii_alphanumeric())
    .take(24)
    .collect();
  Ok(format!("{local}+{tag}@{domain}"))
}

fn random_tag() -> String {
  use rand::RngExt;
  let mut rng = rand::rng();
  (0..8)
    .map(|_| {
      let n = rng.random_range(0..36u8);
      if n < 10 {
        (b'0' + n) as char
      } else {
        (b'a' + n - 10) as char
      }
    })
    .collect()
}

/// Make `request.count` new aliases.
pub async fn alias_create(request: CreateRequest) -> Result<Vec<AliasView>, String> {
  let count = request.count.clamp(1, 50) as usize;
  let mut out = Vec::new();
  match request.kind.as_str() {
    "hme" => {
      let source = source_get(&request.source_id)?;
      if source.icloud_cookies.trim().is_empty() {
        return Err(crate::backend_error("MAIL_ICLOUD_SESSION_MISSING"));
      }
      let hme = crate::icloud_hme::Hme::connect(http()?, &source.icloud_cookies)
        .await
        .map_err(fail)?;
      for n in 0..count {
        let label = if request.label.trim().is_empty() {
          "FreeNut".to_string()
        } else if count > 1 {
          format!("{} {}", request.label.trim(), n + 1)
        } else {
          request.label.trim().to_string()
        };
        let created = hme.create(&label, &request.note).await.map_err(fail)?;
        out.push(insert_alias(Alias {
          address: created.address,
          kind: "hme".into(),
          source_id: source.id.clone(),
          label,
          note: request.note.clone(),
          anonymous_id: created.anonymous_id,
          profile_ids: request.profile_ids.clone(),
          active: true,
          ..Alias::default()
        })?);
        if n + 1 < count {
          // Apple limits how fast addresses may be made.
          tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        }
      }
    }
    "plus" => {
      let source = source_get(&request.source_id)?;
      let base = if source.address.contains('@') {
        source.address.clone()
      } else {
        source.imap_user.clone()
      };
      for n in 0..count {
        let tag = if request.label.trim().is_empty() || count > 1 {
          random_tag()
        } else {
          request.label.clone()
        };
        out.push(insert_alias(Alias {
          address: plus_address(&base, &tag)?,
          kind: "plus".into(),
          source_id: source.id.clone(),
          label: if request.label.trim().is_empty() {
            String::new()
          } else if count > 1 {
            format!("{} {}", request.label.trim(), n + 1)
          } else {
            request.label.trim().to_string()
          },
          note: request.note.clone(),
          profile_ids: request.profile_ids.clone(),
          active: true,
          ..Alias::default()
        })?);
      }
    }
    "temp" => {
      let client = http()?;
      for n in 0..count {
        let hint = format!("{}{}", request.label.trim(), random_tag());
        let mailbox = temp_mail::create_at(&client, &request.service, &hint)
          .await
          .map_err(fail)?;
        out.push(insert_alias(temp_alias(
          &request.service,
          &mailbox,
          &request.label,
          &request.profile_ids,
          n,
        ))?);
      }
    }
    _ => return Err(crate::backend_error("MAIL_KIND_INVALID")),
  }
  Ok(out)
}

fn temp_alias(
  service: &str,
  mailbox: &Mailbox,
  label: &str,
  profiles: &[String],
  n: usize,
) -> Alias {
  let mut secret = mailbox.extra.clone();
  if !mailbox.password.is_empty() {
    secret.insert("password".into(), mailbox.password.clone());
  }
  if !mailbox.token.is_empty() {
    secret.insert("token".into(), mailbox.token.clone());
  }
  if !mailbox.api.is_empty() {
    secret.insert("api".into(), mailbox.api.clone());
  }
  Alias {
    address: mailbox.address.clone(),
    kind: "temp".into(),
    service: if service.trim().is_empty() {
      "mail.tm".to_string()
    } else {
      service.trim().to_string()
    },
    label: if n > 0 && !label.trim().is_empty() {
      format!("{} {}", label.trim(), n + 1)
    } else {
      label.trim().to_string()
    },
    profile_ids: profiles.to_vec(),
    active: true,
    secret,
    ..Alias::default()
  }
}

/// Pull the Hide My Email addresses the account already has into the hub.
pub async fn hme_import(source_id: &str) -> Result<usize, String> {
  let source = source_get(source_id)?;
  if source.icloud_cookies.trim().is_empty() {
    return Err(crate::backend_error("MAIL_ICLOUD_SESSION_MISSING"));
  }
  let hme = crate::icloud_hme::Hme::connect(http()?, &source.icloud_cookies)
    .await
    .map_err(fail)?;
  let list = hme.list().await.map_err(fail)?;
  with_store(|store| {
    let mut added = 0;
    for item in list {
      if store
        .aliases
        .iter()
        .any(|a| a.address.eq_ignore_ascii_case(&item.address))
      {
        continue;
      }
      store.aliases.push(Alias {
        id: uuid::Uuid::new_v4().to_string(),
        address: item.address,
        kind: "hme".into(),
        source_id: source.id.clone(),
        label: item.label,
        anonymous_id: item.anonymous_id,
        active: item.active,
        created_at: now(),
        ..Alias::default()
      });
      added += 1;
    }
    Ok(added)
  })
}

// --- Reading the letters -------------------------------------------------

/// The mailbox of an alias, ready for `temp_mail::inbox`.
pub fn mailbox_of(alias: &Alias, sources: &[MailSource]) -> Result<Mailbox, String> {
  if alias.kind == "temp" {
    let mut extra = alias.secret.clone();
    let api = extra.remove("api").unwrap_or_default();
    let password = extra.remove("password").unwrap_or_default();
    let token = extra.remove("token").unwrap_or_default();
    return Ok(Mailbox {
      kind: temp_mail::other_kind(&alias.service)
        .map(str::to_string)
        .unwrap_or_default(),
      extra,
      api,
      address: alias.address.clone(),
      password,
      token,
      seen: Vec::new(),
    });
  }
  let source = sources
    .iter()
    .find(|s| s.id == alias.source_id)
    .ok_or_else(|| crate::backend_error("MAIL_SOURCE_NOT_FOUND"))?;
  if source.imap_password.is_empty() {
    return Err(crate::backend_error("MAIL_IMAP_NOT_SET"));
  }
  let imap = imap_of(source);
  let mut extra = HashMap::new();
  extra.insert("host".to_string(), imap.host);
  extra.insert("port".to_string(), imap.port.to_string());
  extra.insert("user".to_string(), imap.user);
  extra.insert("password".to_string(), imap.password);
  extra.insert("alias".to_string(), alias.address.clone());
  Ok(Mailbox {
    kind: "imap".into(),
    extra,
    address: alias.address.clone(),
    ..Mailbox::default()
  })
}

fn short(text: &str, max: usize) -> String {
  let text: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
  text.chars().take(max).collect()
}

/// The newest letters of an alias with the code and link found in them.
pub async fn alias_inbox(id: &str, limit: usize) -> Result<Vec<LetterView>, String> {
  let store = read_locked()?;
  let alias = store
    .aliases
    .iter()
    .find(|a| a.id == id)
    .cloned()
    .ok_or_else(|| crate::backend_error("MAIL_ALIAS_NOT_FOUND"))?;
  let mailbox = mailbox_of(&alias, &store.sources)?;
  let client = http()?;
  let list = temp_mail::inbox(&client, &mailbox).await.map_err(fail)?;
  let mut out = Vec::new();
  for summary in list.into_iter().take(limit.clamp(1, 20)) {
    let letter_id = summary
      .get("id")
      .and_then(Value::as_str)
      .unwrap_or("")
      .to_string();
    let letter = match temp_mail::open(&client, &mailbox, &letter_id).await {
      Ok(full) => temp_mail::letter_from(&summary, Some(&full)),
      Err(_) => temp_mail::letter_from(&summary, None),
    };
    out.push(LetterView {
      id: letter_id,
      code: temp_mail::extract_code(&letter, "")
        .ok()
        .flatten()
        .unwrap_or_default(),
      link: temp_mail::extract_link(&letter, "").unwrap_or_default(),
      from: letter.from.clone(),
      subject: letter.subject.clone(),
      text: short(&letter.text, 600),
    });
  }
  Ok(out)
}

/// The newest code that came to any alias of the profile (for its browser
/// extension).
pub async fn latest_code_for_profile(
  profile_id: &str,
) -> Result<Option<(String, LetterView)>, String> {
  let aliases = for_profile(profile_id);
  let mut best: Option<(String, LetterView)> = None;
  for alias in aliases.iter().take(6) {
    if let Ok(letters) = alias_inbox(&alias.id, 3).await {
      if let Some(letter) = letters
        .into_iter()
        .find(|l| !l.code.is_empty() || !l.link.is_empty())
      {
        best = Some((alias.address.clone(), letter));
        break;
      }
    }
  }
  Ok(best)
}

// --- Scenarios -----------------------------------------------------------

/// A `temp_mail` step asking for a hub address ("icloud", "plus", "alias",
/// "alias:<address>"): returns its mailbox, or `None` for the plain temp-mail
/// services (the step then opens a fresh throwaway box).
pub async fn step_mailbox(
  service: &str,
  profile_id: &str,
  hint: &str,
) -> Result<Option<(Mailbox, Alias)>, String> {
  let lower = service.trim().to_ascii_lowercase();
  let (head, tail) = lower.split_once(':').unwrap_or((lower.as_str(), ""));
  if !matches!(head, "icloud" | "hme" | "plus" | "alias" | "profile") {
    return Ok(None);
  }
  let store = read_locked()?;
  let profile = vec![profile_id.to_string()];
  let alias = match head {
    "alias" | "profile" => {
      let own = store
        .aliases
        .iter()
        .filter(|a| a.active && a.profile_ids.iter().any(|p| p == profile_id));
      let tail = tail.trim();
      own
        .into_iter()
        .find(|a| tail.is_empty() || a.address.to_ascii_lowercase() == tail || a.id == tail)
        .cloned()
        .ok_or_else(|| crate::backend_error("MAIL_PROFILE_HAS_NO_ALIAS"))?
    }
    "plus" => {
      let source = store
        .sources
        .first()
        .cloned()
        .ok_or_else(|| crate::backend_error("MAIL_SOURCE_NOT_FOUND"))?;
      drop(store);
      let made = alias_create(CreateRequest {
        kind: "plus".into(),
        source_id: source.id,
        label: String::new(),
        profile_ids: profile,
        count: 1,
        ..CreateRequest::default()
      })
      .await?;
      alias_get(&made[0].id)?
    }
    _ => {
      let source = store
        .sources
        .iter()
        .find(|s| s.kind == "icloud" && !s.icloud_cookies.trim().is_empty())
        .cloned()
        .ok_or_else(|| crate::backend_error("MAIL_ICLOUD_SESSION_MISSING"))?;
      drop(store);
      let made = alias_create(CreateRequest {
        kind: "hme".into(),
        source_id: source.id,
        label: hint.to_string(),
        profile_ids: profile,
        count: 1,
        ..CreateRequest::default()
      })
      .await?;
      alias_get(&made[0].id)?
    }
  };
  let sources = read_locked()?.sources;
  let mailbox = mailbox_of(&alias, &sources)?;
  Ok(Some((mailbox, alias)))
}

/// Remember a throwaway mailbox a scenario opened, linked to its profile.
pub fn remember_temp(service: &str, mailbox: &Mailbox, profile_id: &str) {
  let _ = insert_alias(temp_alias(
    service,
    mailbox,
    "",
    &[profile_id.to_string()],
    0,
  ));
}

// --- Browser extension ---------------------------------------------------

/// The aliases of a profile as its extension sees them.
pub fn extension_aliases(profile_id: &str) -> Vec<Value> {
  for_profile(profile_id)
    .iter()
    .map(|a| {
      serde_json::json!({
        "id": a.id,
        "address": a.address,
        "kind": a.kind,
        "label": a.label,
      })
    })
    .collect()
}

// --- Commands ------------------------------------------------------------

#[tauri::command]
pub async fn mail_services() -> Result<Vec<ServiceView>, String> {
  Ok(services())
}

#[tauri::command]
pub async fn mail_sources_list() -> Result<Vec<SourceView>, String> {
  source_list()
}

#[tauri::command]
pub async fn mail_source_save(source: MailSource) -> Result<SourceView, String> {
  source_save(source)
}

#[tauri::command]
pub async fn mail_source_delete(id: String) -> Result<(), String> {
  source_delete(&id)
}

#[tauri::command]
pub async fn mail_source_test(id: String) -> Result<SourceTest, String> {
  source_test(&id).await
}

#[tauri::command]
pub async fn mail_aliases_list() -> Result<Vec<AliasView>, String> {
  alias_list()
}

#[tauri::command]
pub async fn mail_alias_create(request: CreateRequest) -> Result<Vec<AliasView>, String> {
  alias_create(request).await
}

#[tauri::command]
pub async fn mail_alias_save(alias: Alias) -> Result<AliasView, String> {
  alias_save(alias)
}

#[tauri::command]
pub async fn mail_alias_delete(ids: Vec<String>, remove_remote: bool) -> Result<(), String> {
  alias_delete(ids, remove_remote).await
}

#[tauri::command]
pub async fn mail_alias_link(
  ids: Vec<String>,
  profile_ids: Vec<String>,
  mode: String,
) -> Result<(), String> {
  alias_link(&ids, &profile_ids, &mode)
}

#[tauri::command]
pub async fn mail_alias_inbox(id: String) -> Result<Vec<LetterView>, String> {
  alias_inbox(&id, 10).await
}

#[tauri::command]
pub async fn mail_hme_import(source_id: String) -> Result<usize, String> {
  hme_import(&source_id).await
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn plus_addresses() {
    assert_eq!(
      plus_address("me@icloud.com", "Shop 1!").unwrap(),
      "me+shop1@icloud.com"
    );
    assert_eq!(
      plus_address("me+old@icloud.com", "x").unwrap(),
      "me+x@icloud.com"
    );
    assert!(plus_address("nope", "x").is_err());
  }

  #[test]
  fn icloud_defaults() {
    let s = normalize_source(MailSource {
      address: "me@icloud.com".into(),
      ..MailSource::default()
    })
    .unwrap();
    assert_eq!(s.kind, "icloud");
    assert_eq!(s.imap_host, "imap.mail.me.com");
    assert_eq!(s.imap_user, "me@icloud.com");
    assert_eq!(s.imap_port, 993);
  }

  #[test]
  fn temp_alias_keeps_the_secrets() {
    let mut mailbox = Mailbox {
      address: "a@b.c".into(),
      ..Mailbox::default()
    };
    mailbox.extra.insert("sid".into(), "s1".into());
    let alias = temp_alias("guerrilla", &mailbox, "shop", &[], 0);
    let back = mailbox_of(&alias, &[]).unwrap();
    assert_eq!(back.kind, "guerrilla");
    assert_eq!(back.extra.get("sid").map(String::as_str), Some("s1"));
  }
}
