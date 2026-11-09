/**
 * E-mail choices of the account editor: a temp mailbox, an iCloud Hide My
 * Email address or a plus alias made on the spot, or a free address of the
 * mail hub. Pure helpers; the editor makes the calls.
 */
import type {
  MailAliasView,
  MailCreateRequest,
  MailService,
  MailSourceView,
} from "./mail";

export type EmailMethod =
  | { kind: "hme"; sourceId: string; title: string }
  | { kind: "plus"; sourceId: string; title: string }
  | { kind: "temp"; service: string; title: string };

/** The account fields an address request is labelled from. */
export interface EmailAccount {
  label: string;
  site: string;
  login: string;
  profile_ids: string[];
}

export const EMAIL_METHOD_KEY = "freenut.accounts.emailMethod";

function isAddress(text: string): boolean {
  return /^[^\s@]+@[^\s@]+$/.test(text);
}

/** The address plus aliases of `source` are made from, "" if none. */
export function plusBase(source: MailSourceView): string {
  for (const candidate of [source.address, source.imap_user]) {
    const value = candidate.trim();
    if (isAddress(value)) return value;
  }
  return "";
}

/** iCloud first (the most private), then plus aliases, then temp mail. */
export function emailMethods(
  sources: readonly MailSourceView[],
  services: readonly MailService[],
): EmailMethod[] {
  const methods: EmailMethod[] = [];
  for (const source of sources) {
    if (source.has_icloud_cookies) {
      const title = source.name.trim() || source.address.trim() || "iCloud";
      methods.push({ kind: "hme", sourceId: source.id, title });
    }
  }
  for (const source of sources) {
    const base = plusBase(source);
    if (base) {
      const title = base.replace("@", "+…@");
      methods.push({ kind: "plus", sourceId: source.id, title });
    }
  }
  for (const service of services) {
    const title = service.name.trim() || service.id;
    methods.push({ kind: "temp", service: service.id, title });
  }
  return methods;
}

export function methodKey(method: EmailMethod): string {
  return method.kind === "temp"
    ? `temp:${method.service}`
    : `${method.kind}:${method.sourceId}`;
}

/** The remembered method if it still exists, else the first one. */
export function preferredMethod(
  methods: readonly EmailMethod[],
  rememberedKey: string,
): EmailMethod | undefined {
  return methods.find((m) => methodKey(m) === rememberedKey) ?? methods[0];
}

export function normalizeMethodKey(raw: unknown): string {
  return typeof raw === "string" ? raw : "";
}

function hostOf(site: string): string {
  const value = site.trim().toLowerCase();
  if (!value) return "";
  try {
    const url = new URL(value.includes("://") ? value : `https://${value}`);
    return url.hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** A mailbox name hint from the login: its latin letters and digits. */
export function mailboxHint(login: string): string {
  const name = login.trim().split("@")[0] ?? "";
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 12);
}

/** What to ask the mail hub for: one address, labelled after the account. */
export function emailRequest(
  method: EmailMethod,
  account: EmailAccount,
): MailCreateRequest {
  const site = hostOf(account.site);
  const note = site ? `FreeNut · ${site}` : "FreeNut";
  const common = { note, profile_ids: [...account.profile_ids], count: 1 };
  if (method.kind === "hme") {
    const label = account.label.trim() || site || "FreeNut";
    return { kind: "hme", source_id: method.sourceId, label, ...common };
  }
  if (method.kind === "plus") {
    // An empty label makes the backend pick a random tag.
    return { kind: "plus", source_id: method.sourceId, label: "", ...common };
  }
  const label = mailboxHint(account.login);
  return { kind: "temp", service: method.service, label, ...common };
}

/** The hub's alias for `email`, compared without case. */
export function findAlias(
  email: string,
  aliases: readonly MailAliasView[],
): MailAliasView | undefined {
  const wanted = email.trim().toLowerCase();
  if (!isAddress(wanted)) return undefined;
  return aliases.find((a) => a.address.trim().toLowerCase() === wanted);
}

/** Active addresses of the hub no account uses yet, newest first. */
export function freeAliases(
  aliases: readonly MailAliasView[],
  usedEmails: Iterable<string>,
  limit = 6,
): MailAliasView[] {
  const used = new Set<string>();
  for (const email of usedEmails) {
    const value = email.trim().toLowerCase();
    if (value) used.add(value);
  }
  return aliases
    .filter(
      (a) =>
        a.active &&
        isAddress(a.address.trim()) &&
        !used.has(a.address.trim().toLowerCase()),
    )
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, limit);
}
