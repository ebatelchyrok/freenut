//! A small read-only IMAP client: just enough to read the letters that come
//! to an alias (iCloud "Hide My Email", `name+tag@` aliases, any mailbox).
//!
//! It logs in over TLS (port 993), opens INBOX read-only (`EXAMINE`, so
//! nothing is marked as read) and fetches headers first, bodies only for the
//! letters that match.

use serde_json::{json, Value};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio_native_tls::TlsStream;

const STEP_TIMEOUT: Duration = Duration::from_secs(25);
const MAX_LITERAL: usize = 25 * 1024 * 1024;

#[derive(Clone, Debug, Default)]
pub struct ImapAccount {
  pub host: String,
  pub port: u16,
  pub user: String,
  pub password: String,
}

/// One untagged response: its text (literals cut out) and the literals.
#[derive(Debug, Default)]
struct Untagged {
  text: String,
  literals: Vec<Vec<u8>>,
}

struct Session {
  io: BufReader<TlsStream<TcpStream>>,
  tag: u32,
}

fn quote(value: &str) -> String {
  let mut out = String::with_capacity(value.len() + 2);
  out.push('"');
  for c in value.chars() {
    if c == '"' || c == '\\' {
      out.push('\\');
    }
    out.push(c);
  }
  out.push('"');
  out
}

/// `{123}` at the end of a line: the size of the literal that follows.
fn literal_size(line: &str) -> Option<usize> {
  let line = line.trim_end();
  let inner = line.strip_suffix('}')?;
  let start = inner.rfind('{')?;
  inner[start + 1..].trim_end_matches('+').parse().ok()
}

impl Session {
  async fn connect(account: &ImapAccount) -> Result<Session, String> {
    let host = account.host.trim();
    if host.is_empty() {
      return Err("IMAP server is not set".to_string());
    }
    let port = if account.port == 0 { 993 } else { account.port };
    let tcp = tokio::time::timeout(STEP_TIMEOUT, TcpStream::connect((host, port)))
      .await
      .map_err(|_| "IMAP: connection timed out".to_string())?
      .map_err(|e| format!("IMAP: {e}"))?;
    let connector = native_tls::TlsConnector::new().map_err(|e| format!("IMAP: {e}"))?;
    let connector = tokio_native_tls::TlsConnector::from(connector);
    let tls = tokio::time::timeout(STEP_TIMEOUT, connector.connect(host, tcp))
      .await
      .map_err(|_| "IMAP: TLS handshake timed out".to_string())?
      .map_err(|e| format!("IMAP: {e}"))?;
    let mut session = Session {
      io: BufReader::new(tls),
      tag: 0,
    };
    let greeting = session.read_line().await?;
    if !greeting.starts_with("* OK") && !greeting.starts_with("* PREAUTH") {
      return Err(format!("IMAP: unexpected greeting ({})", greeting.trim()));
    }
    Ok(session)
  }

  async fn read_line(&mut self) -> Result<String, String> {
    let mut buf = Vec::new();
    let read = tokio::time::timeout(STEP_TIMEOUT, self.io.read_until(b'\n', &mut buf))
      .await
      .map_err(|_| "IMAP: the server stopped answering".to_string())?
      .map_err(|e| format!("IMAP: {e}"))?;
    if read == 0 {
      return Err("IMAP: the server closed the connection".to_string());
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
  }

  /// Send a command and collect the answer until its tagged status line.
  async fn command(&mut self, command: &str) -> Result<Vec<Untagged>, String> {
    self.tag += 1;
    let tag = format!("F{}", self.tag);
    let line = format!("{tag} {command}\r\n");
    tokio::time::timeout(STEP_TIMEOUT, self.io.get_mut().write_all(line.as_bytes()))
      .await
      .map_err(|_| "IMAP: the server stopped answering".to_string())?
      .map_err(|e| format!("IMAP: {e}"))?;
    let mut answers = Vec::new();
    loop {
      let mut line = self.read_line().await?;
      if let Some(rest) = line.strip_prefix(&format!("{tag} ")) {
        let rest = rest.trim();
        if rest.to_ascii_uppercase().starts_with("OK") {
          return Ok(answers);
        }
        // Never echo the command: it may hold the password.
        return Err(format!("IMAP: {rest}"));
      }
      let mut entry = Untagged::default();
      loop {
        match literal_size(&line) {
          Some(size) if size <= MAX_LITERAL => {
            let cut = line.trim_end().rfind('{').unwrap_or(line.len());
            entry.text.push_str(&line[..cut]);
            let mut data = vec![0u8; size];
            tokio::time::timeout(STEP_TIMEOUT, self.io.read_exact(&mut data))
              .await
              .map_err(|_| "IMAP: the server stopped answering".to_string())?
              .map_err(|e| format!("IMAP: {e}"))?;
            entry.literals.push(data);
            line = self.read_line().await?;
          }
          Some(_) => return Err("IMAP: a letter is too large".to_string()),
          None => {
            entry.text.push_str(line.trim_end());
            break;
          }
        }
      }
      answers.push(entry);
    }
  }

  async fn login(&mut self, account: &ImapAccount) -> Result<(), String> {
    self
      .command(&format!(
        "LOGIN {} {}",
        quote(account.user.trim()),
        quote(&account.password)
      ))
      .await
      .map(|_| ())
      .map_err(|e| {
        if e.contains("NO") || e.contains("AUTHENTICATIONFAILED") {
          "IMAP: the server refused the login or password (iCloud needs an app-specific password)"
            .to_string()
        } else {
          e
        }
      })
  }
}

async fn open_inbox(account: &ImapAccount) -> Result<Session, String> {
  let mut session = Session::connect(account).await?;
  session.login(account).await?;
  session.command("EXAMINE INBOX").await?;
  Ok(session)
}

/// Log in and open the inbox: the "test connection" button.
pub async fn test(account: &ImapAccount) -> Result<usize, String> {
  let mut session = open_inbox(account).await?;
  let found = session.command("UID SEARCH ALL").await?;
  let count = found
    .iter()
    .filter(|a| a.text.starts_with("* SEARCH"))
    .map(|a| a.text.split_whitespace().skip(2).count())
    .sum();
  let _ = session.command("LOGOUT").await;
  Ok(count)
}

fn uid_of(text: &str) -> Option<u64> {
  let upper = text.to_ascii_uppercase();
  let at = upper.find("UID ")?;
  upper[at + 4..]
    .trim_start()
    .split(|c: char| !c.is_ascii_digit())
    .next()?
    .parse()
    .ok()
}

fn imap_date(days_back: i64) -> String {
  let day = chrono::Utc::now() - chrono::Duration::days(days_back);
  day.format("%-d-%b-%Y").to_string()
}

fn header(parsed: &mailparse::ParsedMail, name: &str) -> String {
  use mailparse::MailHeaderMap;
  parsed.headers.get_all_values(name).join(", ")
}

fn from_json(value: &str) -> Value {
  let value = value.trim();
  let (name, address) = match (value.rfind('<'), value.rfind('>')) {
    (Some(l), Some(r)) if l < r => (
      value[..l].trim().trim_matches('"').to_string(),
      value[l + 1..r].trim().to_string(),
    ),
    _ => (String::new(), value.to_string()),
  };
  json!({ "name": name, "address": address })
}

/// Does one of the recipient headers name `alias`?
fn addressed_to(headers: &[String], alias: &str) -> bool {
  let alias = alias.trim().to_ascii_lowercase();
  alias.is_empty()
    || headers
      .iter()
      .any(|h| h.to_ascii_lowercase().contains(&alias))
}

/// Summaries of the newest letters that came to `alias` (all letters when
/// it is empty). `id` is the IMAP UID.
pub async fn inbox(
  account: &ImapAccount,
  alias: &str,
  days: i64,
  limit: usize,
) -> Result<Vec<Value>, String> {
  let mut session = open_inbox(account).await?;
  let found = session
    .command(&format!("UID SEARCH SINCE {}", imap_date(days.max(1))))
    .await?;
  let mut uids: Vec<u64> = found
    .iter()
    .filter(|a| a.text.starts_with("* SEARCH"))
    .flat_map(|a| {
      a.text
        .split_whitespace()
        .skip(2)
        .filter_map(|n| n.parse().ok())
    })
    .collect();
  uids.sort_unstable();
  let take = limit.clamp(1, 200).max(30);
  let uids: Vec<u64> = uids.into_iter().rev().take(take).collect();
  let mut letters = Vec::new();
  if !uids.is_empty() {
    let set = uids
      .iter()
      .map(u64::to_string)
      .collect::<Vec<_>>()
      .join(",");
    let answers = session
      .command(&format!(
        "UID FETCH {set} (UID BODY.PEEK[HEADER.FIELDS (FROM TO CC DELIVERED-TO X-ORIGINAL-TO ENVELOPE-TO X-FORWARDED-TO SUBJECT DATE)])"
      ))
      .await?;
    for answer in answers {
      let (Some(uid), Some(raw)) = (uid_of(&answer.text), answer.literals.first()) else {
        continue;
      };
      let Ok((headers, _)) = mailparse::parse_headers(raw) else {
        continue;
      };
      use mailparse::MailHeaderMap;
      let get = |name: &str| headers.get_all_values(name);
      let mut recipients = get("To");
      for name in [
        "Cc",
        "Delivered-To",
        "X-Original-To",
        "Envelope-To",
        "X-Forwarded-To",
      ] {
        recipients.extend(get(name));
      }
      if !addressed_to(&recipients, alias) {
        continue;
      }
      letters.push(json!({
        "id": uid.to_string(),
        "from": from_json(&get("From").join(", ")),
        "subject": get("Subject").first().cloned().unwrap_or_default(),
        "createdAt": get("Date").first().cloned().unwrap_or_default(),
        "intro": "",
        "_uid": uid,
      }));
    }
  }
  let _ = session.command("LOGOUT").await;
  letters.sort_by_key(|l| std::cmp::Reverse(l.get("_uid").and_then(Value::as_u64).unwrap_or(0)));
  for l in letters.iter_mut() {
    if let Some(o) = l.as_object_mut() {
      o.remove("_uid");
    }
  }
  letters.truncate(limit.max(1));
  Ok(letters)
}

fn collect_bodies(parsed: &mailparse::ParsedMail, text: &mut String, html: &mut String) {
  if !parsed.subparts.is_empty() {
    for part in &parsed.subparts {
      collect_bodies(part, text, html);
    }
    return;
  }
  let mime = parsed.ctype.mimetype.to_ascii_lowercase();
  let is_attachment =
    parsed.get_content_disposition().disposition == mailparse::DispositionType::Attachment;
  if is_attachment {
    return;
  }
  let Ok(body) = parsed.get_body() else {
    return;
  };
  match mime.as_str() {
    "text/plain" => {
      text.push_str(&body);
      text.push('\n');
    }
    "text/html" => {
      html.push_str(&body);
      html.push('\n');
    }
    _ => {}
  }
}

/// One whole letter as a mail.tm-style JSON (`text`, `html[]`).
pub async fn fetch(account: &ImapAccount, uid: &str) -> Result<Value, String> {
  let uid: u64 = uid
    .trim()
    .parse()
    .map_err(|_| "IMAP: letter id is not valid".to_string())?;
  let mut session = open_inbox(account).await?;
  let answers = session
    .command(&format!("UID FETCH {uid} (UID BODY.PEEK[])"))
    .await?;
  let _ = session.command("LOGOUT").await;
  let raw = answers
    .iter()
    .find_map(|a| a.literals.first())
    .ok_or("IMAP: the letter is gone")?;
  let parsed = mailparse::parse_mail(raw).map_err(|e| format!("IMAP: {e}"))?;
  let (mut text, mut html) = (String::new(), String::new());
  collect_bodies(&parsed, &mut text, &mut html);
  Ok(json!({
    "id": uid.to_string(),
    "from": from_json(&header(&parsed, "From")),
    "subject": header(&parsed, "Subject"),
    "text": text,
    "html": if html.is_empty() { vec![] } else { vec![html] },
  }))
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn literals_and_quotes() {
    assert_eq!(literal_size("* 1 FETCH (BODY[] {42}\r\n"), Some(42));
    assert_eq!(literal_size("* 1 FETCH (UID 4)\r\n"), None);
    assert_eq!(quote(r#"a"b\c"#), r#""a\"b\\c""#);
  }

  #[test]
  fn uid_is_found() {
    assert_eq!(uid_of("* 3 FETCH (UID 345 BODY[HEADER] "), Some(345));
    assert_eq!(uid_of(" UID 9)"), Some(9));
    assert_eq!(uid_of("* 3 FETCH (FLAGS ())"), None);
  }

  #[test]
  fn recipients_and_senders() {
    let headers = vec!["Me <abc.def@icloud.com>".to_string()];
    assert!(addressed_to(&headers, "ABC.def@icloud.com"));
    assert!(!addressed_to(&headers, "other@icloud.com"));
    assert!(addressed_to(&headers, ""));
    let from = from_json("\"Acme\" <hi@acme.com>");
    assert_eq!(from["address"], "hi@acme.com");
    assert_eq!(from["name"], "Acme");
  }

  #[test]
  fn bodies_are_collected() {
    let raw =
      b"From: a@b.c\r\nSubject: Code\r\nContent-Type: text/plain\r\n\r\nYour code is 123456\r\n";
    let parsed = mailparse::parse_mail(raw).unwrap();
    let (mut t, mut h) = (String::new(), String::new());
    collect_bodies(&parsed, &mut t, &mut h);
    assert!(t.contains("123456") && h.is_empty());
  }
}
