/**
 * Which CPU core counts, memory and screens a real computer with a given GPU
 * has.
 *
 * Real-device catalogs give the share of every GPU, every screen and every
 * cores+memory pair on their own. Drawn one by one they pair an Apple M1 with
 * 4 cores or an Iris Xe with 2: machines that don't exist, and a page that
 * reads WebGL and navigator.hardwareConcurrency sees it at once.
 *
 * The rules follow vendor specifications (Apple chip core counts, the
 * processors each Intel iGPU ships in, Iris Xe needing dual-channel memory)
 * and only reject what can't or almost never happens. GPUs the rules don't
 * know pass. The core rules are mirrored in
 * src-tauri/src/device_plausibility.rs; keep the two in step.
 */

export interface GpuRule {
  /** Logical cores a machine with this GPU reports. */
  minCores?: number;
  maxCores?: number;
  /** When set, the only core counts that exist (Apple chips). */
  exactCores?: readonly number[];
  /** Smallest memory, GB, such machines ship with. */
  minMemory?: number;
  /** Widest screen, CSS px, the GPU drives. */
  maxScreenWidth?: number;
}

export interface DeviceClaim {
  renderer?: string | null;
  cores?: number | null;
  memory?: number | null;
  screenWidth?: number | null;
}

export type DeviceProblem =
  | { kind: "cores"; expected: string; suggested: number }
  | { kind: "memory"; min: number }
  | { kind: "screen"; max: number };

/** CPU cores of every Apple silicon chip (all cores, as macOS reports). */
export const APPLE_CORES: Readonly<Record<string, readonly number[]>> = {
  m1: [8],
  "m1 pro": [8, 10],
  "m1 max": [10],
  "m1 ultra": [20],
  m2: [8],
  "m2 pro": [10, 12],
  "m2 max": [12],
  "m2 ultra": [24],
  m3: [8],
  "m3 pro": [11, 12],
  "m3 max": [14, 16],
  "m3 ultra": [28, 32],
  m4: [8, 10],
  "m4 pro": [12, 14],
  "m4 max": [14, 16],
};

const SOFTWARE = /swiftshader|llvmpipe|softpipe|basic render/;
const DISCRETE_TOP = /rtx \d{1,2}[89]0\b|titan|rx \d[89]00\b|rx 9070\b/;
const DISCRETE_MODERN =
  /rtx \d{4}\b|rtx a\d{3,4}\b|rx [5-9]\d{3}\b|arc [ab]\d{3}\b/;
const DISCRETE_OTHER =
  /geforce|quadro|nvidia|radeon (?:rx|pro|r\d)|firepro|radeon hd \d/;

/** Lower case, without the (R) and (TM) marks and runs of spaces. */
export function normalizeRenderer(renderer: string): string {
  return renderer
    .toLowerCase()
    .replace(/\((?:r|tm)\)|®|™/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** What a machine with this WebGL renderer can report, or null if unknown. */
export function gpuRule(renderer: string | null | undefined): GpuRule | null {
  if (!renderer) return null;
  const r = normalizeRenderer(renderer);
  if (SOFTWARE.test(r)) return null;

  const apple = /\bapple m(\d+)(?: (pro|max|ultra))?\b/.exec(r);
  if (apple) {
    const chip = apple[2] ? `m${apple[1]} ${apple[2]}` : `m${apple[1]}`;
    const exact = APPLE_CORES[chip];
    // Every Apple silicon Mac has at least 8 cores and 8 GB.
    if (!exact) return { minCores: 8, minMemory: 8 };
    return {
      exactCores: exact,
      minCores: exact[0],
      maxCores: exact[exact.length - 1],
      minMemory: 8,
    };
  }

  if (DISCRETE_TOP.test(r)) return { minCores: 6, minMemory: 8 };
  if (DISCRETE_MODERN.test(r)) return { minCores: 4, minMemory: 4 };
  if (DISCRETE_OTHER.test(r)) return null;

  // Iris Xe ships only in Core i5/i7/i9 (8 to 20 threads) and needs
  // dual-channel memory; with one stick Windows calls it "UHD Graphics".
  if (/iris xe|\bxe graphics/.test(r)) {
    return { minCores: 8, maxCores: 20, minMemory: 8 };
  }
  // Integrated Arc: Core Ultra, up to 22 threads.
  if (/\barc\b/.test(r)) return { maxCores: 24 };

  const uhd = /\buhd graphics p?(\d{3})\b/.exec(r);
  if (uhd) {
    const n = Number(uhd[1]);
    // Celeron, Pentium and Core m: 2 to 4 threads.
    if (n >= 600 && n <= 617) return { maxCores: 4 };
    // Kaby Lake R and Whiskey Lake laptops, up to a 6-core Comet Lake.
    if (n === 620) return { maxCores: 12 };
    // Coffee Lake and Comet Lake, up to the 10-core i9-10900K.
    if (n === 630) return { maxCores: 20 };
    return null;
  }

  const hd = /\bhd graphics(?: p?(\d{3,4}))?\b/.exec(r);
  if (hd) {
    // HD Graphics stopped with Kaby Lake: no such CPU had more than 8 threads.
    const n = Number(hd[1] ?? 0);
    // Sandy and Ivy Bridge drive at most 2560x1600.
    const old = n === 2000 || n === 2500 || n === 3000 || n === 4000;
    return old ? { maxCores: 8, maxScreenWidth: 2560 } : { maxCores: 8 };
  }
  // Iris, Iris Pro and Iris Plus (Xe is above): 4-core parts, 8 threads.
  if (/\biris\b/.test(r)) return { maxCores: 8 };

  // Radeon 610M to 890M: Ryzen laptops, up to 24 threads.
  if (/\bradeon \d{3}m\b/.test(r)) return { maxCores: 24 };
  // Vega-branded APUs: Ryzen 2000 to 4000.
  if (/\bvega \d+\b/.test(r)) return { maxCores: 16 };
  return null;
}

export function coresFit(rule: GpuRule, cores: number): boolean {
  if (rule.exactCores) return rule.exactCores.includes(cores);
  if (rule.minCores !== undefined && cores < rule.minCores) return false;
  if (rule.maxCores !== undefined && cores > rule.maxCores) return false;
  return true;
}

/** Allowed core counts as short text: "8, 10", "8–20", "≥ 8", "≤ 4". */
export function describeCores(rule: GpuRule): string {
  if (rule.exactCores) return rule.exactCores.join(", ");
  const { minCores: min, maxCores: max } = rule;
  if (min !== undefined && max !== undefined) return `${min}–${max}`;
  if (min !== undefined) return `≥ ${min}`;
  if (max !== undefined) return `≤ ${max}`;
  return "";
}

/** The allowed core count closest to `cores`. */
export function suggestCores(rule: GpuRule, cores: number): number {
  if (rule.exactCores && rule.exactCores.length > 0) {
    return rule.exactCores.reduce((best, c) =>
      Math.abs(c - cores) < Math.abs(best - cores) ? c : best,
    );
  }
  let n = cores;
  if (rule.minCores !== undefined) n = Math.max(n, rule.minCores);
  if (rule.maxCores !== undefined) n = Math.min(n, rule.maxCores);
  return n;
}

/** Everything in the claim no real machine with its GPU would report. */
export function deviceProblems(claim: DeviceClaim): DeviceProblem[] {
  const rule = gpuRule(claim.renderer);
  if (!rule) return [];
  const problems: DeviceProblem[] = [];
  const { cores, memory, screenWidth } = claim;
  if (typeof cores === "number" && !coresFit(rule, cores)) {
    problems.push({
      kind: "cores",
      expected: describeCores(rule),
      suggested: suggestCores(rule, cores),
    });
  }
  if (
    typeof memory === "number" &&
    rule.minMemory !== undefined &&
    memory < rule.minMemory
  ) {
    problems.push({ kind: "memory", min: rule.minMemory });
  }
  if (
    typeof screenWidth === "number" &&
    rule.maxScreenWidth !== undefined &&
    screenWidth > rule.maxScreenWidth
  ) {
    problems.push({ kind: "screen", max: rule.maxScreenWidth });
  }
  return problems;
}

export function isPlausibleDevice(claim: DeviceClaim): boolean {
  return deviceProblems(claim).length === 0;
}
