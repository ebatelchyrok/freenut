//! Real throwaway mailboxes for sign-up scenarios: `temp_mail` opens one at
//! a free mail.tm-style service (no key, no account), `wait_mail` waits for
//! a letter and takes the confirmation code or link out of it.
//!
//! The requests go through the profile's own proxy when its browser runs,
//! so the mail service sees the same address as the site.

use regex_lite::Regex;
use serde_json::{json, Value};
use std::collections::HashMap;

/// Every service a `temp_mail` step (and the Mail page) can open a mailbox
/// at: (id, name). Besides these, an `https://` mail.tm-compatible API works.
pub const SERVICES: &[(&str, &str)] = &[
  ("mail.tm", "mail.tm"),
  ("mail.gw", "mail.gw"),
  ("guerrilla", "Guerrilla Mail"),
  ("tempmail.lol", "TempMail.lol"),
  ("tempmail.io", "Temp-Mail.io"),
  ("tempmail.plus", "TempMail.plus"),
  ("1secmail", "1secmail"),
];

/// The kinds of mailboxes that are not mail.tm-style.
const OTHER_KINDS: &[&str] = &[
  "guerrilla",
  "tempmail.lol",
  "tempmail.io",
  "tempmail.plus",
  "1secmail",
  "imap",
];

/// Canonical id of a service name typed by a person or a scenario
/// (`None`: mail.tm family, see [`api_base`]).
pub fn other_kind(service: &str) -> Option<&'static str> {
  let key: String = service
    .trim()
    .to_ascii_lowercase()
    .chars()
    .filter(|c| !matches!(c, ' ' | '-' | '_'))
    .collect();
  let kind = match key.as_str() {
    "guerrilla" | "guerrillamail" | "guerrillamail.com" => "guerrilla",
    "tempmail.lol" | "tempmaillol" => "tempmail.lol",
    "tempmail.io" | "tempmailio" | "temp-mail.io" => "tempmail.io",
    "tempmail.plus" | "tempmailplus" => "tempmail.plus",
    "1secmail" | "1secmail.com" => "1secmail",
    _ => return None,
  };
  OTHER_KINDS.iter().find(|k| **k == kind).copied()
}

/// Services that speak the mail.tm API (https://docs.mail.tm).
pub fn api_base(service: &str) -> Result<String, String> {
  let service = service.trim().trim_end_matches('/');
  match service.to_ascii_lowercase().as_str() {
    "" | "mail.tm" | "mailtm" => Ok("https://api.mail.tm".to_string()),
    "mail.gw" | "mailgw" => Ok("https://api.mail.gw".to_string()),
    _ if service.starts_with("https://") => Ok(service.to_string()),
    _ => Err(format!(
      "Unknown mail service \"{service}\": use mail.tm, mail.gw or an https:// address of a mail.tm-compatible API"
    )),
  }
}

#[derive(Clone, Debug, Default)]
pub struct Mailbox {
  /// "" for the mail.tm family, else one of [`OTHER_KINDS`].
  pub kind: String,
  /// Provider-specific data (session id, IMAP login...).
  pub extra: HashMap<String, String>,
  pub api: String,
  pub address: String,
  pub password: String,
  pub token: String,
  /// Letters a `wait_mail` step already used.
  pub seen: Vec<String>,
}

/// One letter, flattened to what the steps need.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Letter {
  pub id: String,
  pub from: String,
  pub subject: String,
  pub text: String,
  pub html: String,
}

/// The members of a collection: a plain array or Hydra's `hydra:member`.
fn members(value: &Value) -> Vec<Value> {
  if let Some(list) = value.as_array() {
    return list.clone();
  }
  value
    .get("hydra:member")
    .and_then(Value::as_array)
    .cloned()
    .unwrap_or_default()
}

/// The first public domain the service hands out mailboxes on.
pub fn pick_domain(domains: &Value) -> Option<String> {
  members(domains)
    .iter()
    .filter(|d| d.get("isActive").and_then(Value::as_bool).unwrap_or(true))
    .filter(|d| !d.get("isPrivate").and_then(Value::as_bool).unwrap_or(false))
    .find_map(|d| d.get("domain").and_then(Value::as_str).map(str::to_string))
}

/// A mailbox name from the run's made-up username (letters and digits
/// only: mail.tm creates dotted names but then refuses to sign in to them);
/// later attempts add digits in case the name is taken.
pub fn local_part(hint: &str, attempt: u32, digits: u32) -> String {
  let mut local: String = hint
    .to_ascii_lowercase()
    .chars()
    .filter(|c| c.is_ascii_alphanumeric())
    .collect();
  local.truncate(28);
  if local.len() < 3 {
    local = format!("user{local}");
  }
  if attempt > 0 {
    local.push_str(&digits.to_string());
  }
  local
}

pub fn letter_from(summary: &Value, full: Option<&Value>) -> Letter {
  let source = full.unwrap_or(summary);
  let text = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).unwrap_or("").to_string();
  let html = match source.get("html") {
    Some(Value::Array(parts)) => parts
      .iter()
      .filter_map(Value::as_str)
      .collect::<Vec<_>>()
      .join("\n"),
    Some(Value::String(s)) => s.clone(),
    _ => String::new(),
  };
  let mut body = text(source, "text");
  if body.trim().is_empty() {
    body = if html.is_empty() {
      text(source, "intro")
    } else {
      html_to_text(&html)
    };
  }
  Letter {
    id: text(summary, "id"),
    from: source
      .get("from")
      .map(|f| {
        format!(
          "{} {}",
          f.get("name").and_then(Value::as_str).unwrap_or(""),
          f.get("address").and_then(Value::as_str).unwrap_or("")
        )
        .trim()
        .to_string()
      })
      .unwrap_or_default(),
    subject: text(source, "subject"),
    text: body,
    html,
  }
}

fn decode_entities(text: &str) -> String {
  text
    .replace("&nbsp;", " ")
    .replace("&lt;", "<")
    .replace("&gt;", ">")
    .replace("&quot;", "\"")
    .replace("&#39;", "'")
    .replace("&#x27;", "'")
    .replace("&amp;", "&")
}

pub fn html_to_text(html: &str) -> String {
  let no_blocks = Regex::new(r"(?is)<(script|style)[^>]*>.*?</(script|style)>")
    .map(|re| re.replace_all(html, " ").into_owned())
    .unwrap_or_else(|_| html.to_string());
  let no_tags = Regex::new(r"(?s)<[^>]*>")
    .map(|re| re.replace_all(&no_blocks, " ").into_owned())
    .unwrap_or(no_blocks);
  let text = decode_entities(&no_tags);
  text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Does the letter pass the step's filters (case-insensitive "contains")?
pub fn matches(letter: &Letter, from_contains: &str, subject_contains: &str) -> bool {
  let has = |hay: &str, needle: &str| {
    needle.trim().is_empty() || hay.to_lowercase().contains(&needle.trim().to_lowercase())
  };
  has(&letter.from, from_contains) && has(&letter.subject, subject_contains)
}

fn is_year(code: &str) -> bool {
  code.len() == 4 && (code.starts_with("19") || code.starts_with("20"))
}

/// The confirmation code: the step's own pattern (its first group, if it
/// has one), else a 6-digit number, "123-456", or 4–8 digits that aren't a
/// year — in the subject first, then in the text.
pub fn extract_code(letter: &Letter, pattern: &str) -> Result<Option<String>, String> {
  let places = [letter.subject.as_str(), letter.text.as_str()];
  if !pattern.trim().is_empty() {
    let re =
      Regex::new(pattern.trim()).map_err(|e| format!("The code pattern is not valid: {e}"))?;
    for place in places {
      if let Some(caps) = re.captures(place) {
        let found = caps
          .get(1)
          .or_else(|| caps.get(0))
          .map(|m| m.as_str().trim().to_string());
        if let Some(found) = found.filter(|f| !f.is_empty()) {
          return Ok(Some(found));
        }
      }
    }
    return Ok(None);
  }
  let six = Regex::new(r"\b(\d{6})\b").expect("valid");
  let split = Regex::new(r"\b(\d{3})[- ](\d{3})\b").expect("valid");
  let any = Regex::new(r"\b(\d{4,8})\b").expect("valid");
  for place in places {
    if let Some(c) = six.captures(place) {
      return Ok(Some(c[1].to_string()));
    }
  }
  for place in places {
    if let Some(c) = split.captures(place) {
      return Ok(Some(format!("{}{}", &c[1], &c[2])));
    }
  }
  for place in places {
    if let Some(m) = any
      .captures_iter(place)
      .map(|c| c[1].to_string())
      .find(|c| !is_year(c))
    {
      return Ok(Some(m));
    }
  }
  Ok(None)
}

/// Every link of the letter, in order, without duplicates.
pub fn links(letter: &Letter) -> Vec<String> {
  let mut out: Vec<String> = Vec::new();
  let mut push = |url: String| {
    let url = url
      .trim()
      .trim_end_matches(['.', ',', ')', ']', '>'])
      .to_string();
    if url.starts_with("http") && !out.contains(&url) {
      out.push(url);
    }
  };
  let href = Regex::new(r#"(?i)href\s*=\s*["']([^"']+)["']"#).expect("valid");
  for c in href.captures_iter(&letter.html) {
    push(decode_entities(&c[1]));
  }
  let bare = Regex::new(r#"https?://[^\s<>"']+"#).expect("valid");
  for m in bare.find_iter(&letter.text) {
    push(decode_entities(m.as_str()));
  }
  out
}

const CONFIRM_WORDS: &[&str] = &[
  "verify", "verif", "confirm", "activat", "validat", "token", "signup", "sign-up", "register",
  "magic", "auth", "login", "welcome", "email",
];
const NOISE_WORDS: &[&str] = &[
  "unsubscribe",
  "privacy",
  "terms",
  "support",
  "help",
  "preferences",
  ".png",
  ".jpg",
  ".gif",
  "facebook.com/",
  "twitter.com/",
  "instagram.com/",
  "linkedin.com/",
  "youtube.com/",
];

/// The confirmation link: the first one containing `contains`, else the
/// first that reads like a confirmation, else the first that isn't footer
/// noise.
pub fn extract_link(letter: &Letter, contains: &str) -> Option<String> {
  let all = links(letter);
  let lower = |s: &String| s.to_lowercase();
  if !contains.trim().is_empty() {
    let needle = contains.trim().to_lowercase();
    return all.into_iter().find(|l| lower(l).contains(&needle));
  }
  let clean: Vec<&String> = all
    .iter()
    .filter(|l| !NOISE_WORDS.iter().any(|w| lower(l).contains(w)))
    .collect();
  clean
    .iter()
    .find(|l| CONFIRM_WORDS.iter().any(|w| lower(l).contains(w)))
    .or_else(|| clean.first())
    .map(|l| (*l).clone())
}

async fn send_json(request: reqwest::RequestBuilder) -> Result<(u16, Value), String> {
  let response = request
    .header("Accept", "application/json")
    .send()
    .await
    .map_err(|e| format!("Mail service: {e}"))?;
  let status = response.status().as_u16();
  let text = response.text().await.unwrap_or_default();
  Ok((status, serde_json::from_str(&text).unwrap_or(Value::Null)))
}

/// Open a fresh mailbox named after `hint`.
pub async fn create(client: &reqwest::Client, api: &str, hint: &str) -> Result<Mailbox, String> {
  let (status, domains) = send_json(client.get(format!("{api}/domains"))).await?;
  if status >= 400 {
    return Err(format!("Mail service answered {status} for its domains"));
  }
  let domain = pick_domain(&domains).ok_or("The mail service has no free domain right now")?;
  for attempt in 0..4u32 {
    let digits = {
      use rand::RngExt;
      rand::rng().random_range(10..1000u32)
    };
    let address = format!("{}@{domain}", local_part(hint, attempt, digits));
    let password = super::identity::strong_password();
    let (status, _) = send_json(
      client
        .post(format!("{api}/accounts"))
        .json(&json!({ "address": address, "password": password })),
    )
    .await?;
    match status {
      200 | 201 => {}
      // Taken (or refused): try another name.
      400 | 409 | 422 => continue,
      429 => {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        continue;
      }
      other => {
        return Err(format!(
          "Mail service answered {other} when opening a mailbox"
        ))
      }
    }
    // A brand-new mailbox may take a moment before it accepts sign-ins.
    let mut token = None;
    let mut last_status = 0;
    for wait in [700u64, 1_500, 3_000, 5_000] {
      tokio::time::sleep(std::time::Duration::from_millis(wait)).await;
      let (status, answer) = send_json(
        client
          .post(format!("{api}/token"))
          .json(&json!({ "address": address, "password": password })),
      )
      .await?;
      last_status = status;
      token = answer
        .get("token")
        .and_then(Value::as_str)
        .filter(|_| status < 400)
        .map(str::to_string);
      if token.is_some() || !(status == 401 || status == 429 || status >= 500) {
        break;
      }
    }
    let token = token.ok_or(format!(
      "Mail service answered {last_status} when signing in to the mailbox"
    ))?;
    return Ok(Mailbox {
      kind: String::new(),
      extra: HashMap::new(),
      api: api.to_string(),
      address,
      password,
      token,
      seen: Vec::new(),
    });
  }
  Err("Could not open a mailbox (every name tried was taken)".to_string())
}

/// The newest letters of the mailbox (summaries).
pub async fn inbox(client: &reqwest::Client, mailbox: &Mailbox) -> Result<Vec<Value>, String> {
  if !mailbox.kind.is_empty() {
    return other::inbox(client, mailbox).await;
  }
  let (status, list) = send_json(
    client
      .get(format!("{}/messages?page=1", mailbox.api))
      .bearer_auth(&mailbox.token),
  )
  .await?;
  if status >= 400 {
    return Err(format!("Mail service answered {status} for the inbox"));
  }
  Ok(members(&list))
}

pub async fn open(client: &reqwest::Client, mailbox: &Mailbox, id: &str) -> Result<Value, String> {
  if !mailbox.kind.is_empty() {
    return other::open(client, mailbox, id).await;
  }
  let (status, letter) = send_json(
    client
      .get(format!("{}/messages/{id}", mailbox.api))
      .bearer_auth(&mailbox.token),
  )
  .await?;
  if status >= 400 {
    return Err(format!("Mail service answered {status} for a letter"));
  }
  Ok(letter)
}

/// Open a fresh mailbox at any supported service.
pub async fn create_at(
  client: &reqwest::Client,
  service: &str,
  hint: &str,
) -> Result<Mailbox, String> {
  match other_kind(service) {
    Some(kind) => other::create(client, kind, hint).await,
    None => create(client, &api_base(service)?, hint).await,
  }
}

mod other {
  //! The services that don't speak the mail.tm API. Each letter is turned
  //! into the mail.tm shape (`from{name,address}`, `subject`, `text`,
  //! `html[]`) so the steps read them all alike.

  use super::*;

  async fn get_json(
    client: &reqwest::Client,
    url: &str,
    query: &[(&str, &str)],
  ) -> Result<Value, String> {
    let url = match url::Url::parse_with_params(url, query.iter().copied()) {
      Ok(parsed) => parsed.to_string(),
      Err(_) => url.to_string(),
    };
    let (status, value) = send_json(client.get(url)).await?;
    if status >= 400 {
      return Err(format!("Mail service answered {status}"));
    }
    Ok(value)
  }

  fn text_of(v: &Value, keys: &[&str]) -> String {
    keys
      .iter()
      .find_map(|k| v.get(*k).and_then(Value::as_str))
      .unwrap_or("")
      .to_string()
  }

  /// "Name <a@b.c>" or "a@b.c" into `{name, address}`.
  fn sender(raw: &str) -> Value {
    let raw = raw.trim();
    match (raw.rfind('<'), raw.rfind('>')) {
      (Some(l), Some(r)) if l < r => json!({
        "name": raw[..l].trim().trim_matches('"'),
        "address": raw[l + 1..r].trim(),
      }),
      _ => json!({ "name": "", "address": raw }),
    }
  }

  fn letter(id: &str, from: &str, subject: &str, text: &str, html: &str) -> Value {
    json!({
      "id": id,
      "from": sender(from),
      "subject": subject,
      "intro": text.chars().take(160).collect::<String>(),
      "text": text,
      "html": if html.trim().is_empty() { Vec::<String>::new() } else { vec![html.to_string()] },
    })
  }

  fn split(address: &str) -> (&str, &str) {
    address.split_once('@').unwrap_or((address, ""))
  }

  pub async fn create(
    client: &reqwest::Client,
    kind: &'static str,
    hint: &str,
  ) -> Result<Mailbox, String> {
    let mut extra = HashMap::new();
    let address = match kind {
      "guerrilla" => {
        let v = get_json(
          client,
          "https://api.guerrillamail.com/ajax.php",
          &[("f", "get_email_address"), ("lang", "en")],
        )
        .await?;
        extra.insert("sid".to_string(), text_of(&v, &["sid_token"]));
        text_of(&v, &["email_addr"])
      }
      "tempmail.lol" => {
        let (status, v) = send_json(
          client
            .post("https://api.tempmail.lol/v2/inbox/create")
            .json(&json!({})),
        )
        .await?;
        if status >= 400 {
          return Err(format!("Mail service answered {status}"));
        }
        extra.insert("token".to_string(), text_of(&v, &["token"]));
        text_of(&v, &["address"])
      }
      "tempmail.io" => {
        let (status, v) = send_json(
          client
            .post("https://api.internal.temp-mail.io/api/v3/email/new")
            .json(&json!({ "min_name_length": 10, "max_name_length": 10 })),
        )
        .await?;
        if status >= 400 {
          return Err(format!("Mail service answered {status}"));
        }
        text_of(&v, &["email"])
      }
      "tempmail.plus" => {
        // No sign-up: any name at one of its domains is a mailbox.
        const DOMAINS: &[&str] = &[
          "mailto.plus",
          "fexpost.com",
          "fexbox.org",
          "rover.info",
          "any.pink",
        ];
        let n = {
          use rand::RngExt;
          rand::rng().random_range(0..DOMAINS.len())
        };
        let digits = {
          use rand::RngExt;
          rand::rng().random_range(100..10_000u32)
        };
        format!("{}@{}", local_part(hint, 1, digits), DOMAINS[n])
      }
      "1secmail" => {
        let v = get_json(
          client,
          "https://www.1secmail.com/api/v1/",
          &[("action", "genRandomMailbox"), ("count", "1")],
        )
        .await?;
        v.get(0).and_then(Value::as_str).unwrap_or("").to_string()
      }
      _ => return Err(format!("Unknown mail service \"{kind}\"")),
    };
    if !address.contains('@') {
      return Err("The mail service did not give a mailbox".to_string());
    }
    Ok(Mailbox {
      kind: kind.to_string(),
      extra,
      address,
      ..Mailbox::default()
    })
  }

  pub async fn inbox(client: &reqwest::Client, mailbox: &Mailbox) -> Result<Vec<Value>, String> {
    let address = mailbox.address.as_str();
    match mailbox.kind.as_str() {
      "guerrilla" => {
        let sid = mailbox.extra.get("sid").map(String::as_str).unwrap_or("");
        let v = get_json(
          client,
          "https://api.guerrillamail.com/ajax.php",
          &[("f", "check_email"), ("seq", "0"), ("sid_token", sid)],
        )
        .await?;
        Ok(
          v.get("list")
            .and_then(Value::as_array)
            .map(|list| {
              list
                .iter()
                .map(|m| {
                  let id = match m.get("mail_id") {
                    Some(Value::String(s)) => s.clone(),
                    Some(other) => other.to_string(),
                    None => String::new(),
                  };
                  letter(
                    &id,
                    &text_of(m, &["mail_from"]),
                    &text_of(m, &["mail_subject"]),
                    &text_of(m, &["mail_excerpt"]),
                    "",
                  )
                })
                .collect()
            })
            .unwrap_or_default(),
        )
      }
      "tempmail.lol" => {
        let token = mailbox.extra.get("token").map(String::as_str).unwrap_or("");
        let v = get_json(
          client,
          "https://api.tempmail.lol/v2/inbox",
          &[("token", token)],
        )
        .await?;
        Ok(
          v.get("emails")
            .and_then(Value::as_array)
            .map(|list| {
              list
                .iter()
                .map(|m| {
                  let date = m.get("date").map(|d| d.to_string()).unwrap_or_default();
                  let id = text_of(m, &["id", "_id"]);
                  let id = if id.is_empty() { date } else { id };
                  letter(
                    &format!("{id}:{}", text_of(m, &["subject"])),
                    &text_of(m, &["from"]),
                    &text_of(m, &["subject"]),
                    &text_of(m, &["body"]),
                    &text_of(m, &["html"]),
                  )
                })
                .collect()
            })
            .unwrap_or_default(),
        )
      }
      "tempmail.io" => {
        let url = format!("https://api.internal.temp-mail.io/api/v3/email/{address}/messages");
        let v = get_json(client, &url, &[]).await?;
        Ok(
          v.as_array()
            .map(|list| {
              list
                .iter()
                .map(|m| {
                  letter(
                    &text_of(m, &["id"]),
                    &text_of(m, &["from"]),
                    &text_of(m, &["subject"]),
                    &text_of(m, &["body_text"]),
                    &text_of(m, &["body_html"]),
                  )
                })
                .collect()
            })
            .unwrap_or_default(),
        )
      }
      "tempmail.plus" => {
        let v = get_json(
          client,
          "https://tempmail.plus/api/mails",
          &[("email", address), ("limit", "20"), ("epin", "")],
        )
        .await?;
        Ok(
          v.get("mail_list")
            .and_then(Value::as_array)
            .map(|list| {
              list
                .iter()
                .map(|m| {
                  let id = match m.get("mail_id") {
                    Some(Value::String(s)) => s.clone(),
                    Some(other) => other.to_string(),
                    None => String::new(),
                  };
                  letter(
                    &id,
                    &format!(
                      "{} <{}>",
                      text_of(m, &["from_name"]),
                      text_of(m, &["from_mail"])
                    ),
                    &text_of(m, &["subject"]),
                    "",
                    "",
                  )
                })
                .collect()
            })
            .unwrap_or_default(),
        )
      }
      "1secmail" => {
        let (login, domain) = split(address);
        let v = get_json(
          client,
          "https://www.1secmail.com/api/v1/",
          &[
            ("action", "getMessages"),
            ("login", login),
            ("domain", domain),
          ],
        )
        .await?;
        Ok(
          v.as_array()
            .map(|list| {
              list
                .iter()
                .map(|m| {
                  let id = m.get("id").map(|i| i.to_string()).unwrap_or_default();
                  letter(
                    id.trim_matches('"'),
                    &text_of(m, &["from"]),
                    &text_of(m, &["subject"]),
                    "",
                    "",
                  )
                })
                .collect()
            })
            .unwrap_or_default(),
        )
      }
      "imap" => {
        let account = imap_account(mailbox);
        let alias = mailbox
          .extra
          .get("alias")
          .map(String::as_str)
          .unwrap_or(&mailbox.address);
        crate::mail_imap::inbox(&account, alias, 3, 30).await
      }
      other => Err(format!("Unknown mail service \"{other}\"")),
    }
  }

  pub fn imap_account(mailbox: &Mailbox) -> crate::mail_imap::ImapAccount {
    let get = |k: &str| mailbox.extra.get(k).cloned().unwrap_or_default();
    crate::mail_imap::ImapAccount {
      host: get("host"),
      port: get("port").parse().unwrap_or(993),
      user: get("user"),
      password: get("password"),
    }
  }

  pub async fn open(
    client: &reqwest::Client,
    mailbox: &Mailbox,
    id: &str,
  ) -> Result<Value, String> {
    let address = mailbox.address.as_str();
    match mailbox.kind.as_str() {
      "guerrilla" => {
        let sid = mailbox.extra.get("sid").map(String::as_str).unwrap_or("");
        let v = get_json(
          client,
          "https://api.guerrillamail.com/ajax.php",
          &[("f", "fetch_email"), ("email_id", id), ("sid_token", sid)],
        )
        .await?;
        let body = text_of(&v, &["mail_body"]);
        Ok(letter(
          id,
          &text_of(&v, &["mail_from"]),
          &text_of(&v, &["mail_subject"]),
          &html_to_text(&body),
          &body,
        ))
      }
      "tempmail.plus" => {
        let v = get_json(
          client,
          &format!("https://tempmail.plus/api/mails/{id}"),
          &[("email", address), ("epin", "")],
        )
        .await?;
        Ok(letter(
          id,
          &format!(
            "{} <{}>",
            text_of(&v, &["from_name"]),
            text_of(&v, &["from_mail"])
          ),
          &text_of(&v, &["subject"]),
          &text_of(&v, &["text"]),
          &text_of(&v, &["html"]),
        ))
      }
      "1secmail" => {
        let (login, domain) = split(address);
        let v = get_json(
          client,
          "https://www.1secmail.com/api/v1/",
          &[
            ("action", "readMessage"),
            ("login", login),
            ("domain", domain),
            ("id", id),
          ],
        )
        .await?;
        Ok(letter(
          id,
          &text_of(&v, &["from"]),
          &text_of(&v, &["subject"]),
          &text_of(&v, &["textBody"]),
          &text_of(&v, &["htmlBody", "body"]),
        ))
      }
      "imap" => crate::mail_imap::fetch(&imap_account(mailbox), id).await,
      // These answer with whole letters already.
      _ => inbox(client, mailbox)
        .await?
        .into_iter()
        .find(|l| l.get("id").and_then(Value::as_str) == Some(id))
        .ok_or_else(|| "The letter is gone".to_string()),
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn other_services_are_named() {
    assert_eq!(other_kind("Guerrilla Mail"), Some("guerrilla"));
    assert_eq!(other_kind("temp-mail.io"), Some("tempmail.io"));
    assert_eq!(other_kind("1secmail"), Some("1secmail"));
    assert_eq!(other_kind("mail.tm"), None);
  }

  fn letter(subject: &str, text: &str, html: &str) -> Letter {
    Letter {
      id: "1".into(),
      from: "Acme noreply@acme.com".into(),
      subject: subject.into(),
      text: text.into(),
      html: html.into(),
    }
  }

  #[test]
  fn services_and_domains() {
    assert_eq!(api_base("").unwrap(), "https://api.mail.tm");
    assert_eq!(api_base("mail.gw").unwrap(), "https://api.mail.gw");
    assert_eq!(
      api_base("https://mail.example/api/").unwrap(),
      "https://mail.example/api"
    );
    assert!(api_base("http://plain.example").is_err());
    let hydra = json!({ "hydra:member": [
      { "domain": "private.tm", "isActive": true, "isPrivate": true },
      { "domain": "off.tm", "isActive": false, "isPrivate": false },
      { "domain": "good.tm", "isActive": true, "isPrivate": false }
    ]});
    assert_eq!(pick_domain(&hydra).as_deref(), Some("good.tm"));
    assert_eq!(
      pick_domain(&json!([{ "domain": "a.tm" }])).as_deref(),
      Some("a.tm")
    );
    assert_eq!(pick_domain(&json!({})), None);
  }

  #[test]
  fn mailbox_names() {
    assert_eq!(local_part("Anna.Smith93", 0, 7), "annasmith93");
    assert_eq!(local_part("Anna_Smith93", 1, 7), "annasmith937");
    assert_eq!(local_part("..ж", 0, 1), "user");
    assert_eq!(
      local_part("averylongusernamethatgoesonandon", 0, 1).len(),
      28
    );
  }

  #[test]
  fn codes() {
    let l = letter("Your code", "Use 482913 to verify. © 2025 Acme", "");
    assert_eq!(extract_code(&l, "").unwrap().as_deref(), Some("482913"));
    let l = letter("123-456 is your Acme code", "", "");
    assert_eq!(extract_code(&l, "").unwrap().as_deref(), Some("123456"));
    let l = letter("Welcome", "© 2025 Acme. Code: 7341", "");
    assert_eq!(extract_code(&l, "").unwrap().as_deref(), Some("7341"));
    let l = letter("Welcome", "© 2025 Acme", "");
    assert_eq!(extract_code(&l, "").unwrap(), None);
    let l = letter("Hi", "token: AB-77X9", "");
    assert_eq!(
      extract_code(&l, r"token: ([A-Z0-9-]+)").unwrap().as_deref(),
      Some("AB-77X9")
    );
    assert!(extract_code(&l, "(").is_err());
  }

  #[test]
  fn confirmation_links() {
    let html = r#"<a href="https://acme.com/logo.png">x</a>
      <a href="https://acme.com/verify?t=1&amp;u=2">Confirm</a>
      <a href="https://acme.com/unsubscribe">stop</a>"#;
    let l = letter("Confirm", "", html);
    assert_eq!(
      extract_link(&l, "").as_deref(),
      Some("https://acme.com/verify?t=1&u=2")
    );
    assert_eq!(
      extract_link(&l, "unsubscribe").as_deref(),
      Some("https://acme.com/unsubscribe")
    );
    let l = letter("Hi", "Open https://acme.com/start. Thanks", "");
    assert_eq!(
      extract_link(&l, "").as_deref(),
      Some("https://acme.com/start")
    );
  }

  #[test]
  fn letters_and_filters() {
    let summary = json!({ "id": "m1", "from": { "name": "Acme", "address": "noreply@acme.com" }, "subject": "Code", "intro": "Your code is 1234" });
    let full = json!({ "id": "m1", "from": { "name": "Acme", "address": "noreply@acme.com" }, "subject": "Code", "text": "", "html": ["<p>Your code is <b>551177</b></p><style>p{}</style>"] });
    let l = letter_from(&summary, Some(&full));
    assert_eq!(l.id, "m1");
    assert_eq!(l.from, "Acme noreply@acme.com");
    assert_eq!(l.text, "Your code is 551177");
    assert!(matches(&l, "ACME", ""));
    assert!(matches(&l, "", "code"));
    assert!(!matches(&l, "google", ""));
    assert_eq!(letter_from(&summary, None).text, "Your code is 1234");
  }
}
