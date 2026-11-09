//! Scenario model and storage.
//!
//! A scenario is an ordered list of steps (blocks) - the same idea as the
//! "Automation"/"Scenarios" builder of Dolphin{anty}: open a page, click,
//! type, wait, scroll, loop, branch, extract data, take screenshots... It is
//! stored as plain JSON in `<data dir>/automation/scenarios/<id>.json`, so
//! scenarios can be versioned, shared and edited by hand.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;

fn default_true() -> bool {
  true
}

fn default_selector_type() -> SelectorType {
  SelectorType::Css
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum SelectorType {
  #[default]
  Css,
  Xpath,
  /// Visible text of the element (case-insensitive, partial match).
  Text,
}

impl SelectorType {
  pub fn as_str(&self) -> &'static str {
    match self {
      SelectorType::Css => "css",
      SelectorType::Xpath => "xpath",
      SelectorType::Text => "text",
    }
  }
}

/// A condition used by `if` and `while` loops.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Condition {
  ElementExists {
    selector: String,
    #[serde(default = "default_selector_type")]
    selector_type: SelectorType,
  },
  ElementVisible {
    selector: String,
    #[serde(default = "default_selector_type")]
    selector_type: SelectorType,
  },
  TextOnPage {
    text: String,
  },
  UrlContains {
    value: String,
  },
  VariableEquals {
    variable: String,
    value: String,
  },
  VariableContains {
    variable: String,
    value: String,
  },
  VariableNotEmpty {
    variable: String,
  },
  /// The variable matches a regular expression.
  VariableMatches {
    variable: String,
    pattern: String,
  },
  /// A JavaScript expression evaluated in the page; truthy = true.
  Script {
    script: String,
  },
}

/// One block of a scenario.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Action {
  /// Run the first `case` child whose value matches (`a|b` = any of them;
  /// an empty case or `*` is the default).
  Switch {
    #[serde(default)]
    value: String,
    #[serde(default)]
    steps: Vec<Step>,
  },
  /// One branch of a `switch`.
  Case {
    #[serde(default)]
    equals: Option<String>,
    #[serde(default)]
    steps: Vec<Step>,
  },
  /// Open a URL in the current tab.
  Navigate {
    url: String,
    /// "complete" (default), "interactive" or "none".
    #[serde(default)]
    wait_until: Option<String>,
  },
  Click {
    selector: String,
    #[serde(default = "default_selector_type")]
    selector_type: SelectorType,
    /// Which match to use when several elements match (0 = first).
    #[serde(default)]
    index: Option<u32>,
    /// "left" (default), "right" or "middle".
    #[serde(default)]
    button: Option<String>,
    #[serde(default)]
    double: bool,
    /// Wait for the element up to this long (default 15 s).
    #[serde(default)]
    timeout_ms: Option<u64>,
  },
  Hover {
    selector: String,
    #[serde(default = "default_selector_type")]
    selector_type: SelectorType,
    #[serde(default)]
    index: Option<u32>,
    #[serde(default)]
    timeout_ms: Option<u64>,
  },
  /// Type text into an element (clicked first) or into the focused element
  /// when `selector` is empty.
  Type {
    #[serde(default)]
    selector: String,
    #[serde(default = "default_selector_type")]
    selector_type: SelectorType,
    #[serde(default)]
    index: Option<u32>,
    text: String,
    /// Clear the field first.
    #[serde(default)]
    clear: bool,
    /// Human-like typing with natural rhythm and occasional corrected typos.
    #[serde(default = "default_true")]
    human: bool,
    /// Typing speed in words per minute for human typing (default 70).
    #[serde(default)]
    wpm: Option<f64>,
    /// Fixed delay range between keys when `human` is off.
    #[serde(default)]
    delay_min_ms: Option<u64>,
    #[serde(default)]
    delay_max_ms: Option<u64>,
    /// Press Enter afterwards.
    #[serde(default)]
    press_enter: bool,
    #[serde(default)]
    timeout_ms: Option<u64>,
  },
  /// Press a key or combination, e.g. "Enter", "Tab", "Escape",
  /// "ArrowDown", "Control+A", "Shift+Tab".
  PressKey {
    key: String,
    #[serde(default)]
    times: Option<u32>,
  },
  SelectOption {
    selector: String,
    #[serde(default = "default_selector_type")]
    selector_type: SelectorType,
    /// Option value or visible text.
    value: String,
    #[serde(default)]
    timeout_ms: Option<u64>,
  },
  UploadFile {
    selector: String,
    #[serde(default = "default_selector_type")]
    selector_type: SelectorType,
    /// Absolute paths, one per line.
    files: String,
    #[serde(default)]
    timeout_ms: Option<u64>,
  },
  /// Pause. With `max_ms` the pause is random between `ms` and `max_ms`.
  Wait {
    ms: u64,
    #[serde(default)]
    max_ms: Option<u64>,
  },
  WaitForElement {
    selector: String,
    #[serde(default = "default_selector_type")]
    selector_type: SelectorType,
    /// "visible" (default), "attached" or "hidden".
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    timeout_ms: Option<u64>,
  },
  WaitForUrl {
    /// Substring the URL must contain.
    contains: String,
    #[serde(default)]
    timeout_ms: Option<u64>,
  },
  /// Scroll by `pixels` (negative = up), to "top"/"bottom", or to an
  /// element, with smooth human-like wheel steps.
  Scroll {
    #[serde(default)]
    selector: Option<String>,
    #[serde(default = "default_selector_type")]
    selector_type: SelectorType,
    #[serde(default)]
    pixels: Option<i64>,
    #[serde(default)]
    to: Option<String>,
  },
  Screenshot {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    full_page: bool,
    /// Screenshot of one element instead of the page.
    #[serde(default)]
    selector: Option<String>,
    #[serde(default = "default_selector_type")]
    selector_type: SelectorType,
  },
  /// Run JavaScript. The value of the last expression (awaited if it's a
  /// promise) can be saved to a variable.
  Evaluate {
    script: String,
    #[serde(default)]
    save_as: Option<String>,
    /// Run in the page's own JS world (sees page variables) instead of an
    /// isolated sandbox invisible to the page.
    #[serde(default)]
    page_world: bool,
  },
  /// Read text / an attribute from element(s) into a variable.
  Extract {
    selector: String,
    #[serde(default = "default_selector_type")]
    selector_type: SelectorType,
    /// "text" (default), "html", "value" or any attribute name ("href").
    #[serde(default)]
    attribute: Option<String>,
    save_as: String,
    /// All matches, one per line.
    #[serde(default)]
    all: bool,
    #[serde(default)]
    timeout_ms: Option<u64>,
  },
  SetVariable {
    name: String,
    value: String,
  },
  If {
    condition: Condition,
    #[serde(default)]
    negate: bool,
    #[serde(default)]
    then: Vec<Step>,
    #[serde(default, rename = "else")]
    otherwise: Vec<Step>,
  },
  /// Repeat `steps` `times` times, or once per line of variable `over`, or
  /// while `condition` holds (at most `max_iterations`).
  Loop {
    #[serde(default)]
    times: Option<u32>,
    #[serde(default)]
    over: Option<String>,
    #[serde(default)]
    item_variable: Option<String>,
    #[serde(default)]
    condition: Option<Condition>,
    #[serde(default)]
    max_iterations: Option<u32>,
    #[serde(default)]
    steps: Vec<Step>,
  },
  /// Leave the innermost loop.
  Break,
  /// Skip to the next round of the innermost loop.
  Continue,
  /// Run `steps`; when one fails run `catch` (the message is in
  /// `error_variable`, default `error`); `finally` always runs.
  Try {
    #[serde(default)]
    steps: Vec<Step>,
    #[serde(default)]
    catch: Vec<Step>,
    #[serde(default)]
    finally: Vec<Step>,
    #[serde(default)]
    error_variable: Option<String>,
  },
  /// Fail the step unless the condition holds.
  Assert {
    condition: Condition,
    #[serde(default)]
    negate: bool,
    #[serde(default)]
    message: Option<String>,
  },
  /// Reshape text: regex extract/replace, JSON path, case, encoding …
  Transform {
    op: String,
    input: String,
    #[serde(default)]
    pattern: Option<String>,
    #[serde(default)]
    replacement: Option<String>,
    save_as: String,
  },
  /// The current 2FA code of the profile's account (or the key labelled
  /// `label`); waits for a fresh window when fewer than `min_seconds`
  /// remain so the code survives the typing.
  TotpCode {
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    min_seconds: Option<u64>,
    save_as: String,
  },
  /// Run another saved scenario in this browser. Its default variables
  /// fill gaps; `set` holds `name=value` lines applied first.
  RunScenario {
    scenario_id: String,
    #[serde(default)]
    set: Option<String>,
  },
  /// Run JavaScript with the scenario variables available as `vars`
  /// (secrets are left out). A returned object becomes variables, one per
  /// key (after `prefix`). If `save_as` is set, it also receives the entire
  /// returned value as JSON (or text for a string).
  Script {
    script: String,
    #[serde(default)]
    save_as: Option<String>,
    #[serde(default)]
    prefix: Option<String>,
    #[serde(default)]
    page_world: bool,
  },
  /// Read a text file from the automation folder into a variable.
  FileRead {
    path: String,
    save_as: String,
  },
  /// Write (or append to) a text file in the automation folder.
  FileWrite {
    path: String,
    content: String,
    #[serde(default)]
    append: bool,
  },
  /// Take the first non-empty line of a file in the automation folder and
  /// remove it, so profiles running side by side never get the same
  /// account, proxy or phone number.
  FilePopLine {
    path: String,
    save_as: String,
  },
  /// Stop the scenario for this profile.
  Stop {
    #[serde(default)]
    message: Option<String>,
    /// Mark the profile run as failed instead of successful.
    #[serde(default)]
    fail: bool,
  },
  NewTab {
    #[serde(default)]
    url: Option<String>,
  },
  /// Switch to tab `index` (0 = first, -1 = last).
  SwitchTab {
    index: i32,
  },
  CloseTab,
  GoBack,
  GoForward,
  Reload,
  /// HTTP request from the app (webhooks, APIs, SMS services...).
  HttpRequest {
    url: String,
    #[serde(default)]
    method: Option<String>,
    #[serde(default)]
    headers: Option<HashMap<String, String>>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    save_as: Option<String>,
  },
  ClearCookies,
  Log {
    message: String,
  },
  /// Click "Accept" on a cookie / consent banner if one shows up (OneTrust,
  /// Cookiebot, Didomi, Quantcast, Usercentrics, Google, Yandex... and
  /// "Accept all" buttons in many languages, also inside frames). Finding no
  /// banner is not an error.
  AcceptCookies {
    /// How long to wait for a banner to appear (default 4 s).
    #[serde(default)]
    timeout_ms: Option<u64>,
  },
  /// Spend time on a site like a reader: scroll, pause, move the mouse and
  /// follow a few internal links.
  BrowseSite {
    /// Open this address first; empty = stay on the current page.
    #[serde(default)]
    url: Option<String>,
    /// Seconds on every page, random between min and max (default 15-40).
    #[serde(default)]
    min_seconds: Option<u64>,
    #[serde(default)]
    max_seconds: Option<u64>,
    /// How many internal links to follow (default 2).
    #[serde(default)]
    clicks: Option<u32>,
    /// Accept cookie banners on every page (default on).
    #[serde(default = "default_true")]
    accept_cookies: bool,
  },
  /// Search like a person: open the search engine, type the query, press
  /// Enter, read the results and optionally open one of the top results.
  SearchWeb {
    /// "google" (default), "bing", "yandex" or "duckduckgo".
    #[serde(default)]
    engine: Option<String>,
    /// The query. Several lines = a random line every time.
    query: String,
    /// Open one of the top organic results (default on).
    #[serde(default = "default_true")]
    open_result: bool,
    /// Only open results whose address contains this text.
    #[serde(default)]
    result_contains: Option<String>,
    /// Seconds to read the opened result (default 15-40).
    #[serde(default)]
    min_seconds: Option<u64>,
    #[serde(default)]
    max_seconds: Option<u64>,
  },
  /// Count the browser's cookies (optionally of one domain) into a variable.
  CountCookies {
    #[serde(default)]
    domain: Option<String>,
    save_as: String,
  },
  /// Put cookies into the browser: a JSON export (Cookie-Editor,
  /// EditThisCookie, Playwright), a Netscape cookies.txt, or a
  /// `name=value; ...` line together with `site`.
  SetCookies {
    cookies: String,
    #[serde(default)]
    site: Option<String>,
  },
  /// Cookies (all, of one site, or one by name) into a variable.
  GetCookies {
    #[serde(default)]
    domain: Option<String>,
    #[serde(default)]
    name: Option<String>,
    /// "json" (default), "netscape", "header" (`a=1; b=2`) or "value".
    #[serde(default)]
    format: Option<String>,
    save_as: String,
  },
  /// Delete cookies of one site and/or by name (all of them with neither).
  DeleteCookies {
    #[serde(default)]
    domain: Option<String>,
    #[serde(default)]
    name: Option<String>,
  },
  /// Wait for a network response whose address contains `url_contains`.
  /// With `click_selector` the element is clicked once the listener is on.
  WaitForResponse {
    url_contains: String,
    #[serde(default)]
    status: Option<u16>,
    #[serde(default)]
    click_selector: Option<String>,
    #[serde(default = "default_selector_type")]
    selector_type: SelectorType,
    #[serde(default)]
    save_body: bool,
    /// `{name}` gets the body (or nothing), `{name}_status` and `{name}_url`.
    #[serde(default)]
    save_as: Option<String>,
    #[serde(default)]
    timeout_ms: Option<u64>,
  },
  /// Wait for a download to finish; `{save_as}` gets the file path or name
  /// and `{save_as}_url` its address.
  WaitForDownload {
    #[serde(default)]
    click_selector: Option<String>,
    #[serde(default = "default_selector_type")]
    selector_type: SelectorType,
    #[serde(default)]
    save_as: Option<String>,
    #[serde(default)]
    timeout_ms: Option<u64>,
  },
  /// Drag one element onto another along a human mouse path.
  DragAndDrop {
    selector: String,
    #[serde(default = "default_selector_type")]
    selector_type: SelectorType,
    target: String,
    #[serde(default = "default_selector_type")]
    target_type: SelectorType,
    /// "auto" (default), "pointer" or "html5".
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    timeout_ms: Option<u64>,
  },
  /// Copy text (or the page's selection when empty) to the clipboard and
  /// `{{clipboard}}`.
  ClipboardCopy {
    #[serde(default)]
    text: Option<String>,
  },
  /// Paste text (default `{{clipboard}}`) into a field.
  ClipboardPaste {
    #[serde(default)]
    selector: Option<String>,
    #[serde(default = "default_selector_type")]
    selector_type: SelectorType,
    #[serde(default)]
    text: Option<String>,
    /// Press Ctrl+V / Cmd+V instead of sending a paste event.
    #[serde(default)]
    keyboard: bool,
  },
  /// Ask the profile's proxy for a new exit IP through its rotation link.
  RotateIp {
    #[serde(default)]
    wait_ms: Option<u64>,
  },
  /// Check what websites see in this profile (automation flags, WebRTC,
  /// time zone and language against the proxy, one OS everywhere, canvas,
  /// screen) and save the JSON report to a variable.
  LeakCheck {
    /// Page the probe runs on (default https://example.com/).
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    save_as: Option<String>,
  },
  /// Keep the account this run signed up for (or used) in FreeNut's
  /// Accounts, linked to the profile. Fields left empty keep what an
  /// existing account of the same site and login already has.
  SaveAccount {
    /// Site of the account (default: the current page's).
    #[serde(default)]
    site: Option<String>,
    #[serde(default)]
    login: Option<String>,
    #[serde(default)]
    password: Option<String>,
    #[serde(default)]
    email: Option<String>,
    #[serde(default)]
    email_password: Option<String>,
    #[serde(default)]
    phone: Option<String>,
    /// 2FA key (Base32 or otpauth:// link).
    #[serde(default)]
    totp: Option<String>,
    /// Seed phrase or spare 2FA codes.
    #[serde(default)]
    seed: Option<String>,
    #[serde(default)]
    notes: Option<String>,
    /// "new", "active", "warming"...
    #[serde(default)]
    status: Option<String>,
    /// Comma-separated tags.
    #[serde(default)]
    tags: Option<String>,
    /// Also keep the site's cookies with the account.
    #[serde(default)]
    cookies: Option<bool>,
  },
  /// Let an AI model do a small task on the current page, step by step
  /// ("accept the terms and press Continue"). Needs an AI provider in the
  /// automation settings.
  AiStep {
    instruction: String,
    /// Upper bound of clicks/inputs the model may make (default 8).
    #[serde(default)]
    max_actions: Option<u32>,
    /// Save the model's final answer to this variable.
    #[serde(default)]
    save_as: Option<String>,
  },
  /// Open a real throwaway mailbox (mail.tm, no key): `{{mail.address}}`
  /// and, from now on, `{{fake.email}}` are its address.
  TempMail {
    /// "mail.tm" (default), "mail.gw", "guerrilla", "tempmail.lol",
    /// "tempmail.io", "tempmail.plus", "1secmail", the https:// address of
    /// a mail.tm-compatible API, or an address from the mail hub: "icloud"
    /// (a new Hide My Email), "plus" (a new name+tag@ address), "alias" (the
    /// profile's own alias) or "alias:<address>".
    #[serde(default)]
    service: Option<String>,
  },
  /// Wait for a letter in the `temp_mail` mailbox and take the code or the
  /// link out of it (`{{mail.code}}`, `{{mail.link}}`, `{{mail.subject}}`).
  WaitMail {
    /// What the letter must contain: "any" (default: a code or a link),
    /// "code", "link" or "text" (any letter).
    #[serde(default)]
    extract: Option<String>,
    /// Only letters whose sender contains this text.
    #[serde(default)]
    from_contains: Option<String>,
    #[serde(default)]
    subject_contains: Option<String>,
    /// The link must contain this text ("verify").
    #[serde(default)]
    link_contains: Option<String>,
    /// Own code pattern (regex; its first group is the code).
    #[serde(default)]
    pattern: Option<String>,
    /// How long to wait (default 120 s).
    #[serde(default)]
    timeout_seconds: Option<u64>,
    /// Also save the code / link / text to this variable.
    #[serde(default)]
    save_as: Option<String>,
  },
}

impl Action {
  pub fn kind(&self) -> &'static str {
    match self {
      Action::Navigate { .. } => "navigate",
      Action::Click { .. } => "click",
      Action::Hover { .. } => "hover",
      Action::Type { .. } => "type",
      Action::PressKey { .. } => "press_key",
      Action::SelectOption { .. } => "select_option",
      Action::UploadFile { .. } => "upload_file",
      Action::Wait { .. } => "wait",
      Action::WaitForElement { .. } => "wait_for_element",
      Action::WaitForUrl { .. } => "wait_for_url",
      Action::Scroll { .. } => "scroll",
      Action::Screenshot { .. } => "screenshot",
      Action::Evaluate { .. } => "evaluate",
      Action::Extract { .. } => "extract",
      Action::SetVariable { .. } => "set_variable",
      Action::If { .. } => "if",
      Action::Loop { .. } => "loop",
      Action::Break => "break",
      Action::Continue => "continue",
      Action::Try { .. } => "try",
      Action::Assert { .. } => "assert",
      Action::Transform { .. } => "transform",
      Action::TotpCode { .. } => "totp_code",
      Action::RunScenario { .. } => "run_scenario",
      Action::Script { .. } => "script",
      Action::FileRead { .. } => "file_read",
      Action::FileWrite { .. } => "file_write",
      Action::FilePopLine { .. } => "file_pop_line",
      Action::Stop { .. } => "stop",
      Action::NewTab { .. } => "new_tab",
      Action::SwitchTab { .. } => "switch_tab",
      Action::CloseTab => "close_tab",
      Action::GoBack => "go_back",
      Action::GoForward => "go_forward",
      Action::Reload => "reload",
      Action::HttpRequest { .. } => "http_request",
      Action::ClearCookies => "clear_cookies",
      Action::Log { .. } => "log",
      Action::AcceptCookies { .. } => "accept_cookies",
      Action::BrowseSite { .. } => "browse_site",
      Action::SearchWeb { .. } => "search_web",
      Action::CountCookies { .. } => "count_cookies",
      Action::SetCookies { .. } => "set_cookies",
      Action::GetCookies { .. } => "get_cookies",
      Action::DeleteCookies { .. } => "delete_cookies",
      Action::WaitForResponse { .. } => "wait_for_response",
      Action::WaitForDownload { .. } => "wait_for_download",
      Action::DragAndDrop { .. } => "drag_and_drop",
      Action::ClipboardCopy { .. } => "clipboard_copy",
      Action::ClipboardPaste { .. } => "clipboard_paste",
      Action::RotateIp { .. } => "rotate_ip",
      Action::AiStep { .. } => "ai_step",
      Action::LeakCheck { .. } => "leak_check",
      Action::SaveAccount { .. } => "save_account",
      Action::TempMail { .. } => "temp_mail",
      Action::WaitMail { .. } => "wait_mail",
      Action::Switch { .. } => "switch",
      Action::Case { .. } => "case",
    }
  }
}

impl Action {
  /// Step lists this block owns.
  pub fn children(&self) -> Vec<&Vec<Step>> {
    match self {
      Action::If {
        then, otherwise, ..
      } => vec![then, otherwise],
      Action::Loop { steps, .. } => vec![steps],
      Action::Switch { steps, .. } | Action::Case { steps, .. } => vec![steps],
      Action::Try {
        steps,
        catch,
        finally,
        ..
      } => vec![steps, catch, finally],
      _ => Vec::new(),
    }
  }

  pub fn children_mut(&mut self) -> Vec<&mut Vec<Step>> {
    match self {
      Action::If {
        then, otherwise, ..
      } => vec![then, otherwise],
      Action::Loop { steps, .. } => vec![steps],
      Action::Switch { steps, .. } | Action::Case { steps, .. } => vec![steps],
      Action::Try {
        steps,
        catch,
        finally,
        ..
      } => vec![steps, catch, finally],
      _ => Vec::new(),
    }
  }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Step {
  #[serde(default = "new_id")]
  pub id: String,
  #[serde(default = "default_true")]
  pub enabled: bool,
  /// Keep going when this step fails.
  #[serde(default)]
  pub continue_on_error: bool,
  /// Extra attempts when the step fails (0 = run once).
  #[serde(default)]
  pub retries: u32,
  /// Pause between attempts (default 1000 ms).
  #[serde(default)]
  pub retry_delay_ms: Option<u64>,
  /// Free-form label shown in the editor and the run log.
  #[serde(default)]
  pub label: Option<String>,
  /// Fail the block when it runs longer than this (0 or empty = no limit).
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub step_timeout_ms: Option<u64>,
  /// Pause the run before this block.
  #[serde(default, skip_serializing_if = "std::ops::Not::not")]
  pub breakpoint: bool,
  #[serde(flatten)]
  pub action: Action,
}

pub fn new_id() -> String {
  uuid::Uuid::new_v4().to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Scenario {
  #[serde(default = "new_id")]
  pub id: String,
  pub name: String,
  #[serde(default)]
  pub description: Option<String>,
  #[serde(default)]
  pub steps: Vec<Step>,
  /// Default variables (`{{name}}` in any text field).
  #[serde(default)]
  pub variables: HashMap<String, String>,
  #[serde(default)]
  pub created_at: u64,
  #[serde(default)]
  pub updated_at: u64,
}

pub fn now_secs() -> u64 {
  std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|d| d.as_secs())
    .unwrap_or(0)
}

pub fn automation_dir() -> PathBuf {
  crate::app_dirs::data_dir().join("automation")
}

fn scenarios_dir() -> PathBuf {
  automation_dir().join("scenarios")
}

pub fn screenshots_dir() -> PathBuf {
  automation_dir().join("screenshots")
}

fn is_safe_id(id: &str) -> bool {
  !id.is_empty()
    && id.len() <= 64
    && id
      .chars()
      .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn scenario_path(id: &str) -> Result<PathBuf, String> {
  if !is_safe_id(id) {
    return Err(crate::backend_error("AUTOMATION_SCENARIO_INVALID_ID"));
  }
  Ok(scenarios_dir().join(format!("{id}.json")))
}

pub fn list_scenarios() -> Vec<Scenario> {
  let mut out: Vec<Scenario> = std::fs::read_dir(scenarios_dir())
    .into_iter()
    .flatten()
    .flatten()
    .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
    .filter_map(|e| std::fs::read_to_string(e.path()).ok())
    .filter_map(|text| serde_json::from_str::<Scenario>(&text).ok())
    .collect();
  out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(a.name.cmp(&b.name)));
  out
}

pub fn get_scenario(id: &str) -> Result<Scenario, String> {
  let path = scenario_path(id)?;
  let text = std::fs::read_to_string(&path)
    .map_err(|_| crate::backend_error("AUTOMATION_SCENARIO_NOT_FOUND"))?;
  serde_json::from_str(&text)
    .map_err(|e| crate::backend_error_with_detail("AUTOMATION_SCENARIO_INVALID", e))
}

pub fn save_scenario(mut scenario: Scenario) -> Result<Scenario, String> {
  if scenario.name.trim().is_empty() {
    return Err(crate::backend_error("NAME_CANNOT_BE_EMPTY"));
  }
  if !is_safe_id(&scenario.id) {
    scenario.id = new_id();
  }
  let now = now_secs();
  if scenario.created_at == 0 {
    scenario.created_at = now;
  }
  scenario.updated_at = now;
  let path = scenario_path(&scenario.id)?;
  std::fs::create_dir_all(scenarios_dir())
    .map_err(|e| crate::backend_error_with_detail("INTERNAL_ERROR", e))?;
  let json = serde_json::to_string_pretty(&scenario)
    .map_err(|e| crate::backend_error_with_detail("INTERNAL_ERROR", e))?;
  super::storage::write_atomic(&path, json.as_bytes())
    .map_err(|e| crate::backend_error_with_detail("INTERNAL_ERROR", e))?;
  let _ = crate::events::emit_empty("automation-scenarios-changed");
  Ok(scenario)
}

pub fn delete_scenario(id: &str) -> Result<(), String> {
  let path = scenario_path(id)?;
  if path.exists() {
    std::fs::remove_file(&path)
      .map_err(|e| crate::backend_error_with_detail("INTERNAL_ERROR", e))?;
  }
  let _ = crate::events::emit_empty("automation-scenarios-changed");
  Ok(())
}

fn fresh_step_ids(steps: &mut [Step]) {
  for step in steps {
    step.id = new_id();
    for child in step.action.children_mut() {
      fresh_step_ids(child);
    }
  }
}

pub fn duplicate_scenario(id: &str, name: Option<String>) -> Result<Scenario, String> {
  let mut copy = get_scenario(id)?;
  copy.id = new_id();
  copy.name = name.unwrap_or_else(|| format!("{} (copy)", copy.name));
  copy.created_at = 0;
  fresh_step_ids(&mut copy.steps);
  save_scenario(copy)
}

/// Import one scenario or an array of scenarios from JSON. Imported
/// scenarios always get new ids so they never overwrite existing ones.
pub fn import_scenarios(json: &str) -> Result<Vec<Scenario>, String> {
  let value: serde_json::Value = serde_json::from_str(json)
    .map_err(|e| crate::backend_error_with_detail("AUTOMATION_SCENARIO_INVALID", e))?;
  let items = match value {
    serde_json::Value::Array(items) => items,
    other => vec![other],
  };
  let mut saved = Vec::new();
  for item in items {
    let mut scenario: Scenario = serde_json::from_value(item)
      .map_err(|e| crate::backend_error_with_detail("AUTOMATION_SCENARIO_INVALID", e))?;
    scenario.id = new_id();
    scenario.created_at = 0;
    fresh_step_ids(&mut scenario.steps);
    saved.push(save_scenario(scenario)?);
  }
  Ok(saved)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn steps_round_trip_with_flattened_actions() {
    let json = r##"{
      "name": "Login",
      "steps": [
        {"type": "navigate", "url": "https://example.com"},
        {"type": "type", "selector": "#q", "text": "привет {{name}}", "clear": true},
        {"type": "if", "condition": {"kind": "element_exists", "selector": ".ok"},
         "then": [{"type": "click", "selector": ".ok"}],
         "else": [{"type": "stop", "fail": true}]},
        {"type": "loop", "times": 3, "steps": [{"type": "scroll", "pixels": 400}]},
        {"type": "close_tab"}
      ]
    }"##;
    let scenario: Scenario = serde_json::from_str(json).unwrap();
    assert_eq!(scenario.steps.len(), 5);
    assert!(scenario.steps.iter().all(|s| s.enabled));
    match &scenario.steps[1].action {
      Action::Type { human, clear, .. } => {
        assert!(*human);
        assert!(*clear);
      }
      other => panic!("unexpected {other:?}"),
    }
    let back = serde_json::to_value(&scenario).unwrap();
    assert_eq!(back["steps"][2]["type"], "if");
    assert_eq!(back["steps"][2]["else"][0]["type"], "stop");
    assert_eq!(back["steps"][4]["type"], "close_tab");
  }

  #[test]
  fn unsafe_ids_are_rejected() {
    assert!(scenario_path("../../etc/passwd").is_err());
    assert!(scenario_path("abc-123_x").is_ok());
  }
}
