/**
 * Smart tags: labels FreeNut puts on a profile by itself, from what it knows
 * (proxy, linked accounts, age, fingerprint options, the last leak check).
 * They are never stored; the table shows them next to the user's tags and the
 * search finds them with `smart:<id>`.
 */

export const SMART_TAG_IDS = [
  "noproxy",
  "accounts",
  "2fa",
  "banned",
  "new",
  "cold",
  "randomfp",
  "crossos",
  "leakok",
  "leakwarn",
  "leakbad",
] as const;

export type SmartTagId = (typeof SMART_TAG_IDS)[number];
export type SmartTone = "good" | "warn" | "bad" | "info";

export interface SmartTag {
  id: SmartTagId;
  tone: SmartTone;
  params: Record<string, string | number>;
}

export interface SmartAccount {
  site: string;
  has_totp: boolean;
  status: string;
}

export interface SmartProfile {
  id: string;
  browser?: string;
  proxy_id?: string | null;
  vpn_id?: string | null;
  created_at?: number | null;
  last_launch?: number | null;
  ephemeral?: boolean;
  camoufox_config?: {
    os?: string | null;
    randomize_fingerprint_on_launch?: boolean | null;
  } | null;
  wayfern_config?: {
    os?: string | null;
    randomize_fingerprint_on_launch?: boolean | null;
  } | null;
  /** Walnut has no `os`: its device is always the host's. */
  walnut_config?: {
    randomize_fingerprint_on_launch?: boolean | null;
  } | null;
}

export interface StoredScore {
  score: number;
  at: number;
}

export interface SmartTagContext {
  accountsByProfile: ReadonlyMap<string, readonly SmartAccount[]>;
  leakScores: Readonly<Record<string, StoredScore>>;
  /** "windows", "macos" or "linux". */
  hostOs?: string | null;
  /** Epoch ms. Defaults to the wall clock. */
  now?: number;
}

const DAY_MS = 86_400_000;
export const NEW_PROFILE_DAYS = 3;
export const COLD_PROFILE_DAYS = 30;

export function indexAccountsByProfile(
  accounts: readonly (SmartAccount & { profile_ids: readonly string[] })[],
): Map<string, SmartAccount[]> {
  const out = new Map<string, SmartAccount[]>();
  for (const account of accounts) {
    for (const id of account.profile_ids) {
      const list = out.get(id);
      if (list) list.push(account);
      else out.set(id, [account]);
    }
  }
  return out;
}

const OS_LABEL: Record<string, string> = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
};

export function osLabel(os: string | null | undefined): string {
  if (!os) return "";
  return OS_LABEL[os] ?? os;
}

function siteName(site: string): string {
  return site
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .split("/")[0];
}

export function smartTagsFor(
  profile: SmartProfile,
  ctx: SmartTagContext,
): SmartTag[] {
  const now = ctx.now ?? Date.now();
  const tags: SmartTag[] = [];
  const accounts = ctx.accountsByProfile.get(profile.id) ?? [];
  const config:
    | {
        os?: string | null;
        randomize_fingerprint_on_launch?: boolean | null;
      }
    | null
    | undefined =
    profile.browser === "camoufox"
      ? profile.camoufox_config
      : profile.browser === "walnut"
        ? profile.walnut_config
        : (profile.wayfern_config ?? profile.camoufox_config);

  if (!profile.proxy_id && !profile.vpn_id) {
    tags.push({ id: "noproxy", tone: "warn", params: {} });
  }
  if (accounts.length > 0) {
    const sites = [
      ...new Set(accounts.map((a) => siteName(a.site)).filter(Boolean)),
    ];
    tags.push({
      id: "accounts",
      tone: "info",
      params: { count: accounts.length, sites: sites.slice(0, 5).join(", ") },
    });
    if (accounts.some((a) => a.status === "banned")) {
      tags.push({ id: "banned", tone: "bad", params: {} });
    }
    if (accounts.some((a) => a.has_totp)) {
      tags.push({ id: "2fa", tone: "good", params: {} });
    }
  }

  const leak = ctx.leakScores[profile.id];
  if (leak && typeof leak.score === "number") {
    const id: SmartTagId =
      leak.score >= 90 ? "leakok" : leak.score >= 65 ? "leakwarn" : "leakbad";
    tags.push({
      id,
      tone: id === "leakok" ? "good" : id === "leakwarn" ? "warn" : "bad",
      params: { score: leak.score },
    });
  }

  if (config?.randomize_fingerprint_on_launch) {
    tags.push({
      id: "randomfp",
      tone: accounts.length > 0 ? "warn" : "info",
      params: {},
    });
  }
  const os = config?.os ?? null;
  if (os && ctx.hostOs && os !== ctx.hostOs) {
    tags.push({
      id: "crossos",
      tone: "info",
      params: { os: osLabel(os), host: osLabel(ctx.hostOs) },
    });
  }

  const created = profile.created_at ? profile.created_at * 1000 : null;
  const launched = profile.last_launch ? profile.last_launch * 1000 : null;
  if (!profile.ephemeral) {
    if (created && now - created < NEW_PROFILE_DAYS * DAY_MS) {
      tags.push({ id: "new", tone: "info", params: {} });
    } else if (
      (launched && now - launched > COLD_PROFILE_DAYS * DAY_MS) ||
      (!launched && created && now - created > COLD_PROFILE_DAYS * DAY_MS)
    ) {
      const since = launched ?? created ?? now;
      tags.push({
        id: "cold",
        tone: "info",
        params: { days: Math.floor((now - since) / DAY_MS) },
      });
    }
  }
  return tags;
}

/** Smart tags of many profiles, by profile id, for the table and search. */
export function smartTagsIndex(
  profiles: readonly SmartProfile[],
  ctx: SmartTagContext,
): Map<string, SmartTag[]> {
  const out = new Map<string, SmartTag[]>();
  for (const profile of profiles) {
    out.set(profile.id, smartTagsFor(profile, ctx));
  }
  return out;
}

/** The ids alone, which is what `smart:` searches. */
export function smartTagIds(
  index: ReadonlyMap<string, readonly SmartTag[]>,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [id, tags] of index) {
    out.set(
      id,
      tags.map((tag) => tag.id),
    );
  }
  return out;
}

/** A stable hue for a user tag, so the same tag has the same color. */
export function tagHue(tag: string): number {
  let hash = 0x811c9dc5;
  const text = tag.trim().toLowerCase();
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  // 24 well-spread steps read better than 360 near-identical ones.
  return (hash % 24) * 15;
}
