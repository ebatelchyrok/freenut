/**
 * Camoufox fingerprint helpers for the structured editor.
 *
 * A Camoufox profile stores its fingerprint as one flat JSON object of
 * CAMOU_CONFIG keys ("navigator.userAgent", "screen.width", "webGl:vendor",
 * "timezone", ...). The editor reads and writes those keys directly, so the
 * raw JSON stays the single source of truth and keys the editor does not
 * know survive untouched.
 *
 * The checks below catch combinations a real browser never reports — a Mac
 * user agent on Win32, a window larger than its screen, a Direct3D GPU on
 * Linux — which anti-bot scripts look for first.
 */

import { deviceProblems } from "./device-plausibility";

export type FpOs = "windows" | "macos" | "linux";
export type FpMap = Record<string, unknown>;

export const FP_OSES: FpOs[] = ["windows", "macos", "linux"];

/** navigator.platform each OS reports in Firefox. */
export const PLATFORM: Record<FpOs, string> = {
  windows: "Win32",
  macos: "MacIntel",
  linux: "Linux x86_64",
};

/** navigator.oscpu each OS reports in Firefox. */
export const OSCPU: Record<FpOs, string> = {
  windows: "Windows NT 10.0; Win64; x64",
  macos: "Intel Mac OS X 10.15",
  linux: "Linux x86_64",
};

/** navigator.appVersion each OS reports in Firefox. */
export const APP_VERSION: Record<FpOs, string> = {
  windows: "5.0 (Windows)",
  macos: "5.0 (Macintosh)",
  linux: "5.0 (X11)",
};

const UA_PLATFORM: Record<FpOs, string> = {
  windows: "Windows NT 10.0; Win64; x64",
  macos: "Macintosh; Intel Mac OS X 10.15",
  linux: "X11; Linux x86_64",
};

/** Common real resolutions per OS, most common first. */
export const SCREEN_PRESETS: Record<FpOs, Array<[number, number]>> = {
  windows: [
    [1920, 1080],
    [1366, 768],
    [1536, 864],
    [1440, 900],
    [1600, 900],
    [1280, 720],
    [1280, 800],
    [1920, 1200],
    [1680, 1050],
    [2560, 1440],
    [1280, 1024],
    [3440, 1440],
    [3840, 2160],
  ],
  macos: [
    [1440, 900],
    [1470, 956],
    [1512, 982],
    [1728, 1117],
    [1280, 800],
    [1680, 1050],
    [1920, 1080],
    [2048, 1152],
    [2560, 1440],
  ],
  linux: [
    [1920, 1080],
    [1366, 768],
    [1536, 864],
    [1600, 900],
    [1920, 1200],
    [2560, 1440],
    [1280, 1024],
    [3840, 2160],
  ],
};

/** Logical CPU counts real machines report. */
export const CORE_OPTIONS = [2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 32];

/** Height the OS keeps for its own bars (taskbar, menu bar) by default. */
export function reservedHeight(os: FpOs): number {
  if (os === "windows") return 48;
  if (os === "macos") return 25;
  return 0;
}

export function parseFingerprint(
  json: string | null | undefined,
): FpMap | null {
  if (!json?.trim()) return null;
  try {
    const value = JSON.parse(json);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as FpMap)
      : null;
  } catch {
    return null;
  }
}

export function stringifyFingerprint(map: FpMap): string {
  return JSON.stringify(map);
}

export function getNum(map: FpMap, key: string): number | undefined {
  const value = map[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && !Number.isNaN(+value)) {
    return Number(value);
  }
  return undefined;
}

export function getStr(map: FpMap, key: string): string | undefined {
  const value = map[key];
  if (value === undefined || value === null) return undefined;
  return typeof value === "string" ? value : String(value);
}

export function getBool(map: FpMap, key: string): boolean | undefined {
  const value = map[key];
  return typeof value === "boolean" ? value : undefined;
}

/** A copy with `key` set; undefined, null, "" and NaN remove the key. */
export function setKey(map: FpMap, key: string, value: unknown): FpMap {
  const next = { ...map };
  if (
    value === undefined ||
    value === null ||
    value === "" ||
    (typeof value === "number" && !Number.isFinite(value))
  ) {
    delete next[key];
  } else {
    next[key] = value;
  }
  return next;
}

export function setKeys(map: FpMap, values: FpMap): FpMap {
  let next = map;
  for (const [key, value] of Object.entries(values)) {
    next = setKey(next, key, value);
  }
  return next;
}

export function osOfUserAgent(ua: string | undefined): FpOs | null {
  if (!ua) return null;
  if (/Windows NT/i.test(ua)) return "windows";
  if (/Macintosh|Mac OS X/i.test(ua)) return "macos";
  if (/X11|Linux/i.test(ua)) return "linux";
  return null;
}

export function osOfPlatform(platform: string | undefined): FpOs | null {
  if (!platform) return null;
  if (/^Win/i.test(platform)) return "windows";
  if (/^Mac/i.test(platform)) return "macos";
  if (/Linux/i.test(platform)) return "linux";
  return null;
}

export function firefoxVersionOf(ua: string | undefined): number | null {
  const match = /Firefox\/(\d+)/.exec(ua ?? "");
  return match ? Number(match[1]) : null;
}

export function userAgentFor(os: FpOs, version: number): string {
  return `Mozilla/5.0 (${UA_PLATFORM[os]}; rv:${version}.0) Gecko/20100101 Firefox/${version}.0`;
}

export function withFirefoxVersion(ua: string, version: number): string {
  return ua
    .replace(/rv:\d+\.0/g, `rv:${version}.0`)
    .replace(/Firefox\/\d+\.0/g, `Firefox/${version}.0`);
}

/** Every navigator key that names the OS, set for `os`. */
export function applyOs(map: FpMap, os: FpOs, version?: number | null): FpMap {
  const ua = getStr(map, "navigator.userAgent");
  const v = version ?? firefoxVersionOf(ua) ?? 135;
  return setKeys(map, {
    "navigator.userAgent": userAgentFor(os, v),
    "navigator.platform": PLATFORM[os],
    "navigator.oscpu": OSCPU[os],
    "navigator.appVersion": getStr(map, "navigator.appVersion")
      ? APP_VERSION[os]
      : undefined,
    "navigator.maxTouchPoints":
      os === "macos" ? 0 : getNum(map, "navigator.maxTouchPoints"),
  });
}

/**
 * Make screen, available area and window agree: nothing larger than the
 * screen, the window inside the available area, the viewport inside the
 * window. Values that already agree are left alone.
 */
export function fitWindow(map: FpMap, os: FpOs): FpMap {
  const width = getNum(map, "screen.width");
  const height = getNum(map, "screen.height");
  if (!width || !height) return map;
  const values: FpMap = {};
  let availWidth = getNum(map, "screen.availWidth") ?? width;
  let availHeight =
    getNum(map, "screen.availHeight") ?? height - reservedHeight(os);
  availWidth = Math.min(availWidth, width);
  availHeight = Math.min(availHeight, height);
  values["screen.availWidth"] = availWidth;
  values["screen.availHeight"] = availHeight;
  // Maximized Windows windows overhang the work area by their 8 px frame.
  const slack = os === "windows" ? 16 : 0;
  const outerWidth = getNum(map, "window.outerWidth");
  const outerHeight = getNum(map, "window.outerHeight");
  const fitOuterW =
    outerWidth === undefined
      ? undefined
      : Math.min(outerWidth, availWidth + slack);
  const fitOuterH =
    outerHeight === undefined
      ? undefined
      : Math.min(outerHeight, availHeight + slack);
  if (fitOuterW !== undefined) values["window.outerWidth"] = fitOuterW;
  if (fitOuterH !== undefined) values["window.outerHeight"] = fitOuterH;
  const innerWidth = getNum(map, "window.innerWidth");
  const innerHeight = getNum(map, "window.innerHeight");
  if (innerWidth !== undefined) {
    values["window.innerWidth"] = Math.min(innerWidth, fitOuterW ?? availWidth);
  }
  if (innerHeight !== undefined) {
    values["window.innerHeight"] = Math.min(
      innerHeight,
      (fitOuterH ?? availHeight) - 60,
    );
  }
  const screenX = getNum(map, "window.screenX");
  const screenY = getNum(map, "window.screenY");
  const minPos = os === "windows" ? -8 : 0;
  if (screenX !== undefined) {
    values["window.screenX"] = Math.max(
      minPos,
      Math.min(screenX, availWidth - (fitOuterW ?? 0) + slack / 2),
    );
  }
  if (screenY !== undefined) {
    values["window.screenY"] = Math.max(
      minPos,
      Math.min(screenY, availHeight - (fitOuterH ?? 0) + slack / 2),
    );
  }
  return setKeys(map, values);
}

/** Switch to a new screen size, keeping a maximized window maximized. */
export function applyResolution(
  map: FpMap,
  os: FpOs,
  width: number,
  height: number,
): FpMap {
  const oldAvailW = getNum(map, "screen.availWidth");
  const oldAvailH = getNum(map, "screen.availHeight");
  const outerW = getNum(map, "window.outerWidth");
  const outerH = getNum(map, "window.outerHeight");
  const innerW = getNum(map, "window.innerWidth");
  const innerH = getNum(map, "window.innerHeight");
  const availWidth = width;
  const availHeight = Math.max(240, height - reservedHeight(os));
  const values: FpMap = {
    "screen.width": width,
    "screen.height": height,
    "screen.availWidth": availWidth,
    "screen.availHeight": availHeight,
  };
  const maximized =
    outerW !== undefined &&
    oldAvailW !== undefined &&
    Math.abs(outerW - oldAvailW) <= 16 &&
    outerH !== undefined &&
    oldAvailH !== undefined &&
    Math.abs(outerH - oldAvailH) <= 16;
  if (outerW !== undefined && outerH !== undefined) {
    const nextOuterW = maximized
      ? availWidth + (outerW - (oldAvailW ?? outerW))
      : Math.min(outerW, availWidth);
    const nextOuterH = maximized
      ? availHeight + (outerH - (oldAvailH ?? outerH))
      : Math.min(outerH, availHeight);
    values["window.outerWidth"] = nextOuterW;
    values["window.outerHeight"] = nextOuterH;
    if (innerW !== undefined)
      values["window.innerWidth"] = nextOuterW - (outerW - innerW);
    if (innerH !== undefined)
      values["window.innerHeight"] = nextOuterH - (outerH - innerH);
  }
  return fitWindow(setKeys(map, values), os);
}

/** UTC offset of an IANA zone right now, in hours (null when unknown). */
export function timezoneOffsetHours(
  timezone: string,
  at: Date = new Date(),
): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      timeZoneName: "shortOffset",
    }).formatToParts(at);
    const name = parts.find((p) => p.type === "timeZoneName")?.value ?? "";
    if (name === "GMT" || name === "UTC") return 0;
    const match = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(name);
    if (!match) return null;
    const hours = Number(match[2]) + Number(match[3] ?? 0) / 60;
    return match[1] === "-" ? -hours : hours;
  } catch {
    return null;
  }
}

export function isValidTimezone(timezone: string): boolean {
  return timezoneOffsetHours(timezone) !== null;
}

export interface WebglPair {
  vendor: string;
  renderer: string;
  share?: number;
}

/** Rough "does this GPU exist on this OS" test for when no list is loaded. */
export function gpuLooksNative(
  os: FpOs,
  vendor: string,
  renderer: string,
): boolean {
  const angleD3d = /^ANGLE \(/.test(renderer) && /Direct3D/i.test(renderer);
  if (os === "windows") return angleD3d || /^Google Inc\./.test(vendor);
  if (os === "macos") {
    return (
      !angleD3d && /^(Apple|Intel Inc\.|ATI Technologies Inc\.)/.test(vendor)
    );
  }
  return !angleD3d && !/^Apple/.test(vendor) && !/^Google Inc\./.test(vendor);
}

/** Fonts only one OS ships; finding one on another OS is a giveaway. */
const SIGNATURE_FONTS: Record<FpOs, string[]> = {
  windows: ["Segoe UI", "Segoe UI Emoji", "Calibri", "Cambria", "MS Gothic"],
  macos: [
    "Helvetica Neue",
    "Apple Color Emoji",
    "Menlo",
    "Lucida Grande",
    "Geneva",
  ],
  linux: ["DejaVu Sans", "Liberation Sans", "Noto Color Emoji", "Ubuntu"],
};

export type IssueLevel = "error" | "warning" | "info";

/** What a "Fix" button does: a pure change, or a job the editor runs. */
export type IssueAction =
  | "loadWebgl"
  | "pickWebgl"
  | "resetFonts"
  | "regenerate";

export interface FingerprintIssue {
  id: string;
  level: IssueLevel;
  params?: Record<string, string | number>;
  fix?: (map: FpMap) => FpMap;
  action?: IssueAction;
}

export interface CheckContext {
  os: FpOs;
  /** Firefox major version of the installed Camoufox, when known. */
  firefoxVersion?: number | null;
  /** Timezone/locale/geolocation follow the proxy at every launch. */
  geoAuto: boolean;
  blockWebgl?: boolean;
  blockWebrtc?: boolean;
  /** GPUs real machines of `os` report (from the WebGL database). */
  webglPairs?: WebglPair[];
}

const COMMON_CORES = new Set([
  1, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 28, 32, 48, 64,
]);

export function checkFingerprint(
  map: FpMap,
  ctx: CheckContext,
): FingerprintIssue[] {
  const issues: FingerprintIssue[] = [];
  const os = ctx.os;
  const ua = getStr(map, "navigator.userAgent");
  const platform = getStr(map, "navigator.platform");
  const oscpu = getStr(map, "navigator.oscpu");

  // --- OS coherence -------------------------------------------------------
  const uaOs = osOfUserAgent(ua);
  if (ua && uaOs && uaOs !== os) {
    issues.push({
      id: "uaOs",
      level: "error",
      params: { os, found: uaOs },
      fix: (m) => applyOs(m, os, ctx.firefoxVersion),
    });
  }
  const platformOs = osOfPlatform(platform);
  if (platform && platformOs !== os) {
    issues.push({
      id: "platform",
      level: "error",
      params: { value: platform, expected: PLATFORM[os] },
      fix: (m) => setKey(m, "navigator.platform", PLATFORM[os]),
    });
  }
  if (oscpu && oscpu !== OSCPU[os] && osOfUserAgent(oscpu) !== os) {
    issues.push({
      id: "oscpu",
      level: "warning",
      params: { value: oscpu, expected: OSCPU[os] },
      fix: (m) => setKey(m, "navigator.oscpu", OSCPU[os]),
    });
  }
  const uaVersion = firefoxVersionOf(ua);
  if (
    ua &&
    ctx.firefoxVersion &&
    uaVersion &&
    uaVersion !== ctx.firefoxVersion
  ) {
    issues.push({
      id: "uaVersion",
      level: "error",
      params: { found: uaVersion, expected: ctx.firefoxVersion },
      fix: (m) =>
        setKey(
          m,
          "navigator.userAgent",
          withFirefoxVersion(ua, ctx.firefoxVersion as number),
        ),
    });
  }

  // --- Hardware -----------------------------------------------------------
  const cores = getNum(map, "navigator.hardwareConcurrency");
  if (cores !== undefined && (!COMMON_CORES.has(cores) || cores > 64)) {
    issues.push({
      id: "cores",
      level: "warning",
      params: { value: cores },
      fix: (m) => setKey(m, "navigator.hardwareConcurrency", 8),
    });
  }
  const touch = getNum(map, "navigator.maxTouchPoints");
  if (touch !== undefined && touch > 0 && os !== "windows") {
    issues.push({
      id: "touch",
      level: os === "macos" ? "error" : "warning",
      params: { value: touch },
      fix: (m) => setKey(m, "navigator.maxTouchPoints", 0),
    });
  }

  // --- Screen and window --------------------------------------------------
  const width = getNum(map, "screen.width");
  const height = getNum(map, "screen.height");
  const availW = getNum(map, "screen.availWidth");
  const availH = getNum(map, "screen.availHeight");
  const outerW = getNum(map, "window.outerWidth");
  const outerH = getNum(map, "window.outerHeight");
  const innerW = getNum(map, "window.innerWidth");
  const innerH = getNum(map, "window.innerHeight");
  const slack = os === "windows" ? 16 : 0;
  if (width && height) {
    const badAvail =
      (availW !== undefined && availW > width) ||
      (availH !== undefined && availH > height);
    const badOuter =
      (outerW !== undefined && outerW > (availW ?? width) + slack) ||
      (outerH !== undefined && outerH > (availH ?? height) + slack);
    const badInner =
      (innerW !== undefined && outerW !== undefined && innerW > outerW) ||
      (innerH !== undefined && outerH !== undefined && innerH > outerH);
    if (badAvail || badOuter || badInner) {
      issues.push({
        id: "window",
        level: "error",
        params: { width, height },
        fix: (m) => fitWindow(m, os),
      });
    }
    const known = SCREEN_PRESETS[os].some(
      ([w, h]) => w === width && h === height,
    );
    if (!known && (width < 1024 || height < 600 || width / height > 3.6)) {
      issues.push({
        id: "screenRare",
        level: "info",
        params: { width, height },
      });
    }
  }
  const depth = getNum(map, "screen.colorDepth");
  if (depth !== undefined && depth !== 24 && os !== "macos") {
    issues.push({
      id: "colorDepth",
      level: "warning",
      params: { value: depth },
      fix: (m) =>
        setKeys(m, { "screen.colorDepth": 24, "screen.pixelDepth": 24 }),
    });
  }

  // --- WebGL --------------------------------------------------------------
  const vendor = getStr(map, "webGl:vendor");
  const renderer = getStr(map, "webGl:renderer");
  if (!ctx.blockWebgl) {
    if (vendor && renderer) {
      const native = ctx.webglPairs?.length
        ? ctx.webglPairs.some(
            (p) => p.vendor === vendor && p.renderer === renderer,
          )
        : gpuLooksNative(os, vendor, renderer);
      if (!native) {
        issues.push({
          id: "webglOs",
          level: "error",
          params: { vendor, renderer },
          action: "pickWebgl",
        });
      } else if (map["webGl:parameters"] === undefined) {
        issues.push({
          id: "webglPartial",
          level: "warning",
          action: "loadWebgl",
        });
      }
      // The card must suit the rest of the machine: an Apple M1 with 4
      // cores or HD Graphics 4000 with a 4K screen never existed.
      const gpu = describeGpu(renderer);
      const claimedCores = getNum(map, "navigator.hardwareConcurrency");
      const screenWidth = getNum(map, "screen.width");
      for (const problem of deviceProblems({
        renderer,
        cores: claimedCores,
        screenWidth,
      })) {
        if (problem.kind === "cores" && claimedCores !== undefined) {
          const suggested = problem.suggested;
          issues.push({
            id: "gpuCores",
            level: "warning",
            params: { gpu, cores: claimedCores, expected: problem.expected },
            fix: (m) => setKey(m, "navigator.hardwareConcurrency", suggested),
          });
        } else if (problem.kind === "screen" && screenWidth !== undefined) {
          issues.push({
            id: "gpuScreen",
            level: "warning",
            params: { gpu, width: screenWidth, max: problem.max },
            action: "pickWebgl",
          });
        }
      }
    } else {
      issues.push({
        id: "webglMissing",
        level: "warning",
        action: "pickWebgl",
      });
    }
  } else {
    issues.push({ id: "webglBlocked", level: "info" });
  }

  // --- Location -----------------------------------------------------------
  const timezone = getStr(map, "timezone");
  const lon = getNum(map, "geolocation:longitude");
  const lat = getNum(map, "geolocation:latitude");
  if (!ctx.geoAuto) {
    if (!timezone) {
      issues.push({ id: "timezoneMissing", level: "warning" });
    } else if (!isValidTimezone(timezone)) {
      issues.push({
        id: "timezoneInvalid",
        level: "error",
        params: { value: timezone },
      });
    } else if (lon !== undefined) {
      const offset = timezoneOffsetHours(timezone);
      if (offset !== null && Math.abs(offset - lon / 15) > 3.5) {
        issues.push({
          id: "timezoneGeo",
          level: "warning",
          params: { timezone, lat: lat ?? 0, lon },
        });
      }
    }
    if (!getStr(map, "locale:language")) {
      issues.push({ id: "localeMissing", level: "warning" });
    }
  }

  // --- Fonts --------------------------------------------------------------
  const fonts = Array.isArray(map.fonts) ? (map.fonts as unknown[]) : null;
  if (!fonts || fonts.length === 0) {
    issues.push({ id: "fontsMissing", level: "warning", action: "resetFonts" });
  } else {
    const names = new Set(fonts.map((f) => String(f)));
    const foreign = FP_OSES.filter((o) => o !== os)
      .flatMap((o) => SIGNATURE_FONTS[o])
      .filter((f) => names.has(f) && !SIGNATURE_FONTS[os].includes(f));
    if (foreign.length > 0) {
      issues.push({
        id: "fontsOs",
        level: "error",
        params: { fonts: foreign.slice(0, 3).join(", ") },
        action: "resetFonts",
      });
    }
  }

  if (ctx.blockWebrtc) {
    issues.push({ id: "webrtcBlocked", level: "info" });
  }
  return issues;
}

/** 0..100: what the checks think of the fingerprint. */
export function fingerprintScore(issues: FingerprintIssue[]): number {
  let score = 100;
  for (const issue of issues) {
    score -= issue.level === "error" ? 25 : issue.level === "warning" ? 8 : 1;
  }
  return Math.max(0, Math.min(100, score));
}

/** One-line description: "Windows · 1920×1080 · 8 CPU · NVIDIA GTX 980". */
export function describeGpu(renderer: string | undefined): string {
  if (!renderer) return "";
  // "ANGLE (Vendor, Card Direct3D11 vs_5_0 ps_5_0, D3D11)". The card name
  // has brackets of its own, as in "Intel(R)" and "(0x00002504)", so the
  // match runs to the last one.
  const text = renderer.replace(/, or similar$/, "").trim();
  const angle = /^ANGLE \([^,]+, (.+)\)$/.exec(text);
  return (angle ? angle[1] : text)
    .replace(/^ANGLE Metal Renderer: /, "")
    .replace(/, Unspecified Version$/, "")
    .replace(/,? (?:Direct3D|OpenGL|Vulkan).*$/, "")
    .replace(/\s*\(0x[0-9A-Fa-f]+\)/g, "")
    .trim();
}

/** Common IANA zones for the picker when Intl can't list them. */
export const COMMON_TIMEZONES = [
  "Europe/London",
  "Europe/Berlin",
  "Europe/Paris",
  "Europe/Madrid",
  "Europe/Rome",
  "Europe/Amsterdam",
  "Europe/Warsaw",
  "Europe/Prague",
  "Europe/Kyiv",
  "Europe/Minsk",
  "Europe/Moscow",
  "Europe/Istanbul",
  "Asia/Almaty",
  "Asia/Tashkent",
  "Asia/Tbilisi",
  "Asia/Yerevan",
  "Asia/Baku",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Bangkok",
  "Asia/Singapore",
  "Asia/Shanghai",
  "Asia/Hong_Kong",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Asia/Yekaterinburg",
  "Asia/Novosibirsk",
  "Asia/Vladivostok",
  "Australia/Sydney",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Toronto",
  "America/Mexico_City",
  "America/Sao_Paulo",
  "America/Argentina/Buenos_Aires",
  "Africa/Cairo",
  "Africa/Johannesburg",
  "UTC",
];

export function allTimezones(): string[] {
  try {
    const intl = Intl as unknown as {
      supportedValuesOf?: (key: string) => string[];
    };
    const zones = intl.supportedValuesOf?.("timeZone");
    if (zones && zones.length > 0) return zones;
  } catch {
    // fall through
  }
  return COMMON_TIMEZONES;
}

/** Languages people actually run browsers in: [language, region]. */
export const COMMON_LOCALES: Array<[string, string]> = [
  ["en", "US"],
  ["en", "GB"],
  ["ru", "RU"],
  ["uk", "UA"],
  ["de", "DE"],
  ["fr", "FR"],
  ["es", "ES"],
  ["es", "MX"],
  ["it", "IT"],
  ["pt", "BR"],
  ["pt", "PT"],
  ["pl", "PL"],
  ["nl", "NL"],
  ["tr", "TR"],
  ["kk", "KZ"],
  ["ja", "JP"],
  ["ko", "KR"],
  ["zh", "CN"],
  ["vi", "VN"],
  ["ar", "AE"],
];
