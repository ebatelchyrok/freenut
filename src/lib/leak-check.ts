/**
 * Leak check: one scenario step (`leak_check`, see
 * src-tauri/src/freenut_automation/leak_check.rs) that opens a page in the
 * profile and compares what the page sees with what the profile claims and
 * with the exit IP.
 */
import type { Scenario } from "./automation";

export type LeakStatus = "pass" | "info" | "warn" | "fail";
export type LeakFix = "match_geo" | "relaunch" | "fingerprint" | "block_webrtc";

export interface LeakItem {
  id: string;
  status: LeakStatus;
  params: Record<string, string>;
  fix?: LeakFix | string | null;
}

export interface LeakReport {
  score: number;
  exit_ip?: string | null;
  exit_country?: string | null;
  exit_timezone?: string | null;
  items: LeakItem[];
  checked_at: number;
}

/** The variable the step saves the report to. */
export const LEAK_REPORT_VAR = "leak_report";

export const KNOWN_LEAK_ITEMS = [
  "webdriver",
  "automation_traces",
  "exit_ip",
  "webrtc",
  "webrtc_local",
  "timezone",
  "clock",
  "language",
  "language_list",
  "accept_language",
  "user_agent_header",
  "platform",
  "fonts",
  "webgl",
  "webgl_software",
  "canvas",
  "screen",
  "screen_unusual",
  "cores",
  "plugins",
  "media_devices",
] as const;

/** A one-step scenario the run engine can take inline. */
export function leakCheckScenario(name: string, url?: string): Scenario {
  return {
    id: "freenut-leak-check",
    name,
    steps: [
      {
        id: "leak-check",
        type: "leak_check",
        save_as: LEAK_REPORT_VAR,
        ...(url?.trim() ? { url: url.trim() } : {}),
      },
    ],
    variables: {},
  };
}

const STATUS_ORDER: Record<string, number> = {
  fail: 0,
  warn: 1,
  info: 2,
  pass: 3,
};

/** Problems first, then facts, then passed checks. */
export function sortLeakItems(items: LeakItem[]): LeakItem[] {
  return [...items].sort(
    (a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9),
  );
}

export function parseLeakReport(
  raw: string | undefined | null,
): LeakReport | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<LeakReport>;
    if (typeof value.score !== "number" || !Array.isArray(value.items)) {
      return null;
    }
    return {
      score: value.score,
      exit_ip: value.exit_ip ?? null,
      exit_country: value.exit_country ?? null,
      exit_timezone: value.exit_timezone ?? null,
      checked_at: value.checked_at ?? 0,
      items: value.items
        .filter((item) => item && typeof item.id === "string")
        .map((item) => ({
          id: item.id,
          status: item.status,
          params: item.params ?? {},
          fix: item.fix ?? null,
        })),
    };
  } catch {
    return null;
  }
}

export type ScoreTone = "good" | "ok" | "bad";

export function scoreTone(score: number): ScoreTone {
  if (score >= 90) return "good";
  if (score >= 65) return "ok";
  return "bad";
}

export function countByStatus(report: LeakReport): Record<LeakStatus, number> {
  const counts: Record<LeakStatus, number> = {
    pass: 0,
    info: 0,
    warn: 0,
    fail: 0,
  };
  for (const item of report.items) {
    if (item.status in counts) counts[item.status] += 1;
  }
  return counts;
}

/** Fixes the report asks for, each once, the most useful first. */
export function fixesOf(report: LeakReport): LeakFix[] {
  const order: LeakFix[] = [
    "block_webrtc",
    "match_geo",
    "fingerprint",
    "relaunch",
  ];
  const wanted = new Set(
    report.items
      .filter((item) => item.status === "fail" || item.status === "warn")
      .map((item) => item.fix)
      .filter(Boolean) as string[],
  );
  return order.filter((fix) => wanted.has(fix));
}

// The last score of each profile, for the table badge and smart tags.

export interface StoredLeakScore {
  score: number;
  at: number;
  fails: number;
  warns: number;
}

const STORAGE_KEY = "freenut.leakScores";
export const LEAK_SCORES_EVENT = "freenut-leak-scores-changed";

export function loadLeakScores(): Record<string, StoredLeakScore> {
  try {
    if (typeof window === "undefined") return {};
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

export function saveLeakScore(profileId: string, report: LeakReport): void {
  try {
    if (typeof window === "undefined") return;
    const all = loadLeakScores();
    const counts = countByStatus(report);
    all[profileId] = {
      score: report.score,
      at: report.checked_at || Math.floor(Date.now() / 1000),
      fails: counts.fail,
      warns: counts.warn,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(LEAK_SCORES_EVENT));
    }
  } catch {
    // Storage full or off: the score is only a hint.
  }
}
