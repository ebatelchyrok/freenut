/**
 * Scenario automation (Dolphin{anty}-style): types mirrored from
 * `src-tauri/src/freenut_automation/scenario.rs`, the step catalog the
 * visual builder renders, and thin wrappers over the Tauri commands.
 */
import { invoke } from "@tauri-apps/api/core";
import { flattenStepTree } from "./automation-tree";

export type SelectorType = "css" | "xpath" | "text";

export type ConditionKind =
  | "element_exists"
  | "element_visible"
  | "text_on_page"
  | "url_contains"
  | "variable_equals"
  | "variable_contains"
  | "variable_not_empty"
  | "variable_matches"
  | "script";

export interface Condition {
  kind: ConditionKind;
  selector?: string;
  selector_type?: SelectorType;
  text?: string;
  value?: string;
  variable?: string;
  pattern?: string;
  script?: string;
}

export type ActionType =
  | "navigate"
  | "click"
  | "hover"
  | "type"
  | "press_key"
  | "select_option"
  | "upload_file"
  | "wait"
  | "wait_for_element"
  | "wait_for_url"
  | "scroll"
  | "screenshot"
  | "evaluate"
  | "extract"
  | "set_variable"
  | "if"
  | "loop"
  | "break"
  | "continue"
  | "try"
  | "assert"
  | "transform"
  | "totp_code"
  | "run_scenario"
  | "script"
  | "file_read"
  | "file_write"
  | "file_pop_line"
  | "stop"
  | "new_tab"
  | "switch_tab"
  | "close_tab"
  | "go_back"
  | "go_forward"
  | "reload"
  | "http_request"
  | "clear_cookies"
  | "log"
  | "accept_cookies"
  | "browse_site"
  | "search_web"
  | "count_cookies"
  | "set_cookies"
  | "get_cookies"
  | "delete_cookies"
  | "wait_for_response"
  | "wait_for_download"
  | "drag_and_drop"
  | "clipboard_copy"
  | "clipboard_paste"
  | "rotate_ip"
  | "leak_check"
  | "save_account"
  | "temp_mail"
  | "wait_mail"
  | "ai_step"
  | "switch"
  | "case";

/** One block. Action fields sit next to the common ones (flattened). */
export interface Step {
  id: string;
  type: ActionType;
  enabled?: boolean;
  continue_on_error?: boolean;
  retries?: number;
  retry_delay_ms?: number;
  label?: string | null;
  /** Fail the block when it runs longer than this, ms. */
  step_timeout_ms?: number;
  /** Pause the run before this block. */
  breakpoint?: boolean;
  then?: Step[];
  else?: Step[];
  steps?: Step[];
  catch?: Step[];
  finally?: Step[];
  condition?: Condition | null;
  [field: string]: unknown;
}

/** A variable every scenario can use; filled in only where the run left it empty. */
export interface GlobalVar {
  name: string;
  value: string;
  secret: boolean;
}

export interface Scenario {
  id: string;
  name: string;
  description?: string | null;
  steps: Step[];
  variables: Record<string, string>;
  created_at?: number;
  updated_at?: number;
}

export interface RunRequest {
  scenario_id?: string;
  scenario?: Scenario;
  profile_ids: string[];
  concurrency?: number;
  headless?: boolean;
  close_browser?: boolean;
  collect_diagnostics?: boolean;
  variables?: Record<string, string>;
  data_rows?: Record<string, string>[];
  stagger_ms?: number;
  /** Top-level step to start from (0-based); earlier steps are skipped. */
  start_step?: number;
  /** Pause before every block until Continue is pressed. */
  step_mode?: boolean;
}

export type ScheduleKind = "interval" | "daily";

/** A scenario run on a local timetable (see src-tauri scheduler.rs). */
export interface Schedule {
  id: string;
  name: string;
  enabled: boolean;
  request: RunRequest;
  kind: ScheduleKind;
  interval_minutes?: number | null;
  /** Local "HH:MM" times for daily schedules. */
  times: string[];
  /** ISO weekdays 1 (Mon) – 7 (Sun); empty = every day. */
  days: number[];
  skip_if_running: boolean;
  next_run_at?: number | null;
  last_run_at?: number | null;
  last_run_id?: string | null;
  last_error?: string | null;
}

export type NotifyWhen = "all" | "problems" | "off";

export interface NotifySettings {
  telegram_bot_token: string;
  telegram_chat_id: string;
  webhook_url: string;
  notify_on: NotifyWhen;
}

export interface LogEntry {
  time: number;
  level: "info" | "warn" | "error" | "step" | string;
  message: string;
}

export type ProfileRunStatus =
  | "queued"
  | "launching"
  | "running"
  | "success"
  | "failed"
  | "cancelled"
  | "stopped";

export interface ProfileRun {
  profile_id: string;
  profile_name: string;
  status: ProfileRunStatus;
  current_step?: string | null;
  /** Ids of blocks that started, in order (capped by the backend). */
  visited_steps?: string[];
  /** Block that was running when the profile failed. */
  failed_step?: string | null;
  steps_done: number;
  error?: string | null;
  logs: LogEntry[];
  screenshots: string[];
  variables: Record<string, string>;
  started_at?: number | null;
  finished_at?: number | null;
}

export interface RunState {
  id: string;
  scenario_id: string;
  scenario_name: string;
  status: "running" | "completed" | "failed" | "partial" | "cancelled";
  headless: boolean;
  concurrency: number;
  started_at: number;
  finished_at?: number | null;
  total_steps: number;
  profiles: ProfileRun[];
}

export const RUN_UPDATED_EVENT = "automation-run-updated";

export type FieldKind =
  | "text"
  | "textarea"
  | "code"
  | "number"
  | "boolean"
  | "select"
  | "selector_type"
  | "scenario"
  | "headers";

export interface FieldSpec {
  key: string;
  kind: FieldKind;
  /** i18n key under `automation.fields.` */
  label: string;
  placeholder?: string;
  options?: string[];
  required?: boolean;
  /** Shown under "More options". */
  advanced?: boolean;
  /** What the backend assumes when the field is missing (checkboxes). */
  default?: boolean;
}

export type StepCategory =
  | "smart"
  | "browser"
  | "mouse"
  | "keyboard"
  | "wait"
  | "data"
  | "flow"
  | "tabs";

export interface ActionSpec {
  type: ActionType;
  category: StepCategory;
  fields: FieldSpec[];
  /** Child step lists the block owns. */
  children?: Array<"then" | "else" | "steps" | "catch" | "finally">;
  defaults?: Partial<Step>;
}

const selector = (advancedIndex = true): FieldSpec[] => [
  {
    key: "selector",
    kind: "text",
    label: "selector",
    placeholder: "#login, .btn-primary, //button[text()='OK']",
    required: true,
  },
  { key: "selector_type", kind: "selector_type", label: "selectorType" },
  ...(advancedIndex
    ? [
        {
          key: "index",
          kind: "number",
          label: "index",
          advanced: true,
        } as FieldSpec,
      ]
    : []),
];

const timeout: FieldSpec = {
  key: "timeout_ms",
  kind: "number",
  label: "timeoutMs",
  placeholder: "15000",
  advanced: true,
};

const seconds = (advanced: boolean): FieldSpec[] => [
  {
    key: "min_seconds",
    kind: "number",
    label: "minSeconds",
    placeholder: "15",
    advanced,
  },
  {
    key: "max_seconds",
    kind: "number",
    label: "maxSeconds",
    placeholder: "40",
    advanced,
  },
];

export const SEARCH_ENGINES = ["google", "bing", "yandex", "duckduckgo"];

export const ACTIONS: ActionSpec[] = [
  {
    type: "search_web",
    category: "smart",
    defaults: { engine: "google", open_result: true },
    fields: [
      {
        key: "engine",
        kind: "select",
        label: "engine",
        options: SEARCH_ENGINES,
      },
      {
        key: "query",
        kind: "textarea",
        label: "query",
        placeholder: "best running shoes",
        required: true,
      },
      {
        key: "open_result",
        kind: "boolean",
        label: "openResult",
        default: true,
      },
      {
        key: "result_contains",
        kind: "text",
        label: "resultContains",
        placeholder: "wikipedia.org",
        advanced: true,
      },
      ...seconds(true),
    ],
  },
  {
    type: "browse_site",
    category: "smart",
    defaults: { clicks: 2, accept_cookies: true },
    fields: [
      {
        key: "url",
        kind: "text",
        label: "urlOrCurrent",
        placeholder: "https://www.bbc.com",
      },
      ...seconds(false),
      {
        key: "clicks",
        kind: "number",
        label: "linkClicks",
        placeholder: "2",
      },
      {
        key: "accept_cookies",
        kind: "boolean",
        label: "acceptCookies",
        default: true,
      },
    ],
  },
  {
    type: "accept_cookies",
    category: "smart",
    fields: [
      {
        key: "timeout_ms",
        kind: "number",
        label: "bannerWaitMs",
        placeholder: "4000",
        advanced: true,
      },
    ],
  },
  {
    type: "ai_step",
    category: "smart",
    fields: [
      {
        key: "instruction",
        kind: "textarea",
        label: "instruction",
        placeholder: "Close the pop-up, accept the terms and press Continue",
        required: true,
      },
      { key: "save_as", kind: "text", label: "saveAsOptional" },
      {
        key: "max_actions",
        kind: "number",
        label: "maxActions",
        placeholder: "8",
        advanced: true,
      },
    ],
  },
  {
    type: "count_cookies",
    category: "smart",
    defaults: { save_as: "cookies" },
    fields: [
      {
        key: "domain",
        kind: "text",
        label: "domainOptional",
        placeholder: "google.com",
      },
      {
        key: "save_as",
        kind: "text",
        label: "saveAs",
        placeholder: "cookies",
        required: true,
      },
    ],
  },
  {
    type: "rotate_ip",
    category: "smart",
    fields: [
      {
        key: "wait_ms",
        kind: "number",
        label: "rotateWaitMs",
        placeholder: "5000",
      },
    ],
  },
  {
    type: "set_cookies",
    category: "browser",
    fields: [
      {
        key: "cookies",
        kind: "textarea",
        label: "cookiesText",
        placeholder:
          '[{"name":"sid","value":"…","domain":".example.com"}]  ·  cookies.txt  ·  sid=…; lang=en',
        required: true,
      },
      {
        key: "site",
        kind: "text",
        label: "cookieSite",
        placeholder: "example.com",
      },
    ],
  },
  {
    type: "get_cookies",
    category: "browser",
    defaults: { format: "json", save_as: "cookies_json" },
    fields: [
      {
        key: "domain",
        kind: "text",
        label: "domainOptional",
        placeholder: "google.com",
      },
      {
        key: "name",
        kind: "text",
        label: "cookieName",
        placeholder: "sessionid",
      },
      {
        key: "format",
        kind: "select",
        label: "cookieFormat",
        options: ["json", "netscape", "header", "value"],
      },
      {
        key: "save_as",
        kind: "text",
        label: "saveAs",
        placeholder: "cookies_json",
        required: true,
      },
    ],
  },
  {
    type: "delete_cookies",
    category: "browser",
    fields: [
      {
        key: "domain",
        kind: "text",
        label: "domainOptional",
        placeholder: "google.com",
      },
      {
        key: "name",
        kind: "text",
        label: "cookieName",
        placeholder: "sessionid",
      },
    ],
  },
  {
    type: "wait_for_response",
    category: "wait",
    defaults: { save_as: "response" },
    fields: [
      {
        key: "url_contains",
        kind: "text",
        label: "urlContains",
        placeholder: "/api/login",
        required: true,
      },
      {
        key: "click_selector",
        kind: "text",
        label: "clickFirst",
        placeholder: "button[type=submit]",
      },
      { key: "selector_type", kind: "selector_type", label: "selectorType" },
      { key: "save_as", kind: "text", label: "saveAsOptional" },
      { key: "save_body", kind: "boolean", label: "saveBody" },
      {
        key: "status",
        kind: "number",
        label: "httpStatus",
        placeholder: "200",
        advanced: true,
      },
      { ...timeout, placeholder: "30000" },
    ],
  },
  {
    type: "wait_for_download",
    category: "wait",
    defaults: { save_as: "download" },
    fields: [
      {
        key: "click_selector",
        kind: "text",
        label: "clickFirst",
        placeholder: "a[download]",
      },
      { key: "selector_type", kind: "selector_type", label: "selectorType" },
      { key: "save_as", kind: "text", label: "saveAsOptional" },
      { ...timeout, placeholder: "120000" },
    ],
  },
  {
    type: "drag_and_drop",
    category: "mouse",
    fields: [
      ...selector(false),
      {
        key: "target",
        kind: "text",
        label: "dropTarget",
        placeholder: "#dropzone",
        required: true,
      },
      {
        key: "target_type",
        kind: "selector_type",
        label: "targetSelectorType",
      },
      {
        key: "mode",
        kind: "select",
        label: "dragMode",
        options: ["auto", "pointer", "html5"],
        advanced: true,
      },
      timeout,
    ],
  },
  {
    type: "clipboard_copy",
    category: "keyboard",
    fields: [
      {
        key: "text",
        kind: "text",
        label: "clipboardText",
        placeholder: "{{account.email}}",
      },
    ],
  },
  {
    type: "clipboard_paste",
    category: "keyboard",
    fields: [
      {
        key: "selector",
        kind: "text",
        label: "selectorOptional",
        placeholder: "#email",
      },
      { key: "selector_type", kind: "selector_type", label: "selectorType" },
      {
        key: "text",
        kind: "text",
        label: "pasteText",
        placeholder: "{{clipboard}}",
      },
      {
        key: "keyboard",
        kind: "boolean",
        label: "pasteKeyboard",
        advanced: true,
      },
    ],
  },
  {
    type: "leak_check",
    category: "smart",
    defaults: { save_as: "leak_report" },
    fields: [
      {
        key: "url",
        kind: "text",
        label: "urlOptional",
        placeholder: "https://example.com/",
        advanced: true,
      },
      {
        key: "save_as",
        kind: "text",
        label: "saveAs",
        placeholder: "leak_report",
        required: true,
      },
    ],
  },
  {
    type: "save_account",
    category: "data",
    defaults: {
      login: "{{fake.email}}",
      password: "{{fake.password}}",
      status: "new",
      tags: "autoreg",
      cookies: true,
    },
    fields: [
      {
        key: "site",
        kind: "text",
        label: "siteOrCurrent",
        placeholder: "example.com",
      },
      {
        key: "login",
        kind: "text",
        label: "login",
        placeholder: "{{fake.email}}",
      },
      {
        key: "password",
        kind: "text",
        label: "password",
        placeholder: "{{fake.password}}",
      },
      { key: "email", kind: "text", label: "email", advanced: true },
      {
        key: "email_password",
        kind: "text",
        label: "emailPassword",
        advanced: true,
      },
      { key: "phone", kind: "text", label: "phone", advanced: true },
      { key: "totp", kind: "text", label: "totpSecret", advanced: true },
      { key: "seed", kind: "textarea", label: "seedPhrase", advanced: true },
      {
        key: "status",
        kind: "select",
        label: "accountStatus",
        options: ["new", "active", "warming", "check", "banned"],
      },
      {
        key: "tags",
        kind: "text",
        label: "tagsComma",
        placeholder: "autoreg, us",
      },
      { key: "notes", kind: "textarea", label: "notes", advanced: true },
      { key: "cookies", kind: "boolean", label: "saveCookies", default: true },
    ],
  },
  {
    type: "temp_mail",
    category: "data",
    defaults: { service: "mail.tm" },
    fields: [
      {
        key: "service",
        kind: "select",
        label: "mailService",
        options: [
          "mail.tm",
          "mail.gw",
          "guerrilla",
          "tempmail.lol",
          "tempmail.io",
          "tempmail.plus",
          "1secmail",
          "icloud",
          "plus",
          "alias",
          "profile",
        ],
      },
    ],
  },
  {
    type: "wait_mail",
    category: "data",
    defaults: { extract: "any", timeout_seconds: 120 },
    fields: [
      {
        key: "extract",
        kind: "select",
        label: "mailExtract",
        options: ["any", "code", "link", "text"],
      },
      {
        key: "from_contains",
        kind: "text",
        label: "mailFrom",
        placeholder: "noreply@",
      },
      {
        key: "subject_contains",
        kind: "text",
        label: "mailSubject",
        advanced: true,
      },
      {
        key: "link_contains",
        kind: "text",
        label: "linkContains",
        placeholder: "verify",
        advanced: true,
      },
      {
        key: "pattern",
        kind: "text",
        label: "codePattern",
        placeholder: "code: (\\w+)",
        advanced: true,
      },
      {
        key: "timeout_seconds",
        kind: "number",
        label: "timeoutSeconds",
        placeholder: "120",
      },
      {
        key: "save_as",
        kind: "text",
        label: "saveAsOptional",
        placeholder: "mail_code",
        advanced: true,
      },
    ],
  },
  {
    type: "navigate",
    category: "browser",
    fields: [
      {
        key: "url",
        kind: "text",
        label: "url",
        placeholder: "https://example.com",
        required: true,
      },
      {
        key: "wait_until",
        kind: "select",
        label: "waitUntil",
        options: ["complete", "interactive", "none"],
        advanced: true,
      },
    ],
  },
  { type: "reload", category: "browser", fields: [] },
  { type: "go_back", category: "browser", fields: [] },
  { type: "go_forward", category: "browser", fields: [] },
  {
    type: "screenshot",
    category: "browser",
    fields: [
      { key: "name", kind: "text", label: "name", placeholder: "result" },
      { key: "full_page", kind: "boolean", label: "fullPage" },
      {
        key: "selector",
        kind: "text",
        label: "elementOptional",
        advanced: true,
      },
      {
        key: "selector_type",
        kind: "selector_type",
        label: "selectorType",
        advanced: true,
      },
    ],
  },
  { type: "clear_cookies", category: "browser", fields: [] },
  {
    type: "click",
    category: "mouse",
    fields: [
      ...selector(),
      {
        key: "button",
        kind: "select",
        label: "button",
        options: ["left", "right", "middle"],
        advanced: true,
      },
      { key: "double", kind: "boolean", label: "double", advanced: true },
      timeout,
    ],
  },
  {
    type: "hover",
    category: "mouse",
    fields: [...selector(), timeout],
  },
  {
    type: "scroll",
    category: "mouse",
    fields: [
      {
        key: "to",
        kind: "select",
        label: "scrollTo",
        options: ["", "top", "bottom"],
      },
      { key: "pixels", kind: "number", label: "pixels", placeholder: "600" },
      { key: "selector", kind: "text", label: "scrollToElement" },
      { key: "selector_type", kind: "selector_type", label: "selectorType" },
    ],
  },
  {
    type: "type",
    category: "keyboard",
    defaults: { human: true },
    fields: [
      {
        key: "selector",
        kind: "text",
        label: "selectorOptional",
        placeholder: "input[name=email]",
      },
      { key: "selector_type", kind: "selector_type", label: "selectorType" },
      {
        key: "text",
        kind: "textarea",
        label: "text",
        placeholder: "{{email}}",
        required: true,
      },
      { key: "clear", kind: "boolean", label: "clear" },
      { key: "human", kind: "boolean", label: "human" },
      { key: "press_enter", kind: "boolean", label: "pressEnter" },
      {
        key: "wpm",
        kind: "number",
        label: "wpm",
        placeholder: "70",
        advanced: true,
      },
      {
        key: "delay_min_ms",
        kind: "number",
        label: "delayMin",
        placeholder: "40",
        advanced: true,
      },
      {
        key: "delay_max_ms",
        kind: "number",
        label: "delayMax",
        placeholder: "110",
        advanced: true,
      },
      { key: "index", kind: "number", label: "index", advanced: true },
      timeout,
    ],
  },
  {
    type: "press_key",
    category: "keyboard",
    fields: [
      {
        key: "key",
        kind: "text",
        label: "key",
        placeholder: "Enter, Tab, Escape, Mod+A, Shift+Tab",
        required: true,
      },
      { key: "times", kind: "number", label: "times", placeholder: "1" },
    ],
  },
  {
    type: "select_option",
    category: "keyboard",
    fields: [
      ...selector(false),
      { key: "value", kind: "text", label: "optionValue", required: true },
      timeout,
    ],
  },
  {
    type: "upload_file",
    category: "keyboard",
    fields: [
      ...selector(false),
      {
        key: "files",
        kind: "textarea",
        label: "files",
        placeholder: "/home/me/photo.jpg",
        required: true,
      },
      timeout,
    ],
  },
  {
    type: "wait",
    category: "wait",
    defaults: { ms: 1000, max_ms: 3000 },
    fields: [
      { key: "ms", kind: "number", label: "waitMin", required: true },
      { key: "max_ms", kind: "number", label: "waitMax" },
    ],
  },
  {
    type: "wait_for_element",
    category: "wait",
    fields: [
      ...selector(false),
      {
        key: "state",
        kind: "select",
        label: "state",
        options: ["visible", "attached", "hidden"],
      },
      { ...timeout, placeholder: "30000", advanced: false },
    ],
  },
  {
    type: "wait_for_url",
    category: "wait",
    fields: [
      { key: "contains", kind: "text", label: "urlContains", required: true },
      { ...timeout, placeholder: "30000", advanced: false },
    ],
  },
  {
    type: "extract",
    category: "data",
    fields: [
      ...selector(false),
      {
        key: "attribute",
        kind: "text",
        label: "attribute",
        placeholder: "text, html, value, href…",
      },
      {
        key: "save_as",
        kind: "text",
        label: "saveAs",
        placeholder: "price",
        required: true,
      },
      { key: "all", kind: "boolean", label: "allMatches" },
      timeout,
    ],
  },
  {
    type: "set_variable",
    category: "data",
    fields: [
      { key: "name", kind: "text", label: "variableName", required: true },
      {
        key: "value",
        kind: "textarea",
        label: "value",
        placeholder: "{{random_item:a|b|c}}",
      },
    ],
  },
  {
    type: "evaluate",
    category: "data",
    fields: [
      {
        key: "script",
        kind: "code",
        label: "script",
        placeholder: "document.title",
        required: true,
      },
      { key: "save_as", kind: "text", label: "saveAsOptional" },
      {
        key: "page_world",
        kind: "boolean",
        label: "pageWorld",
        advanced: true,
      },
    ],
  },
  {
    type: "http_request",
    category: "data",
    fields: [
      { key: "url", kind: "text", label: "url", required: true },
      {
        key: "method",
        kind: "select",
        label: "method",
        options: ["GET", "POST", "PUT", "PATCH", "DELETE"],
      },
      { key: "headers", kind: "headers", label: "headers", advanced: true },
      { key: "body", kind: "code", label: "body", advanced: true },
      { key: "save_as", kind: "text", label: "saveAsOptional" },
    ],
  },
  {
    type: "log",
    category: "data",
    fields: [
      { key: "message", kind: "text", label: "message", required: true },
    ],
  },
  {
    type: "if",
    category: "flow",
    children: ["then", "else"],
    defaults: {
      condition: { kind: "element_exists", selector: "", selector_type: "css" },
      negate: false,
    },
    fields: [{ key: "negate", kind: "boolean", label: "negate" }],
  },
  {
    type: "loop",
    category: "flow",
    children: ["steps"],
    defaults: { times: 3 },
    fields: [
      { key: "times", kind: "number", label: "loopTimes" },
      { key: "over", kind: "text", label: "loopOver", placeholder: "links" },
      {
        key: "item_variable",
        kind: "text",
        label: "itemVariable",
        placeholder: "item",
        advanced: true,
      },
      {
        key: "max_iterations",
        kind: "number",
        label: "maxIterations",
        advanced: true,
      },
    ],
  },
  { type: "break", category: "flow", fields: [] },
  { type: "continue", category: "flow", fields: [] },
  {
    type: "switch",
    category: "flow",
    children: ["steps"],
    fields: [
      {
        key: "value",
        kind: "text",
        label: "switchValue",
        placeholder: "{{status}}",
        required: true,
      },
    ],
  },
  {
    type: "case",
    category: "flow",
    children: ["steps"],
    fields: [
      {
        key: "equals",
        kind: "text",
        label: "caseEquals",
        placeholder: "ok|done",
      },
    ],
  },
  {
    type: "try",
    category: "flow",
    children: ["steps", "catch", "finally"],
    fields: [
      {
        key: "error_variable",
        kind: "text",
        label: "errorVariable",
        placeholder: "error",
        advanced: true,
      },
    ],
  },
  {
    type: "assert",
    category: "flow",
    defaults: {
      condition: { kind: "element_exists", selector: "", selector_type: "css" },
      negate: false,
    },
    fields: [
      { key: "negate", kind: "boolean", label: "negate" },
      { key: "message", kind: "text", label: "message" },
    ],
  },
  {
    type: "transform",
    category: "data",
    defaults: { op: "regex_extract" },
    fields: [
      {
        key: "op",
        kind: "select",
        label: "transformOp",
        options: [
          "regex_extract",
          "regex_extract_all",
          "regex_replace",
          "split",
          "json_path",
          "trim",
          "lower",
          "upper",
          "length",
          "url_encode",
          "url_decode",
          "base64_encode",
          "base64_decode",
        ],
      },
      {
        key: "input",
        kind: "textarea",
        label: "transformInput",
        placeholder: "{{mail.subject}}",
        required: true,
      },
      {
        key: "pattern",
        kind: "text",
        label: "transformPattern",
        placeholder: "code: (\\d+)",
      },
      {
        key: "replacement",
        kind: "text",
        label: "transformReplacement",
        advanced: true,
      },
      {
        key: "save_as",
        kind: "text",
        label: "saveAs",
        placeholder: "result",
        required: true,
      },
    ],
  },
  {
    type: "totp_code",
    category: "data",
    defaults: { save_as: "totp_code", min_seconds: 5 },
    fields: [
      { key: "label", kind: "text", label: "totpLabel", placeholder: "GitHub" },
      { key: "min_seconds", kind: "number", label: "totpMinSeconds" },
      {
        key: "save_as",
        kind: "text",
        label: "saveAs",
        placeholder: "totp_code",
        required: true,
      },
    ],
  },
  {
    type: "script",
    category: "data",
    fields: [
      {
        key: "script",
        kind: "code",
        label: "scriptWithVars",
        placeholder: "return { total: Number(vars.price) * 2 };",
        required: true,
      },
      { key: "prefix", kind: "text", label: "scriptPrefix", advanced: true },
      { key: "save_as", kind: "text", label: "saveAsOptional" },
      {
        key: "page_world",
        kind: "boolean",
        label: "pageWorld",
        advanced: true,
      },
    ],
  },
  {
    type: "file_read",
    category: "data",
    defaults: { save_as: "file_text" },
    fields: [
      {
        key: "path",
        kind: "text",
        label: "filePath",
        placeholder: "accounts.txt",
        required: true,
      },
      {
        key: "save_as",
        kind: "text",
        label: "saveAs",
        placeholder: "file_text",
        required: true,
      },
    ],
  },
  {
    type: "file_write",
    category: "data",
    fields: [
      {
        key: "path",
        kind: "text",
        label: "filePath",
        placeholder: "results.csv",
        required: true,
      },
      {
        key: "content",
        kind: "textarea",
        label: "fileContent",
        placeholder: "{{profile.name}},{{order_id}}\n",
        required: true,
      },
      { key: "append", kind: "boolean", label: "fileAppend" },
    ],
  },
  {
    type: "file_pop_line",
    category: "data",
    defaults: { save_as: "line" },
    fields: [
      {
        key: "path",
        kind: "text",
        label: "filePath",
        placeholder: "accounts.txt",
        required: true,
      },
      {
        key: "save_as",
        kind: "text",
        label: "saveAs",
        placeholder: "line",
        required: true,
      },
    ],
  },
  {
    type: "run_scenario",
    category: "flow",
    fields: [
      {
        key: "scenario_id",
        kind: "scenario",
        label: "subScenario",
        required: true,
      },
      {
        key: "set",
        kind: "textarea",
        label: "subScenarioSet",
        placeholder: "email={{mail.address}}",
        advanced: true,
      },
    ],
  },
  {
    type: "stop",
    category: "flow",
    fields: [
      { key: "message", kind: "text", label: "message" },
      { key: "fail", kind: "boolean", label: "markFailed" },
    ],
  },
  {
    type: "new_tab",
    category: "tabs",
    fields: [{ key: "url", kind: "text", label: "urlOptional" }],
  },
  {
    type: "switch_tab",
    category: "tabs",
    defaults: { index: -1 },
    fields: [
      { key: "index", kind: "number", label: "tabIndex", required: true },
    ],
  },
  { type: "close_tab", category: "tabs", fields: [] },
];

export const CATEGORIES: StepCategory[] = [
  "smart",
  "browser",
  "mouse",
  "keyboard",
  "wait",
  "data",
  "flow",
  "tabs",
];

export const CONDITION_KINDS: ConditionKind[] = [
  "element_exists",
  "element_visible",
  "text_on_page",
  "url_contains",
  "variable_equals",
  "variable_contains",
  "variable_not_empty",
  "variable_matches",
  "script",
];

export function actionSpec(type: ActionType): ActionSpec {
  return (
    ACTIONS.find((a) => a.type === type) ??
    ACTIONS.find((a) => a.type === "navigate") ??
    ACTIONS[0]
  );
}

export function newStepId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function createStep(type: ActionType): Step {
  const spec = actionSpec(type);
  const step: Step = { id: newStepId(), type, enabled: true };
  for (const child of spec.children ?? []) step[child] = [];
  if (spec.fields.some((f) => f.key === "selector_type")) {
    step.selector_type = "css";
  }
  const created: Step = { ...step, ...structuredClone(spec.defaults ?? {}) };
  if (type === "switch") {
    created.steps = [
      { ...createStep("case"), equals: "ok" },
      { ...createStep("case"), equals: "*" },
    ];
  }
  return created;
}

/** Deep copy with fresh ids (duplicate block). */
export function cloneStep(step: Step): Step {
  const copy: Step = { ...structuredClone(step), id: newStepId() };
  for (const key of ["then", "else", "steps", "catch", "finally"] as const) {
    const list = copy[key];
    if (Array.isArray(list)) copy[key] = list.map(cloneStep);
  }
  return copy;
}

export function emptyScenario(name: string): Scenario {
  return {
    id: newStepId(),
    name,
    description: "",
    steps: [createStep("navigate")],
    variables: {},
  };
}

export function countSteps(steps: Step[]): number {
  return flattenStepTree(steps).length;
}

/** One-line summary of a step for the list view. */
export function summarize(step: Step): string {
  const pick = (k: string) =>
    typeof step[k] === "string" || typeof step[k] === "number"
      ? String(step[k])
      : "";
  switch (step.type) {
    case "navigate":
    case "new_tab":
    case "http_request":
      return pick("url");
    case "click":
    case "hover":
    case "wait_for_element":
    case "select_option":
    case "upload_file":
      return pick("selector");
    case "type":
      return pick("selector")
        ? `${pick("selector")} ← ${pick("text")}`
        : pick("text");
    case "press_key":
      return pick("key");
    case "wait":
      return step.max_ms
        ? `${pick("ms")}–${pick("max_ms")} ms`
        : `${pick("ms")} ms`;
    case "wait_for_url":
      return pick("contains");
    case "scroll":
      return pick("to") || pick("selector") || `${pick("pixels") || 600}px`;
    case "extract":
      return `${pick("selector")} → {{${pick("save_as")}}}`;
    case "set_variable":
      return `${pick("name")} = ${pick("value")}`;
    case "evaluate":
      return pick("script").split("\n")[0] ?? "";
    case "log":
    case "stop":
      return pick("message");
    case "screenshot":
      return pick("name");
    case "switch_tab":
      return `#${pick("index")}`;
    case "loop":
      return step.over ? `{{${pick("over")}}}` : `× ${pick("times") || "∞"}`;
    case "search_web": {
      const query = pick("query").split("\n")[0] ?? "";
      return `${pick("engine") || "google"}: ${query}`;
    }
    case "browse_site":
      return pick("url");
    case "count_cookies":
      return `${pick("domain") || "*"} → {{${pick("save_as")}}}`;
    case "get_cookies":
      return `${[pick("domain") || "*", pick("name")].filter(Boolean).join(" · ")} → {{${pick("save_as")}}}`;
    case "set_cookies":
      return pick("site") || pick("cookies").slice(0, 40);
    case "delete_cookies":
      return [pick("domain") || "*", pick("name")].filter(Boolean).join(" · ");
    case "wait_for_response":
      return `${pick("url_contains")}${pick("status") ? ` · ${pick("status")}` : ""}`;
    case "wait_for_download":
      return pick("click_selector") || "⤓";
    case "drag_and_drop":
      return `${pick("selector")} → ${pick("target")}`;
    case "clipboard_copy":
      return pick("text") || "selection";
    case "clipboard_paste":
      return `${pick("text") || "{{clipboard}}"}${pick("selector") ? ` → ${pick("selector")}` : ""}`;
    case "rotate_ip":
      return pick("wait_ms") ? `+${pick("wait_ms")} ms` : "";
    case "leak_check":
      return `{{${pick("save_as") || "leak_report"}}}`;
    case "save_account":
      return [pick("site"), pick("login")].filter(Boolean).join(" · ");
    case "temp_mail":
      return `${pick("service") || "mail.tm"} → {{mail.address}}`;
    case "wait_mail":
      return `${[pick("from_contains"), pick("subject_contains")].filter(Boolean).join(" · ") || "✉"} → {{${pick("save_as") || `mail.${pick("extract") === "link" ? "link" : "code"}`}}}`;
    case "transform":
      return `${pick("op")} → {{${pick("save_as")}}}`;
    case "totp_code":
      return `${pick("label") || "2FA"} → {{${pick("save_as")}}}`;
    case "run_scenario":
      return pick("scenario_id");
    case "script":
      return pick("script").split("\n")[0] ?? "";
    case "file_read":
    case "file_pop_line":
      return `${pick("path")} → {{${pick("save_as")}}}`;
    case "file_write":
      return `${pick("append") ? "+ " : ""}${pick("path")}`;
    case "assert":
      return step.condition
        ? `${step.condition.kind}: ${step.condition.selector ?? step.condition.text ?? step.condition.value ?? step.condition.variable ?? step.condition.script ?? ""}`
        : "";
    case "ai_step":
      return pick("instruction").split("\n")[0] ?? "";
    case "switch":
      return typeof step.value === "string" ? step.value : "";
    case "case":
      return typeof step.equals === "string" && step.equals.trim()
        ? step.equals
        : "*";
    case "if":
      return step.condition
        ? `${step.condition.kind}: ${step.condition.selector ?? step.condition.text ?? step.condition.value ?? step.condition.variable ?? step.condition.script ?? ""}`
        : "";
    default:
      return "";
  }
}

/** Parse automation data; malformed tables do not yield partially mapped values. */
export { parseAutomationData } from "./automation-data";

/** The AI provider of the automation, without the key. */
/** An AI server found on this computer (Ollama, LM Studio, Jan...). */
export interface LocalAi {
  name: string;
  base_url: string;
  models: string[];
}

export interface AiSettingsView {
  base_url: string;
  model: string;
  has_key: boolean;
  configured: boolean;
}

/** An element the person clicked in the browser with the element picker. */
export interface PickedElement {
  selector: string;
  text: string;
  /** The visible text alone finds this element. */
  text_unique: boolean;
  tag: string;
  field: boolean;
  url: string;
  /** Page-verified selectors, best first. */
  candidates?: {
    type: "css" | "xpath";
    selector: string;
    score: number;
    note: string;
  }[];
  /** The best selector plus `css=`/`xpath=` fallbacks joined with " || ". */
  bundle?: { selector: string; type: "css" | "xpath" } | null;
}

/**
 * The selector a picked element should be saved with: the best verified
 * selector (CSS or XPath) followed by fallbacks the runner tries when it
 * stops matching. Older pickers only knew a CSS path: that, unless it is
 * brittle and the element's short visible text is unique.
 */
export function pickedSelector(picked: PickedElement): {
  selector: string;
  selector_type: SelectorType;
} {
  if (picked.bundle?.selector) {
    return {
      selector: picked.bundle.selector,
      selector_type: picked.bundle.type,
    };
  }
  const brittle =
    picked.selector.includes(":nth-") ||
    (picked.selector.match(/ > /g)?.length ?? 0) >= 3;
  const text = picked.text.trim();
  if (
    brittle &&
    !picked.field &&
    picked.text_unique &&
    text.length > 0 &&
    text.length <= 40
  ) {
    return { selector: text, selector_type: "text" };
  }
  return { selector: picked.selector, selector_type: "css" };
}

export interface AutomationDiagnostic {
  dom: string | null;
  dom_status: string;
  console: string[];
  console_status: string;
  /** Address of the active tab when the diagnostic was taken. */
  url?: string | null;
}

export const automationApi = {
  listScenarios: () => invoke<Scenario[]>("automation_list_scenarios"),
  getScenario: (id: string) =>
    invoke<Scenario>("automation_get_scenario", { id }),
  saveScenario: (scenario: Scenario) =>
    invoke<Scenario>("automation_save_scenario", { scenario }),
  deleteScenario: (id: string) =>
    invoke<void>("automation_delete_scenario", { id }),
  duplicateScenario: (id: string, name?: string) =>
    invoke<Scenario>("automation_duplicate_scenario", { id, name }),
  importScenarios: (json: string) =>
    invoke<Scenario[]>("automation_import_scenarios", { json }),
  exportScenario: (id: string) =>
    invoke<string>("automation_export_scenario", { id }),
  startRun: (request: RunRequest) =>
    invoke<RunState>("automation_start_run", { request }),
  cancelRun: (runId: string) =>
    invoke<void>("automation_cancel_run", { runId }),
  resumeRun: (runId: string, profileId: string, step: boolean) =>
    invoke<void>("automation_resume_run", { runId, profileId, step }),
  getGlobals: () => invoke<GlobalVar[]>("automation_get_globals"),
  saveGlobals: (globals: GlobalVar[]) =>
    invoke<GlobalVar[]>("automation_save_globals", { globals }),
  listRuns: () => invoke<RunState[]>("automation_list_runs"),
  getRun: (runId: string) => invoke<RunState>("automation_get_run", { runId }),
  clearRuns: () => invoke<void>("automation_clear_runs"),
  getDiagnostic: (runId: string, profileId: string) =>
    invoke<AutomationDiagnostic | null>("automation_get_diagnostic", {
      runId,
      profileId,
    }),
  getPaths: () =>
    invoke<{ scenarios_dir: string; screenshots_dir: string }>(
      "automation_get_paths",
    ),
  openScreenshots: () => invoke<void>("automation_open_screenshots"),
  readScreenshot: (path: string) =>
    invoke<string>("automation_read_screenshot", { path }),
  listSchedules: () => invoke<Schedule[]>("automation_list_schedules"),
  saveSchedule: (schedule: Schedule) =>
    invoke<Schedule>("automation_save_schedule", { schedule }),
  deleteSchedule: (id: string) =>
    invoke<void>("automation_delete_schedule", { id }),
  runScheduleNow: (id: string) =>
    invoke<Schedule>("automation_run_schedule_now", { id }),
  getNotifySettings: () =>
    invoke<NotifySettings>("automation_get_notify_settings"),
  saveNotifySettings: (settings: NotifySettings) =>
    invoke<void>("automation_save_notify_settings", { settings }),
  testNotify: (settings: NotifySettings) =>
    invoke<void>("automation_test_notify", { settings }),
  aiGetSettings: () => invoke<AiSettingsView>("automation_ai_get_settings"),
  /** `apiKey`: undefined keeps the stored key, "" removes it. */
  aiSaveSettings: (baseUrl: string, model: string, apiKey?: string) =>
    invoke<AiSettingsView>("automation_ai_save_settings", {
      baseUrl,
      model,
      apiKey,
    }),
  aiTest: () => invoke<string>("automation_ai_test"),
  aiDetect: () => invoke<LocalAi[]>("automation_ai_detect"),
  aiPrompt: (task: string, current?: string) =>
    invoke<string>("automation_ai_prompt", { task, current }),
  aiParse: (text: string) => invoke<Scenario>("automation_ai_parse", { text }),
  aiGenerate: (task: string, current?: string) =>
    invoke<Scenario>("automation_ai_generate", { task, current }),
  pickElement: (profileId: string, banner?: string) =>
    invoke<PickedElement | null>("automation_pick_element", {
      profileId,
      banner,
    }),
};
