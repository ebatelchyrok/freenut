/**
 * The device line: "Windows · 1920×1080 · 8 CPU · Intel UHD 620". One glance
 * tells whether the machine a profile claims to be could exist. It reads the
 * stored fingerprint of whichever engine the profile uses and never guesses:
 * a value that is not in the fingerprint is left out of the line.
 */

export interface DeviceInfo {
  os: string | null;
  width: number | null;
  height: number | null;
  cores: number | null;
  memory: number | null;
  renderer: string | null;
}

interface EngineConfig {
  os?: string | null;
  fingerprint?: string | null;
}

export interface DeviceProfileLike {
  camoufox_config?: EngineConfig | null;
  walnut_config?: EngineConfig | null;
  wayfern_config?: EngineConfig | null;
}

type Obj = Record<string, unknown>;

function parse(json: string | null | undefined): Obj | null {
  if (!json?.trim()) return null;
  try {
    const value = JSON.parse(json);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Obj)
      : null;
  } catch {
    return null;
  }
}

function at(obj: Obj, path: readonly string[]): unknown {
  // Camoufox keeps flat dotted keys ("screen.width"), Walnut nests them.
  const flat = obj[path.join(".")];
  if (flat !== undefined) return flat;
  let current: unknown = obj;
  for (const part of path) {
    if (!current || typeof current !== "object") return undefined;
    current = (current as Obj)[part];
  }
  return current;
}

function num(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function osOfText(text: string | null | undefined): string | null {
  if (!text) return null;
  const lower = text.toLowerCase();
  if (lower.includes("win")) return "windows";
  if (lower.includes("mac") || lower.includes("darwin")) return "macos";
  if (lower.includes("linux") || lower.includes("x11")) return "linux";
  return null;
}

export function osName(os: string | null | undefined): string {
  switch (osOfText(os)) {
    case "windows":
      return "Windows";
    case "macos":
      return "macOS";
    case "linux":
      return "Linux";
    default:
      return os ?? "";
  }
}

/**
 * "ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00003EA0) Direct3D11 vs_5_0
 * ps_5_0, D3D11)" → "Intel UHD 620". Short enough for a header, still
 * specific enough to look the card up.
 */
export function shortGpu(renderer: string | null | undefined): string {
  if (!renderer?.trim()) return "";
  let card = renderer.trim();
  const angle = /^ANGLE \((.*)\)$/i.exec(card);
  if (angle?.[1]) {
    const parts = angle[1].split(", ");
    card = parts.length > 1 ? (parts[1] ?? card) : (parts[0] ?? card);
  }
  const metal = /ANGLE Metal Renderer:\s*([^,]+)/i.exec(card);
  if (metal?.[1]) card = metal[1];
  card = card
    .replace(/\s+(Direct3D|D3D|OpenGL|vs_\d|ps_\d|Metal).*$/i, "")
    .replace(/\(0x[0-9a-f]+\)/gi, "")
    .replace(/\((R|TM)\)/gi, "")
    .replace(/^Mesa\s+/i, "")
    .replace(/\bGraphics\b/gi, "")
    .replace(/\bCorporation\b/gi, "");
  // Driver hints such as "(KBL GT2)" at the end.
  for (let i = 0; i < 3 && /\([^()]*\)\s*$/.test(card); i++) {
    card = card.replace(/\s*\([^()]*\)\s*$/, "");
  }
  return card.replace(/\s+/g, " ").trim();
}

/** What the fingerprint claims, from the first engine that has one. */
export function deviceInfoOf(profile: DeviceProfileLike): DeviceInfo | null {
  const configs = [
    profile.walnut_config,
    profile.camoufox_config,
    profile.wayfern_config,
  ];
  for (const config of configs) {
    const fp = parse(config?.fingerprint);
    if (!fp) continue;
    const width = num(at(fp, ["screen", "width"]));
    const height = num(at(fp, ["screen", "height"]));
    const cores =
      num(at(fp, ["navigator", "hardwareConcurrency"])) ??
      num(at(fp, ["hardwareConcurrency"]));
    const memory =
      num(at(fp, ["navigator", "deviceMemory"])) ??
      num(at(fp, ["deviceMemory"]));
    const renderer =
      str(at(fp, ["webGl:renderer"])) ??
      str(at(fp, ["webgl", "renderer"])) ??
      str(at(fp, ["webGl", "renderer"]));
    const ua =
      str(at(fp, ["navigator", "userAgent"])) ?? str(at(fp, ["userAgent"]));
    const platform = str(at(fp, ["navigator", "platform"]));
    const os = osOfText(config?.os) ?? osOfText(platform) ?? osOfText(ua);
    if (width || cores || renderer || os) {
      return { os, width, height, cores, memory, renderer };
    }
  }
  return null;
}

export function deviceLine(info: DeviceInfo | null): string {
  if (!info) return "";
  const parts: string[] = [];
  if (info.os) parts.push(osName(info.os));
  if (info.width && info.height) parts.push(`${info.width}×${info.height}`);
  if (info.cores) parts.push(`${info.cores} CPU`);
  const gpu = shortGpu(info.renderer);
  if (gpu) parts.push(gpu);
  return parts.join(" · ");
}
