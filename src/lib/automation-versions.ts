import type { Step } from "./automation";

/**
 * Local history of saved scenario versions, so a bad edit can be rolled back
 * after it was saved. Stored per scenario in localStorage, newest first.
 */

export interface ScenarioVersion {
  /** Save time, ms since epoch. */
  at: number;
  name: string;
  steps: Step[];
}

export const VERSION_LIMIT = 30;

const keyFor = (scenarioId: string) =>
  `freenut.automation.versions.${scenarioId}`;

function storage(): Storage | null {
  return typeof window === "undefined" ? null : window.localStorage;
}

export function loadVersions(scenarioId: string): ScenarioVersion[] {
  const store = storage();
  if (!store) return [];
  try {
    const parsed: unknown = JSON.parse(
      store.getItem(keyFor(scenarioId)) ?? "[]",
    );
    return Array.isArray(parsed) ? (parsed as ScenarioVersion[]) : [];
  } catch {
    return [];
  }
}

/**
 * Adds a version unless its steps equal the newest one. Returns the list as
 * stored, newest first, at most `VERSION_LIMIT` long.
 */
export function pushVersion(
  scenarioId: string,
  name: string,
  steps: Step[],
  now = Date.now(),
): ScenarioVersion[] {
  const list = loadVersions(scenarioId);
  const newest = list[0];
  if (newest && JSON.stringify(newest.steps) === JSON.stringify(steps)) {
    return list;
  }
  const next = [
    { at: now, name, steps: structuredClone(steps) },
    ...list,
  ].slice(0, VERSION_LIMIT);
  try {
    storage()?.setItem(keyFor(scenarioId), JSON.stringify(next));
  } catch {
    // Storage full or blocked: keep the in-memory list for this session.
  }
  return next;
}

/** Versions of a scenario that was just opened or saved; seeds the list. */
export function trackVersion(
  scenario: { id: string; name: string; steps: Step[] } | null | undefined,
): ScenarioVersion[] {
  if (!scenario?.id) return [];
  return scenario.steps.length > 0
    ? pushVersion(scenario.id, scenario.name, scenario.steps)
    : loadVersions(scenario.id);
}
