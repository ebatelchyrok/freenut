/**
 * Helpers for the Walnut fingerprint studio (the Dolphin/AdsPower-style
 * editor). A Walnut fingerprint is one JSON file
 * (`engines/walnut/fingerprint/schema.json`); a key that is absent means
 * "Real": the engine reports this computer's own value. Every helper here is
 * pure and keeps keys it does not know untouched.
 */
import { isPlausibleDevice } from "./device-plausibility";
import REAL_CATALOG from "./walnut-real-catalog.json" with { type: "json" };

export type WalnutOs = "windows" | "macos" | "linux";
export type Fp = Record<string, unknown>;

/** Common real resolutions (CSS pixels) per OS, most common first. */
const SCREEN_PRESETS: Record<WalnutOs, Array<[number, number]>> = {
  windows: [
    [1920, 1080],
    [1366, 768],
    [1536, 864],
    [1440, 900],
    [1600, 900],
    [1280, 720],
    [1920, 1200],
    [2560, 1440],
    [3440, 1440],
    [3840, 2160],
  ],
  macos: [
    [1440, 900],
    [1470, 956],
    [1512, 982],
    [1728, 1117],
    [1680, 1050],
    [1920, 1080],
    [2560, 1440],
  ],
  linux: [
    [1920, 1080],
    [1366, 768],
    [1536, 864],
    [1600, 900],
    [1920, 1200],
    [2560, 1440],
    [3840, 2160],
  ],
};

/** Height Windows keeps for its taskbar. */
const WINDOWS_TASKBAR = 48;

export const WALNUT_OSES: WalnutOs[] = ["windows", "macos", "linux"];

/** navigator.hardwareConcurrency values the picker offers. */
export const CPU_CHOICES = [2, 4, 6, 8, 12, 16, 24, 32];
/** navigator.deviceMemory values Chromium reports on desktop (2..32 GiB). */
export const MEMORY_CHOICES = [4, 8, 16, 32];

export function parseFp(text: string | undefined): Fp | null {
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Fp)
      : null;
  } catch {
    return null;
  }
}

export function stringifyFp(fp: Fp): string {
  return JSON.stringify(fp, null, 2);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function getPath(fp: Fp, path: string[]): unknown {
  let current: unknown = fp;
  for (const key of path) {
    if (!current || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** Sets (or, with `undefined`, removes) a nested key without mutating `fp`. */
export function setPath(fp: Fp, path: string[], value: unknown): Fp {
  const [head, ...rest] = path;
  const next: Fp = { ...fp };
  if (rest.length === 0) {
    if (value === undefined) delete next[head];
    else next[head] = value;
    return next;
  }
  const child = setPath(asRecord(fp[head]), rest, value);
  if (Object.keys(child).length === 0) delete next[head];
  else next[head] = child;
  return next;
}

export function getNumber(fp: Fp, path: string[]): number | undefined {
  const value = getPath(fp, path);
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

export function getString(fp: Fp, path: string[]): string | undefined {
  const value = getPath(fp, path);
  return typeof value === "string" && value !== "" ? value : undefined;
}

// ---------------------------------------------------------------------------
// OS, version and user agent

/** Chrome major from "156.0.8078.79", or null. */
export function majorOf(version: string | undefined): number | null {
  const match = /^(\d{2,3})(?:\.|$)/.exec(version ?? "");
  return match ? Number(match[1]) : null;
}

/** Chrome's reduced user agent for `os`. */
export function chromeUserAgent(os: WalnutOs, major: number): string {
  const platform =
    os === "windows"
      ? "Windows NT 10.0; Win64; x64"
      : os === "macos"
        ? "Macintosh; Intel Mac OS X 10_15_7"
        : "X11; Linux x86_64";
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

export function osOfUserAgent(ua: string | undefined): WalnutOs | null {
  if (!ua) return null;
  if (/Windows NT/i.test(ua)) return "windows";
  if (/Macintosh|Mac OS X/i.test(ua)) return "macos";
  if (/Linux|X11/i.test(ua)) return "linux";
  return null;
}

export function majorOfUserAgent(ua: string | undefined): number | null {
  const match = /Chrome\/(\d+)\./.exec(ua ?? "");
  return match ? Number(match[1]) : null;
}

/** "11" for Windows 11 (platformVersion 13+), "10" for Windows 10. */
export function windowsVersionOf(fp: Fp): "10" | "11" | null {
  const value = getString(fp, ["uaData", "platformVersion"]);
  if (!value) return null;
  const major = Number.parseInt(value.split(".")[0], 10);
  if (!Number.isFinite(major)) return null;
  return major >= 13 ? "11" : "10";
}

/** Windows 10 reports platformVersion 10.0.0, Windows 11 13.0.0 and up. */
export function setWindowsVersion(fp: Fp, version: "10" | "11" | null): Fp {
  return setPath(
    fp,
    ["uaData", "platformVersion"],
    version === null ? undefined : version === "10" ? "10.0.0" : "15.0.0",
  );
}

// ---------------------------------------------------------------------------
// GPU

export interface GpuPreset {
  id: string;
  /** Group in the picker: NVIDIA, AMD, Intel, Apple. */
  vendor: "NVIDIA" | "AMD" | "Intel" | "Apple";
  label: string;
  webgl: { vendor: string; renderer: string };
  webgpu: {
    vendor: string;
    architecture: string;
    device: string;
    description: string;
  };
}

function d3d(
  id: string,
  vendor: GpuPreset["vendor"],
  label: string,
  deviceId: string,
  architecture: string,
): GpuPreset {
  const name = vendor === "Intel" ? label : label;
  return {
    id,
    vendor,
    label,
    webgl: {
      vendor: `Google Inc. (${vendor})`,
      renderer: `ANGLE (${vendor}, ${name} (0x0000${deviceId}) Direct3D11 vs_5_0 ps_5_0, D3D11)`,
    },
    webgpu: {
      vendor: vendor.toLowerCase(),
      architecture,
      device: "",
      description: "",
    },
  };
}

function apple(id: string, chip: string): GpuPreset {
  return {
    id,
    vendor: "Apple",
    label: `Apple ${chip}`,
    webgl: {
      vendor: "Google Inc. (Apple)",
      renderer: `ANGLE (Apple, ANGLE Metal Renderer: Apple ${chip}, Unspecified Version)`,
    },
    webgpu: {
      vendor: "apple",
      architecture: "metal-3",
      device: "",
      description: "",
    },
  };
}

function mesa(
  id: string,
  vendor: GpuPreset["vendor"],
  label: string,
  renderer: string,
  architecture: string,
  glVendor = vendor === "NVIDIA" ? "NVIDIA Corporation" : vendor,
): GpuPreset {
  return {
    id,
    vendor,
    label,
    webgl: { vendor: `Google Inc. (${glVendor})`, renderer },
    webgpu: {
      vendor: vendor.toLowerCase(),
      architecture,
      device: "",
      description: "",
    },
  };
}

/** Real GPU strings Chrome reports through ANGLE, per OS. */
export const GPU_PRESETS: Record<WalnutOs, GpuPreset[]> = {
  windows: [
    d3d("w-nv-4090", "NVIDIA", "NVIDIA GeForce RTX 4090", "2684", "lovelace"),
    d3d("w-nv-4070", "NVIDIA", "NVIDIA GeForce RTX 4070", "2786", "lovelace"),
    d3d(
      "w-nv-4060ti",
      "NVIDIA",
      "NVIDIA GeForce RTX 4060 Ti",
      "2788",
      "lovelace",
    ),
    d3d("w-nv-4060", "NVIDIA", "NVIDIA GeForce RTX 4060", "2882", "lovelace"),
    d3d("w-nv-3080", "NVIDIA", "NVIDIA GeForce RTX 3080", "2206", "ampere"),
    d3d("w-nv-3070", "NVIDIA", "NVIDIA GeForce RTX 3070", "2484", "ampere"),
    d3d("w-nv-3060", "NVIDIA", "NVIDIA GeForce RTX 3060", "2504", "ampere"),
    d3d("w-nv-2060", "NVIDIA", "NVIDIA GeForce RTX 2060", "1F08", "turing"),
    d3d("w-nv-1660", "NVIDIA", "NVIDIA GeForce GTX 1660", "2184", "turing"),
    d3d("w-nv-1650", "NVIDIA", "NVIDIA GeForce GTX 1650", "1F82", "turing"),
    d3d("w-nv-1060", "NVIDIA", "NVIDIA GeForce GTX 1060", "1C03", "pascal"),
    d3d("w-amd-7800", "AMD", "AMD Radeon RX 7800 XT", "747E", "rdna-3"),
    d3d("w-amd-6700", "AMD", "AMD Radeon RX 6700 XT", "73DF", "rdna-2"),
    d3d("w-amd-6600", "AMD", "AMD Radeon RX 6600", "73FF", "rdna-2"),
    d3d("w-amd-580", "AMD", "AMD Radeon RX 580", "67DF", "gcn-4"),
    d3d(
      "w-intel-770",
      "Intel",
      "Intel(R) UHD Graphics 770",
      "4680",
      "gen-12lp",
    ),
    d3d(
      "w-intel-xe",
      "Intel",
      "Intel(R) Iris(R) Xe Graphics",
      "9A49",
      "gen-12lp",
    ),
    d3d("w-intel-630", "Intel", "Intel(R) UHD Graphics 630", "3E92", "gen-9"),
    d3d("w-intel-620", "Intel", "Intel(R) UHD Graphics 620", "5917", "gen-9"),
  ],
  macos: [
    apple("m-m1", "M1"),
    apple("m-m2", "M2"),
    apple("m-m2pro", "M2 Pro"),
    apple("m-m3", "M3"),
    apple("m-m3pro", "M3 Pro"),
    apple("m-m3max", "M3 Max"),
  ],
  linux: [
    mesa(
      "l-intel-620",
      "Intel",
      "Intel UHD Graphics 620",
      "ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)",
      "gen-9",
    ),
    mesa(
      "l-intel-xe",
      "Intel",
      "Intel Iris Xe Graphics",
      "ANGLE (Intel, Mesa Intel(R) Xe Graphics (TGL GT2), OpenGL 4.6)",
      "gen-12lp",
    ),
    mesa(
      "l-nv-3060",
      "NVIDIA",
      "NVIDIA GeForce RTX 3060",
      "ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 3060/PCIe/SSE2, OpenGL 4.5.0 NVIDIA 550.54.14)",
      "ampere",
    ),
    mesa(
      "l-nv-1660",
      "NVIDIA",
      "NVIDIA GeForce GTX 1660",
      "ANGLE (NVIDIA Corporation, NVIDIA GeForce GTX 1660/PCIe/SSE2, OpenGL 4.5.0 NVIDIA 550.54.14)",
      "turing",
    ),
    mesa(
      "l-amd-6600",
      "AMD",
      "AMD Radeon RX 6600",
      "ANGLE (AMD, AMD Radeon RX 6600 (radeonsi, navi23, LLVM 17.0.6, DRM 3.57, 6.8.0), OpenGL 4.6)",
      "rdna-2",
    ),
  ],
};

export function gpuOf(fp: Fp, os: WalnutOs): GpuPreset | null {
  const renderer = getString(fp, ["webgl", "renderer"]);
  if (!renderer) return null;
  return gpuChoices(os).find((g) => g.webgl.renderer === renderer) ?? null;
}

/** "ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Ti (0x...) ...)" -> short name. */
export function gpuName(renderer: string | undefined): string {
  if (!renderer) return "";
  const angle = /^ANGLE \([^,]+, (.+)\)$/.exec(renderer);
  const inner = angle ? angle[1] : renderer;
  return inner
    .replace(/ Direct3D.*$/, "")
    .replace(/ \(0x[0-9A-Fa-f]+\)/, "")
    .replace(/^ANGLE Metal Renderer: /, "")
    .replace(/, Unspecified Version$/, "")
    .replace(/^Mesa /, "")
    .replace(/\/PCIe\/SSE2.*$/, "")
    .replace(/ \(radeonsi.*$/, "")
    .replace(/ \([A-Z0-9 ]+\)(, OpenGL.*)?$/, "")
    .replace(/, OpenGL.*$/, "")
    .trim();
}

export function setGpu(fp: Fp, gpu: GpuPreset | null): Fp {
  let next = setPath(fp, ["webgl"], gpu ? { ...gpu.webgl } : undefined);
  next = setPath(next, ["webgpu"], gpu ? { ...gpu.webgpu } : undefined);
  return next;
}

// ---------------------------------------------------------------------------
// Screen

export function screenPresets(os: WalnutOs): Array<[number, number]> {
  const seen = new Set<string>();
  const out: Array<[number, number]> = [];
  for (const s of REAL_CATALOG[os].screens) {
    seen.add(`${s.width}x${s.height}`);
    out.push([s.width, s.height]);
  }
  for (const [w, h] of SCREEN_PRESETS[os]) {
    if (!seen.has(`${w}x${h}`)) out.push([w, h]);
  }
  return out;
}

/** The `screen` object for a monitor of `width`x`height` CSS pixels. */
export function screenFor(os: WalnutOs, width: number, height: number): Fp {
  const top = os === "linux" ? 32 : os === "macos" ? 25 : 0;
  const bottom = os === "windows" ? WINDOWS_TASKBAR : 0;
  return {
    width,
    height,
    availLeft: 0,
    availTop: top,
    availWidth: width,
    availHeight: Math.max(1, height - top - bottom),
    colorDepth: 24,
    isExtended: false,
  };
}

export function setScreen(
  fp: Fp,
  os: WalnutOs,
  size: [number, number] | null,
): Fp {
  return setPath(
    fp,
    ["screen"],
    size ? screenFor(os, size[0], size[1]) : undefined,
  );
}

// ---------------------------------------------------------------------------
// Modes shown as segmented controls

export type NoiseKey = "canvas" | "audio" | "clientRects" | "textMetrics";

export function noiseOn(fp: Fp, key: NoiseKey): boolean {
  return getPath(fp, ["noise", key]) === true;
}

export function setNoise(fp: Fp, key: NoiseKey, on: boolean): Fp {
  return setPath(fp, ["noise", key], on);
}

/** Real / Manual choice for the CPU and memory pickers. */
export function setHardware(
  fp: Fp,
  key: "hardwareConcurrency" | "deviceMemory",
  value: number | undefined,
): Fp {
  return setPath(fp, ["navigator", key], value);
}

export function fontList(fp: Fp): string[] | null {
  const value = fp.fonts;
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : null;
}

/** One family per line or comma separated -> unique, trimmed list. */
export function parseFontText(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/[\n,;]+/)) {
    const name = raw.trim();
    const key = name.toLowerCase();
    if (name && name.length <= 80 && !seen.has(key)) {
      seen.add(key);
      out.push(name);
    }
  }
  return out;
}

/** Applies an OS change the way a real machine of that OS would look. */
export function applyUserAgent(
  fp: Fp,
  os: WalnutOs,
  major: number | null,
  manual: boolean,
): Fp {
  if (!manual || major === null) return setPath(fp, ["userAgent"], undefined);
  return setPath(fp, ["userAgent"], chromeUserAgent(os, major));
}

// ---------------------------------------------------------------------------
// Real-world distribution (`walnut-real-catalog.json`, mirrors
// `engines/walnut/fingerprint/real-catalog.json`): measured from real Chrome
// installs, so the studio can show how common a choice is and can draw a
// whole profile the way real computers are distributed.

interface CatalogGpu {
  vendor: string;
  renderer: string;
  weight: number;
}

const GPU_VENDORS: Array<[RegExp, GpuPreset["vendor"]]> = [
  [/NVIDIA/i, "NVIDIA"],
  [/AMD|ATI|Radeon/i, "AMD"],
  [/Intel/i, "Intel"],
  [/Apple/i, "Apple"],
];

/** WebGPU `architecture` for a real renderer string ("" when unknown). */
export function gpuArchitecture(renderer: string): string {
  const r = renderer.toLowerCase();
  if (/rtx 50\d\d/.test(r)) return "blackwell";
  if (/rtx 40\d\d|rtx [3-9]000 ada/.test(r)) return "lovelace";
  if (/rtx 30\d\d|rtx a\d{3,4}/.test(r)) return "ampere";
  if (/rtx 20\d\d|gtx 16\d\d|titan rtx/.test(r)) return "turing";
  if (/gtx 10\d\d|titan x|p\d{3,4}\b/.test(r)) return "pascal";
  if (/gtx 9\d\d|gtx 7\d\d/.test(r)) return "maxwell";
  if (/radeon rx 7\d{3}|radeon 7\d0m|rx 9\d{3}/.test(r)) return "rdna-3";
  if (/radeon rx 6\d{3}/.test(r)) return "rdna-2";
  if (/radeon rx 5\d{3}\b/.test(r) && /5[5-7]00/.test(r)) return "rdna-1";
  if (
    /radeon rx (4|5)\d{2}\b|vega|radeon graphics|radeon\(tm\) graphics/.test(r)
  )
    return "gcn-5";
  if (/iris\(r\) xe|uhd graphics (7|g)|xe graphics|adl|tgl|rkl/.test(r))
    return "gen-12lp";
  if (/arc\(tm\)|arc a\d/.test(r)) return "xe-hpg";
  if (/uhd graphics|hd graphics|iris\(r\) plus|kbl|cml|cfl|skl|whl|amb/.test(r))
    return "gen-9";
  if (/apple m|apple gpu/.test(r)) return "metal-3";
  return "";
}

/** A label not used yet: adds the device id / codename / GL string, then a number. */
function uniqueLabel(used: Set<string>, name: string, renderer: string) {
  const hints = [
    /\(0x([0-9A-Fa-f]+)\)/.exec(renderer)?.[1],
    /\(([A-Za-z0-9 -]+)\)(?:, OpenGL|\/PCIe)/.exec(renderer)?.[1],
    /(OpenGL[A-Za-z0-9 .]*)\)$/.exec(renderer)?.[1],
  ].filter((h): h is string => !!h);
  const candidates = [name];
  for (const h of hints) {
    candidates.push(
      `${name} (${h.length > 4 && /^[0-9A-F]+$/i.test(h) ? `0x${h.slice(-4)}` : h})`,
    );
  }
  let label = candidates.find((c) => !used.has(c));
  for (let n = 2; !label; n++) {
    const c = `${name} #${n}`;
    if (!used.has(c)) label = c;
  }
  used.add(label);
  return label;
}

function presetFromCatalog(
  os: WalnutOs,
  g: CatalogGpu,
  used: Set<string>,
  serial: number,
) {
  const vendor =
    GPU_VENDORS.find(([re]) => re.test(g.vendor) || re.test(g.renderer))?.[1] ??
    "Intel";
  const label = uniqueLabel(
    used,
    gpuName(g.renderer) || g.renderer,
    g.renderer,
  );
  return {
    id: `real-${os}-${serial}`,
    vendor,
    label,
    webgl: { vendor: g.vendor, renderer: g.renderer },
    webgpu: {
      vendor: vendor.toLowerCase(),
      architecture: gpuArchitecture(g.renderer),
      device: "",
      description: "",
    },
  } satisfies GpuPreset;
}

const gpuCache = new Map<WalnutOs, GpuPreset[]>();

/**
 * Every GPU the picker offers: the real, measured ones first (most common
 * first), then the hand-curated presets that are not in the measured list.
 */
export function gpuChoices(os: WalnutOs): GpuPreset[] {
  const hit = gpuCache.get(os);
  if (hit) return hit;
  const used = new Set<string>();
  const seen = new Set<string>();
  const out: GpuPreset[] = [];
  for (const g of REAL_CATALOG[os].gpus as CatalogGpu[]) {
    if (seen.has(g.renderer)) continue;
    seen.add(g.renderer);
    // a curated preset with the very same strings keeps its id
    const curated = GPU_PRESETS[os].find(
      (c) => c.webgl.renderer === g.renderer,
    );
    if (curated) {
      const label = uniqueLabel(used, curated.label, curated.webgl.renderer);
      out.push(label === curated.label ? curated : { ...curated, label });
    } else {
      out.push(presetFromCatalog(os, g, used, out.length));
    }
  }
  for (const g of GPU_PRESETS[os]) {
    if (seen.has(g.webgl.renderer)) continue;
    const label = uniqueLabel(used, g.label, g.webgl.renderer);
    out.push(label === g.label ? g : { ...g, label });
  }
  gpuCache.set(os, out);
  return out;
}

/** Share (0..1) of real computers of this OS that report this GPU; 0 = not measured. */
export function gpuShare(os: WalnutOs, renderer: string | undefined): number {
  if (!renderer) return 0;
  const total = REAL_CATALOG[os].samples;
  const hit = (REAL_CATALOG[os].gpus as CatalogGpu[]).find(
    (g) => g.renderer === renderer,
  );
  return hit && total > 0 ? hit.weight / total : 0;
}

/** Share (0..1) of real computers of this OS that have this screen size. */
export function screenShare(os: WalnutOs, width: number, height: number) {
  const total = REAL_CATALOG[os].samples;
  const hit = REAL_CATALOG[os].screens.find(
    (s) => s.width === width && s.height === height,
  );
  return hit && total > 0 ? hit.weight / total : 0;
}

/** Share (0..1) of real computers with exactly this cores + memory pair. */
export function hardwareShare(os: WalnutOs, cores: number, memory: number) {
  const total = REAL_CATALOG[os].samples;
  const hit = REAL_CATALOG[os].coresMemory.find(
    (p) => p.cores === cores && p.memory === memory,
  );
  return hit && total > 0 ? hit.weight / total : 0;
}

/** Below this share a choice stands out among real computers. */
export const RARE_SHARE = 0.005;

export interface RealLimits {
  /** Logical CPUs of this computer; the pick never exceeds it. */
  cpus?: number;
  /** RAM of this computer in GiB; the pick never exceeds its memory class. */
  memoryGb?: number;
}

function pickWeighted<T extends { weight: number }>(
  items: T[],
  rnd: () => number,
): T | null {
  const total = items.reduce((n, i) => n + i.weight, 0);
  if (items.length === 0 || total <= 0) return null;
  let r = rnd() * total;
  for (const i of items) {
    r -= i.weight;
    if (r < 0) return i;
  }
  return items[items.length - 1];
}

export interface RealProfile {
  gpu: GpuPreset | null;
  screen: [number, number] | null;
  cores: number | null;
  memory: number | null;
}

const plausibleCache = new Map<string, boolean>();

/** `isPlausibleDevice`, cached: the catalog is fixed and checked often. */
function plausible(
  renderer: string,
  cores?: number,
  memory?: number,
  screenWidth?: number,
): boolean {
  const key = `${renderer}|${cores}|${memory}|${screenWidth}`;
  let ok = plausibleCache.get(key);
  if (ok === undefined) {
    ok = isPlausibleDevice({ renderer, cores, memory, screenWidth });
    plausibleCache.set(key, ok);
  }
  return ok;
}

/**
 * Draw GPU, screen and cores+memory the way real computers of `os` are
 * distributed. `rnd` is injectable (tests); limits keep the pick realistic for
 * the host (a 4-core machine will not claim 32 cores).
 */
export function randomRealProfile(
  os: WalnutOs,
  rnd: () => number = Math.random,
  limits: RealLimits = {},
): RealProfile {
  const cat = REAL_CATALOG[os];
  // Draw a machine that exists: the GPU first, then a CPU and memory sold
  // with it, then a screen it drives. Drawn separately, the parts gave an
  // Apple M1 with 4 cores or an RTX 4090 with 2.
  const pairs = cat.coresMemory.filter(
    (p) =>
      (limits.cpus === undefined || p.cores <= limits.cpus) &&
      (limits.memoryGb === undefined ||
        (p.memory <= limits.memoryGb &&
          p.memory >= 16 === limits.memoryGb >= 16)),
  );
  const fits = (renderer: string, p: { cores: number; memory: number }) =>
    plausible(renderer, p.cores, p.memory);
  const gpus = (cat.gpus as CatalogGpu[]).filter(
    (g) => pairs.length === 0 || pairs.some((p) => fits(g.renderer, p)),
  );
  const gpu = pickWeighted(gpus, rnd);
  const pair = pickWeighted(
    gpu ? pairs.filter((p) => fits(gpu.renderer, p)) : pairs,
    rnd,
  );
  const screens = gpu
    ? cat.screens.filter((s) =>
        plausible(gpu.renderer, undefined, undefined, s.width),
      )
    : cat.screens;
  const screen = pickWeighted(screens.length > 0 ? screens : cat.screens, rnd);
  return {
    gpu: gpu
      ? (gpuChoices(os).find((g) => g.webgl.renderer === gpu.renderer) ?? null)
      : null,
    screen: screen ? [screen.width, screen.height] : null,
    cores: pair?.cores ?? null,
    memory: pair?.memory ?? null,
  };
}

/** Write a drawn profile into the fingerprint (keeps everything else). */
export function applyRealProfile(fp: Fp, os: WalnutOs, p: RealProfile): Fp {
  let next = setGpu(fp, p.gpu);
  next = setScreen(next, os, p.screen);
  next = setHardware(next, "hardwareConcurrency", p.cores ?? undefined);
  next = setHardware(next, "deviceMemory", p.memory ?? undefined);
  return next;
}

/** "12%" / "0.4%" / "<0.1%" for a share. */
export function formatShare(share: number): string {
  const pct = share * 100;
  if (pct <= 0) return "0%";
  if (pct < 0.1) return "<0.1%";
  return pct < 10 ? `${Math.round(pct * 10) / 10}%` : `${Math.round(pct)}%`;
}
