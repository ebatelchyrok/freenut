#!/usr/bin/env node
// `pnpm build:fast [tauri build args]` — an installer for testing, quickly.
//
//  * the Rust side uses the `fast` Cargo profile (no LTO, 16 codegen units,
//    incremental, the app crate at opt-level 1; see src-tauri/Cargo.toml),
//    so a rebuild after a small change
//    relinks instead of recompiling for twenty minutes;
//  * the Next.js frontend is rebuilt only when something it reads changed
//    (hash of src/, public/, messages and the config/lock files, stored in
//    dist/.freenut-source-hash), otherwise `dist/` is reused;
//  * the sidecar proxy is built with the same profile (no second dependency
//    build).
//
// Releases still use `pnpm tauri build` (release profile, thin LTO).
import { spawnSync } from "node:child_process";
import { removeStale } from "./remove-stale.mjs";
import { createHash } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, freemem, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STAMP = "dist/.freenut-source-hash";
const INPUT_DIRS = ["src", "public"];
const INPUT_FILES = [
  "package.json",
  "pnpm-lock.yaml",
  "next.config.ts",
  "next.config.js",
  "next.config.mjs",
  "tsconfig.json",
  "postcss.config.mjs",
  "components.json",
  "biome.json",
];
// Rust sources are not frontend inputs.
const SKIP = new Set(["node_modules", "target", ".next", "dist", "binaries"]);

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (SKIP.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.isFile()) yield path;
  }
}

/** Hash of everything `next build` reads (the `src-tauri` folder excluded). */
export function sourceHash(root = ROOT) {
  const hash = createHash("sha256");
  const files = [];
  for (const dir of INPUT_DIRS) {
    if (existsSync(join(root, dir))) files.push(...walk(join(root, dir)));
  }
  for (const file of INPUT_FILES) {
    if (existsSync(join(root, file)) && statSync(join(root, file)).isFile()) {
      files.push(join(root, file));
    }
  }
  for (const file of files) {
    hash.update(relative(root, file).split("\\").join("/"));
    hash.update("\0");
    hash.update(readFileSync(file));
    hash.update("\0");
  }
  return hash.digest("hex");
}

/** True when the frontend has to be built again. */
export function needsFrontendBuild(root = ROOT, hash = sourceHash(root)) {
  const stamp = join(root, STAMP);
  if (!existsSync(join(root, "dist", "index.html"))) return true;
  if (!existsSync(stamp)) return true;
  return readFileSync(stamp, "utf8").trim() !== hash;
}

const GB = 1024 ** 3;

/**
 * Parallel rustc jobs that fit in free memory: the optimised build of the app
 * library takes about 1.5 GB per job on top of some 4 GB for the compiler,
 * and with every core busy it ran out ("rustc-LLVM ERROR: out of memory").
 * `CARGO_BUILD_JOBS` set by hand wins.
 */
export function cargoJobs(
  freeBytes = freemem(),
  cores = availableParallelism(),
  { base = 4 * GB, perJob = 1.5 * GB } = {},
) {
  const fit = Math.floor((freeBytes - base) / perJob);
  return Math.max(1, Math.min(cores, fit));
}

// `pnpm` needs a shell on Windows, node does not. Node 24+ warns (DEP0190)
// about arguments next to `shell: true`, so the shell gets one command line.
function run(command, args, options = {}) {
  const base = { cwd: ROOT, stdio: "inherit", ...options };
  const result =
    process.platform === "win32" && command !== "node"
      ? spawnSync([command, ...args].join(" "), { ...base, shell: true })
      : spawnSync(command === "node" ? process.execPath : command, args, base);
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function main() {
  const profile = process.env.FREENUT_CARGO_PROFILE || "fast";
  // `next build` sends anonymous telemetry; it is no part of the build.
  process.env.NEXT_TELEMETRY_DISABLED ??= "1";
  if (!process.env.CARGO_BUILD_JOBS) {
    const jobs = cargoJobs();
    process.env.CARGO_BUILD_JOBS = String(jobs);
    console.log(
      `fast-build: ${jobs} rustc jobs for ${(freemem() / GB).toFixed(1)} GB of free memory (CARGO_BUILD_JOBS overrides)`,
    );
  }
  const started = Date.now();
  // dist/ goes into the installer whole: drop what older trees left there.
  const stale = removeStale();
  if (stale.length > 0) {
    console.log(`fast-build: removed left-overs ${stale.join(", ")}`);
  }

  run("node", ["src-tauri/copy-proxy-binary.mjs", "--profile", profile]);

  const hash = sourceHash();
  if (needsFrontendBuild(ROOT, hash)) {
    console.log("fast-build: frontend changed, running `pnpm build`");
    run("pnpm", ["build"]);
    writeFileSync(join(ROOT, STAMP), `${hash}\n`);
  } else {
    console.log("fast-build: frontend unchanged, reusing dist/");
  }

  // The frontend and sidecar are done: tell Tauri not to repeat them.
  // Passed as a file, not inline JSON: on Windows the command goes through
  // cmd.exe, which strips the double quotes and Tauri gets invalid JSON.
  const config = join(tmpdir(), `freenut-fast-build-${process.pid}.json`);
  writeFileSync(config, JSON.stringify({ build: { beforeBuildCommand: "" } }));
  const extra = process.argv.slice(2);
  // Straight to the script behind `pnpm tauri`: pnpm drops the first `--`,
  // and `--profile` would then reach Tauri instead of Cargo.
  run("node", [
    "scripts/run-with-env.mjs",
    "tauri",
    "build",
    "--config",
    config,
    ...extra,
    "--",
    "--profile",
    profile,
  ]);
  console.log(
    `fast-build: done in ${Math.round((Date.now() - started) / 1000)} s (profile ${profile}, not for release)`,
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
