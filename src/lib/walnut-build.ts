// Types and helpers for the on-demand Walnut build (src-tauri/src/walnut/build.rs).

export type WalnutBuildProfile = "lean" | "official";
export type WalnutBuildVersion = "auto" | "pinned";

export interface WalnutBuildProblem {
  code: string;
  severity: "error" | "warning";
  detail: string;
}

export interface WalnutBuildInfo {
  pythonMissing: boolean;
  /** No Python is installed: FreeNut downloads its own (size in MB) when the build starts. */
  pythonDownloadMb?: number | null;
  installed: string[];
  ok?: boolean;
  problems?: WalnutBuildProblem[];
  jobs?: number;
  estimate_hours?: number;
  min_disk_gb?: number;
  workDir?: string;
  host?: {
    os: string;
    arch: string;
    cpus: number;
    ram_mb: number;
    swap_mb: number;
    disk_free_gb: number;
  };
  pinned?: { chromium?: string; ungoogled_chromium?: string };
}

export interface WalnutBuildState {
  running: boolean;
  stage: string;
  pct: number;
  detail: string;
  log: string[];
  warnings: string[];
  resolved: { uc_tag: string; chromium: string; reason: string } | null;
  error: { code: string; message: string } | null;
  done: {
    version: string;
    path?: string;
    dry_run?: boolean;
    report?: {
      skipped?: { name: string }[];
      rejected?: { uc_tag: string; reason: string }[];
      gn_unused?: string[];
    };
  } | null;
}

export const WALNUT_BUILD_STAGES = [
  "python",
  "resolve",
  "uc",
  "fetch",
  "prune",
  "patch",
  "domsub",
  "deps",
  "gn",
  "build",
  "package",
  "install",
  "cleanup",
] as const;

/** Error codes the build script can report; anything else is shown as "unexpected". */
export const WALNUT_BUILD_ERROR_CODES = [
  "CANCELLED",
  "COMMAND_FAILED",
  "GN_FAILED",
  "BUILD_TIMEOUT",
  "INCOMPLETE_GN_CONFIG",
  "INCOMPLETE_PLATFORM",
  "INCOMPLETE_SOURCE",
  "WINDOWS_RECOVERY",
  "NO_PACKAGE",
  "PATCH_FAILED",
  "PIP_FAILED",
  "VERSION_INCOMPATIBLE",
  "UNEXPECTED",
] as const;

export function walnutBuildErrorKey(code: string | undefined): string {
  if (!code) return "walnutBuild.errors.UNEXPECTED";
  if (code.startsWith("PREFLIGHT_"))
    return `walnutBuild.problems.${code.slice(10)}`;
  return (WALNUT_BUILD_ERROR_CODES as readonly string[]).includes(code)
    ? `walnutBuild.errors.${code}`
    : "walnutBuild.errors.UNEXPECTED";
}

export function formatDuration(hours: number): string {
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  return `${hours.toFixed(hours < 10 ? 1 : 0)} h`;
}
