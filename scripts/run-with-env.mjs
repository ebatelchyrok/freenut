#!/usr/bin/env node
// Wrapper that loads `.env` into process.env (without overwriting anything
// already in the environment) and execs the given command. Used by the
// `tauri` npm script so `pnpm tauri build` picks up APPLE_SIGNING_IDENTITY,
// APPLE_ID, APPLE_PASSWORD, APPLE_TEAM_ID etc. without requiring direnv.
//
// Plain shell `source .env` works on macOS/Linux but not Windows; this
// wrapper is platform-agnostic.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envPath = resolve(projectRoot, ".env");

if (existsSync(envPath)) {
  const content = readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    // Don't overwrite values already exported by the parent shell — direnv
    // / CI secrets / one-off `FOO=bar pnpm tauri ...` invocations win.
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

// `next dev` and `next build` (run by `tauri dev` / `tauri build`) send
// anonymous telemetry; it is no part of the build. NEXT_TELEMETRY_DISABLED=0
// in the shell or .env turns it back on.
process.env.NEXT_TELEMETRY_DISABLED ??= "1";

const [, , cmd, ...args] = process.argv;
if (!cmd) {
  console.error("usage: run-with-env.mjs <command> [args...]");
  process.exit(2);
}

// On Windows, npm-installed bins (e.g. `tauri`) are `.cmd` shims that cannot be
// launched with `shell: false` — Node refuses to exec a batch file directly and
// the spawn fails with ENOENT/EINVAL. Run through the shell on Windows (cmd.exe
// resolves `tauri.cmd`); macOS/Linux keep `shell: false`, where the bin is a
// directly-executable script. Under the Windows shell, quote args containing
// whitespace so paths with spaces aren't split into multiple arguments.
const isWindows = process.platform === "win32";
// Node 24+ warns (DEP0190) when arguments are passed next to `shell: true`,
// so the Windows shell gets one command line.
const quote = (a) => (/[\s&|<>^]/.test(a) ? `"${a}"` : a);
const commandLine = [cmd, ...args].map(quote).join(" ");
// `tauri build` has no step after bundling, so the AppImage fix-up runs here,
// where every build (local and CI, through tauri-action) passes.
const repacksAppImages =
  process.platform === "linux" && cmd === "tauri" && args[0] === "build";
const startedAt = Date.now();
const child = isWindows
  ? spawn(commandLine, { stdio: "inherit", shell: true })
  : spawn(cmd, args, { stdio: "inherit" });
child.on("error", (err) => {
  console.error(`Failed to spawn ${cmd}:`, err.message);
  process.exit(1);
});
child.on("exit", async (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  if (code === 0 && repacksAppImages) {
    try {
      const { repackFreshAppImages } = await import(
        "./appimage-system-libs.mjs"
      );
      repackFreshAppImages(startedAt);
    } catch (err) {
      console.error("AppImage repack failed:", err.message);
      process.exit(1);
    }
  }
  process.exit(code ?? 1);
});
