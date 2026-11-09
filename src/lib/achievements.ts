/**
 * The FreeNut Club: playful badges earned from what the person already does
 * in the app. Everything is computed and kept locally; nothing is reported.
 */

export interface ClubStats {
  profiles: number;
  folders: number;
  tags: number;
  proxies: number;
  accounts: number;
  scenarios: number;
  successfulRuns: number;
  running: number;
  funTheme: boolean;
  nightOwl: boolean;
}

export type ClubMetric = keyof ClubStats;

export interface Achievement {
  id: string;
  emoji: string;
  metric: ClubMetric;
  goal: number;
}

export const ACHIEVEMENTS: readonly Achievement[] = [
  { id: "firstAcorn", emoji: "🌰", metric: "profiles", goal: 1 },
  { id: "squirrelFarm", emoji: "🐿️", metric: "profiles", goal: 10 },
  { id: "oakGrove", emoji: "🌳", metric: "profiles", goal: 100 },
  { id: "tidyHollow", emoji: "🗂️", metric: "folders", goal: 3 },
  { id: "tagMaster", emoji: "🏷️", metric: "tags", goal: 5 },
  { id: "proxyJuggler", emoji: "🛰️", metric: "proxies", goal: 5 },
  { id: "keyKeeper", emoji: "🔑", metric: "accounts", goal: 10 },
  { id: "accountFarm", emoji: "🧺", metric: "accounts", goal: 100 },
  { id: "puppetMaster", emoji: "🎭", metric: "scenarios", goal: 1 },
  { id: "conveyor", emoji: "🏭", metric: "successfulRuns", goal: 25 },
  { id: "manyHands", emoji: "🐙", metric: "running", goal: 5 },
  { id: "nightShift", emoji: "🌙", metric: "nightOwl", goal: 1 },
  { id: "stylish", emoji: "🎨", metric: "funTheme", goal: 1 },
];

/** Ranks by the number of badges; the last one whose `from` is reached. */
export const CLUB_RANKS: readonly {
  id: string;
  emoji: string;
  from: number;
}[] = [
  { id: "sprout", emoji: "🌱", from: 0 },
  { id: "squirrel", emoji: "🐿️", from: 3 },
  { id: "forester", emoji: "🌲", from: 7 },
  { id: "legend", emoji: "👑", from: 11 },
];

export const CLUB_STORAGE_KEY = "freenut.club.v1";

/** Badge id → when it was earned (ISO time). Badges are never taken back. */
export type UnlockRecord = Record<string, string>;

export function metricValue(
  stats: Partial<ClubStats>,
  metric: ClubMetric,
): number | undefined {
  const value = stats[metric];
  if (value === undefined) return undefined;
  if (typeof value === "boolean") return value ? 1 : 0;
  return Number.isFinite(value) ? value : 0;
}

export function achievementProgress(
  achievement: Achievement,
  stats: Partial<ClubStats>,
): { current: number; goal: number; done: boolean } {
  const value = metricValue(stats, achievement.metric) ?? 0;
  return {
    current: Math.min(value, achievement.goal),
    goal: achievement.goal,
    done: value >= achievement.goal,
  };
}

/**
 * Add the badges `stats` now earn to `record`. Metrics missing from `stats`
 * are not judged, so a partial view (only the profile list) never hides a
 * badge earned elsewhere.
 */
export function evaluateAchievements(
  stats: Partial<ClubStats>,
  record: UnlockRecord,
  now: Date = new Date(),
): { record: UnlockRecord; unlocked: Achievement[] } {
  const next: UnlockRecord = { ...record };
  const unlocked: Achievement[] = [];
  for (const achievement of ACHIEVEMENTS) {
    if (next[achievement.id]) continue;
    const value = metricValue(stats, achievement.metric);
    if (value === undefined || value < achievement.goal) continue;
    next[achievement.id] = now.toISOString();
    unlocked.push(achievement);
  }
  return { record: next, unlocked };
}

export function clubRank(record: UnlockRecord) {
  const count = ACHIEVEMENTS.filter((a) => record[a.id]).length;
  let rank = CLUB_RANKS[0];
  for (const candidate of CLUB_RANKS) {
    if (count >= candidate.from) rank = candidate;
  }
  const next = CLUB_RANKS.find((candidate) => candidate.from > count) ?? null;
  return { rank, count, total: ACHIEVEMENTS.length, next };
}

/** Between 2 and 5 in the morning: the night shift of every farmer. */
export function isNightOwlHour(date: Date): boolean {
  const hour = date.getHours();
  return hour >= 2 && hour < 5;
}

interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function loadUnlockRecord(
  storage: KeyValueStorage | undefined,
): UnlockRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(CLUB_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const known = new Set(ACHIEVEMENTS.map((a) => a.id));
    const record: UnlockRecord = {};
    for (const [id, at] of Object.entries(parsed as Record<string, unknown>)) {
      if (known.has(id) && typeof at === "string") record[id] = at;
    }
    return record;
  } catch {
    return null;
  }
}

export function saveUnlockRecord(
  storage: KeyValueStorage | undefined,
  record: UnlockRecord,
): void {
  try {
    storage?.setItem(CLUB_STORAGE_KEY, JSON.stringify(record));
  } catch {
    // A full or blocked storage only costs the badge history.
  }
}

/** Distinct tags across profiles, ignoring case and surrounding spaces. */
export function countDistinctTags(
  profiles: readonly { tags?: readonly string[] | null }[],
): number {
  const seen = new Set<string>();
  for (const profile of profiles) {
    for (const tag of profile.tags ?? []) {
      const key = tag.trim().toLocaleLowerCase();
      if (key) seen.add(key);
    }
  }
  return seen.size;
}
