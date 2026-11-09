/**
 * Accounts manager: logins, passwords, 2FA keys, e-mails and cookies of
 * the sites the profiles work with. Mirrors `src-tauri/src/accounts.rs`.
 */
import { invoke } from "@tauri-apps/api/core";
import type { Persona } from "./account-generators";

export interface Account {
  id: string;
  label: string;
  site: string;
  login: string;
  password: string;
  email: string;
  email_password: string;
  phone: string;
  /** Base32 secret or otpauth:// link. */
  totp: string;
  /** Recovery phrase or backup codes: encrypted, never in the list. */
  seed: string;
  /** JSON or Netscape cookies for the linked profiles. */
  cookies: string;
  notes: string;
  tags: string[];
  status: string;
  profile_ids: string[];
  in_extension: boolean;
  created_at: number;
  updated_at: number;
}

/** The list view: no passwords, keys or cookies. */
export interface AccountView {
  id: string;
  label: string;
  site: string;
  login: string;
  email: string;
  phone: string;
  notes: string;
  tags: string[];
  status: string;
  profile_ids: string[];
  in_extension: boolean;
  has_password: boolean;
  has_email_password: boolean;
  has_totp: boolean;
  has_seed: boolean;
  has_cookies: boolean;
  created_at: number;
  updated_at: number;
}

export interface AccountCode {
  id: string;
  code: string;
  valid_until: number;
  period: number;
}

export interface ImportResult {
  added: number;
  updated: number;
  skipped: number;
  errors: string[];
}

export interface CookieApplyResult {
  profile_id: string;
  written: number;
  error: string | null;
}

export type LinkMode = "all" | "pair" | "unlink";

export const IMPORT_FIELDS = [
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
] as const;

/** Spellings sellers use in their format lines, like the backend. */
const FIELD_ALIASES: Record<string, string> = {
  pass: "password",
  pwd: "password",
  pw: "password",
  mail: "email",
  "e-mail": "email",
  mail_password: "email_password",
  mailpass: "email_password",
  emailpass: "email_password",
  email_pass: "email_password",
  mail_pass: "email_password",
  "2fa": "totp",
  otp: "totp",
  mfa: "totp",
  secret: "totp",
  mnemonic: "seed",
  seed_phrase: "seed",
  seedphrase: "seed",
  recovery_phrase: "seed",
  backup_codes: "seed",
  cookie: "cookies",
  ua: "user_agent",
  useragent: "user_agent",
  "user-agent": "user_agent",
  access_token: "token",
  url: "site",
  domain: "site",
  note: "notes",
  comment: "notes",
  "-": "skip",
  _: "skip",
  x: "skip",
  ignore: "skip",
};

export const FORMAT_PRESETS = [
  "login:password",
  "login:password:totp",
  "email:password",
  "login:password:email:email_password",
  "login:password:email:email_password:totp",
  "login:password:cookies",
  "login:password:totp:email:email_password:cookies:token",
  "login:password:user_agent:cookies",
  "site:login:password",
];

export const STATUS_PRESETS = ["new", "active", "warming", "check", "banned"];

export function emptyAccount(): Account {
  return {
    id: "",
    label: "",
    site: "",
    login: "",
    password: "",
    email: "",
    email_password: "",
    phone: "",
    totp: "",
    seed: "",
    cookies: "",
    notes: "",
    tags: [],
    status: "",
    profile_ids: [],
    in_extension: true,
    created_at: 0,
    updated_at: 0,
  };
}

/** Field names of a format string ("login:password:totp"). */
export function formatFields(format: string): string[] {
  return format
    .split(/[:,;| ]/)
    .map((f) => f.trim().toLowerCase())
    .filter(Boolean)
    .map((f) => FIELD_ALIASES[f] ?? f);
}

/** Index just past the bracket closing the JSON value that starts `s`. */
function jsonEnd(s: string): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") {
      depth--;
      if (depth < 0) return -1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/**
 * Split one account line like the backend: the last of `count` fields
 * takes the rest of the line, and a field that starts with "[" or "{"
 * (cookies JSON) stays whole wherever it stands.
 */
export function splitImportLine(
  line: string,
  sep: string,
  count = Number.POSITIVE_INFINITY,
): string[] {
  if (count <= 1 || !sep) return [line];
  const parts: string[] = [];
  let rest = line;
  while (parts.length + 1 < count) {
    const field = rest.trimStart();
    if (field.startsWith("[") || field.startsWith("{")) {
      const end = jsonEnd(field);
      if (end > 0) {
        const after = field.slice(end).trimStart();
        if (after === "") break;
        if (after.startsWith(sep)) {
          parts.push(field.slice(0, end));
          rest = after.slice(sep.length);
          continue;
        }
      }
    }
    const at = rest.indexOf(sep);
    if (at === -1) break;
    parts.push(rest.slice(0, at));
    rest = rest.slice(at + sep.length);
  }
  parts.push(rest);
  return parts;
}

/**
 * The separator the backend would detect: the first of tab, ";", "|", ":"
 * and "," that splits every line into enough fields.
 */
export function detectSeparator(text: string, fieldCount = 2): string {
  const sample = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .slice(0, 20);
  if (sample.length === 0) return ":";
  const needed = Math.max(1, fieldCount - 1);
  let best = { sep: ":", fits: 0 };
  for (const candidate of ["\t", ";", "|", ":", ","]) {
    // Separators inside cookies JSON don't count.
    const fits = sample.filter(
      (l) => splitImportLine(l, candidate).length - 1 >= needed,
    ).length;
    if (fits === sample.length) return candidate;
    if (fits > best.fits) best = { sep: candidate, fits };
  }
  return best.sep;
}

/** Preview of how the first lines split into fields (like the backend). */
export function previewImport(
  text: string,
  format: string,
  separator: string,
  limit = 3,
): Record<string, string>[] {
  const fields = formatFields(format);
  if (fields.length === 0) return [];
  const sep =
    separator === "" || separator === "auto"
      ? detectSeparator(text, fields.length)
      : separator === "tab"
        ? "\t"
        : separator;
  const rows = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  return rows.slice(0, limit).map((line) => {
    const parts = splitImportLine(line, sep, fields.length);
    const row: Record<string, string> = {};
    fields.forEach((f, i) => {
      if (f === "skip" || parts[i] === undefined) return;
      const value = parts[i].trim();
      // Several columns may land in the notes.
      row[f] = row[f] && value ? `${row[f]} · ${value}` : row[f] || value;
    });
    return row;
  });
}

const COMMON_TLDS = new Set(
  "com net org ru io co de uk fr es it pl br in us ua by kz tr jp cn info biz me tv app dev xyz online site shop store ai gg nl se ch at be ca au".split(
    " ",
  ),
);

function looksLikeTotp(value: string): boolean {
  const v = value.replace(/\s+/g, "");
  return (
    /^otpauth:\/\//i.test(v) ||
    /^[A-Z2-7]{16,}=*$/.test(v) ||
    /^[a-z2-7]{16,}=*$/.test(v)
  );
}

function looksLikeEmail(value: string): boolean {
  return /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(value);
}

function looksLikePhone(value: string): boolean {
  const digits = value.replace(/\D/g, "").length;
  return /^\+?[\d\s().-]+$/.test(value) && digits >= 10 && digits <= 15;
}

function looksLikeSite(value: string): boolean {
  if (/^https?:\/\//i.test(value)) return true;
  const match = /^(?:www\.)?(?:[a-z0-9-]+\.)+([a-z]{2,})\/?$/i.exec(value);
  return !!match && COMMON_TLDS.has(match[1].toLowerCase());
}

function looksLikeUserAgent(value: string): boolean {
  return /^Mozilla\/\d/.test(value);
}

function looksLikeToken(value: string): boolean {
  return /^EAA[A-Za-z0-9]{20,}$/.test(value);
}

/** A line split for guessing; cookies JSON stays one part. */
function splitForGuess(line: string, sep: string): string[] {
  return splitImportLine(line, sep).map((p) => p.trim());
}

export interface ImportGuess {
  /** Field order, like "login:password:totp". */
  format: string;
  /** Separator as the import dialog names it (":", ";", "|", ",", "tab"). */
  separator: string;
}

/** 12 to 24 lowercase words: a wallet's recovery phrase. */
function looksLikeSeed(value: string): boolean {
  const words = value.trim().split(/\s+/);
  return (
    words.length >= 12 &&
    words.length <= 24 &&
    words.every((word) => /^[a-z]+$/.test(word))
  );
}

/**
 * Guess the field order and separator of pasted account lines: 2FA keys,
 * e-mails, phones, sites and cookies are recognized by their look, the
 * first other column is the login and the next one its password.
 */
export function guessImport(text: string, separator = ""): ImportGuess | null {
  const rows = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .slice(0, 50);
  if (rows.length === 0) return null;
  const fixed =
    separator && separator !== "auto"
      ? [separator === "tab" ? "\t" : separator]
      : ["\t", ";", "|", ":", ","];
  let best: { sep: string; count: number; covered: number } | null = null;
  for (const sep of fixed) {
    const counts = new Map<number, number>();
    for (const row of rows) {
      const n = splitForGuess(row, sep).length;
      if (n >= 2) counts.set(n, (counts.get(n) ?? 0) + 1);
    }
    if (counts.size === 0) continue;
    const [count, covered] = [...counts.entries()].sort(
      (a, b) => b[1] - a[1] || a[0] - b[0],
    )[0];
    // The most lines split alike wins; on a tie, the separator that gives
    // more columns (a User-Agent's ";" doesn't beat the "|" between fields).
    if (
      !best ||
      covered > best.covered ||
      (covered === best.covered && count > best.count)
    )
      best = { sep, count, covered };
  }
  if (!best || best.count > 12) return null;
  const { sep, count } = best;
  const split = rows
    .map((r) => splitForGuess(r, sep))
    .filter((parts) => parts.length === count);
  const share = (i: number, test: (v: string) => boolean) => {
    const values = split.map((parts) => parts[i]).filter(Boolean);
    return values.length > 0 ? values.filter(test).length / values.length : 0;
  };
  const fields: string[] = [];
  const has = (f: string) => fields.includes(f);
  for (let i = 0; i < count; i++) {
    let field: string;
    if (share(i, looksLikeSeed) >= 0.6 && !has("seed")) field = "seed";
    else if (share(i, looksLikeTotp) >= 0.6 && !has("totp")) field = "totp";
    else if (share(i, (v) => /^[[{]/.test(v)) >= 0.6 && !has("cookies"))
      field = "cookies";
    else if (share(i, looksLikeUserAgent) >= 0.6 && !has("user_agent"))
      field = "user_agent";
    else if (share(i, looksLikeToken) >= 0.6 && !has("token")) field = "token";
    else if (share(i, looksLikeEmail) >= 0.6)
      field = !has("login") ? "login" : !has("email") ? "email" : "skip";
    else if (share(i, looksLikePhone) >= 0.6)
      field = !has("login") ? "login" : !has("phone") ? "phone" : "skip";
    else if (
      !has("site") &&
      !has("login") &&
      count >= 3 &&
      share(i, looksLikeSite) >= 0.6
    )
      field = "site";
    else if (!has("login")) field = "login";
    else if (!has("password")) field = "password";
    else if (has("email") && !has("email_password")) field = "email_password";
    // Extra columns are kept: the backend adds each one to the notes.
    else field = "notes";
    fields.push(field);
  }
  return {
    format: fields.join(":"),
    separator: sep === "\t" ? "tab" : sep,
  };
}

/** Count of lines an import would read. */
export function importLineCount(text: string): number {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#")).length;
}

/** "https://www.facebook.com/login" → "facebook.com". */
export function siteHost(site: string): string {
  const s = site.trim().toLowerCase();
  if (!s) return "";
  const noScheme = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  return (noScheme.split(/[/?#]/)[0] ?? "").replace(/^www\./, "");
}

/** What FreeNut does with a login typed into a profile's browser. */
export type CaptureMode = "auto" | "ask" | "off";
export const CAPTURE_MODES: CaptureMode[] = ["auto", "ask", "off"];

export interface AccountsSettings {
  capture: CaptureMode;
}

/** Sent by the app when the extension saved a login typed in a browser. */
export interface AccountCapturedEvent {
  profile_id: string;
  status: "created" | "updated";
  site: string;
  login: string;
  id: string;
}

export const CAPTURED_TAG = "captured";

export const accountsApi = {
  list: () => invoke<AccountView[]>("accounts_list"),
  getSettings: () => invoke<AccountsSettings>("accounts_get_settings"),
  setSettings: (settings: AccountsSettings) =>
    invoke<void>("accounts_set_settings", { settings }),
  get: (id: string) => invoke<Account>("accounts_get", { id }),
  save: (account: Account) => invoke<AccountView>("accounts_save", { account }),
  delete: (ids: string[]) => invoke<void>("accounts_delete", { ids }),
  link: (accountIds: string[], profileIds: string[], mode: LinkMode) =>
    invoke<void>("accounts_link", { accountIds, profileIds, mode }),
  import: (options: {
    text: string;
    format: string;
    separator?: string;
    site?: string;
    tags?: string[];
    profileIds?: string[];
    updateExisting?: boolean;
  }) => invoke<ImportResult>("accounts_import", options),
  export: (ids: string[], format: string, separator?: string) =>
    invoke<string>("accounts_export", { ids, format, separator }),
  codes: () => invoke<AccountCode[]>("accounts_totp_codes"),
  applyCookies: (id: string) =>
    invoke<CookieApplyResult[]>("accounts_apply_cookies", { id }),
  totpPreview: (key: string) =>
    invoke<{ code: string; valid_until: number; period: number }>(
      "generate_totp_code",
      { key },
    ),
  /** A made-up person (name, birthday, city) with names of `locale`. */
  persona: (locale: string) => invoke<Persona>("accounts_persona", { locale }),
};
