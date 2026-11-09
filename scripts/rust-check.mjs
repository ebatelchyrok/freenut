#!/usr/bin/env node
// `pnpm check:rust` and `pnpm test:rust:quick [filters]`: the Rust checks
// without what made `cargo check` sit on "947/950: freenutbrowser".
//
//  * `--no-default-features`. The default feature is `custom-protocol`, the
//    production mode, in which `tauri::generate_context!` embeds and
//    compresses all of ../dist into the library. After `pnpm build:fast` that
//    is the whole frontend, so every check and test build of the app crate
//    spent minutes on it and started over whenever dist changed. `tauri dev`
//    builds without default features too, so the checks reuse its dependency
//    builds instead of rebuilding Tauri with the other feature set.
//  * a rustc job count that fits in free memory (see fast-build.mjs), with
//    the smaller per-job estimate of an unoptimised build.
//
// `check` checks the library and both binaries. `test` builds the library
// tests once and runs every filter given:
//   pnpm test:rust:quick walnut proxy_manager
// Releases and `pnpm build:fast` keep the default features.
import { spawnSync } from "node:child_process";
import { freemem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cargoJobs } from "./fast-build.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GB = 1024 ** 3;

/** Memory of an unoptimised build: less per job than the optimised one. */
export const DEBUG_MEMORY = { base: 3 * GB, perJob: 0.75 * GB };

export function cargoArgs(mode, filters = []) {
  if (mode === "check") {
    return ["check", "--no-default-features", "--lib", "--bins"];
  }
  if (mode === "test") {
    const args = ["test", "--no-default-features", "--lib"];
    return filters.length > 0 ? [...args, "--", ...filters] : args;
  }
  throw new Error(`rust-check: unknown mode "${mode}", expected check or test`);
}

function main() {
  const [mode = "check", ...filters] = process.argv.slice(2);
  const args = cargoArgs(mode, filters);
  const env = { ...process.env };
  if (!env.CARGO_BUILD_JOBS) {
    env.CARGO_BUILD_JOBS = String(
      cargoJobs(freemem(), undefined, DEBUG_MEMORY),
    );
    const free = (freemem() / GB).toFixed(1);
    console.log(
      `rust-check: ${env.CARGO_BUILD_JOBS} rustc jobs for ${free} GB of free memory (CARGO_BUILD_JOBS overrides)`,
    );
  }
  console.log(`rust-check: cargo ${args.join(" ")}`);
  const started = Date.now();
  const result = spawnSync("cargo", args, {
    cwd: join(ROOT, "src-tauri"),
    stdio: "inherit",
    env,
  });
  if (result.error) {
    console.error(`rust-check: could not start cargo (${result.error.message})`);
    process.exit(1);
  }
  const seconds = Math.round((Date.now() - started) / 1000);
  const verdict = result.status === 0 ? "passed" : "failed";
  console.log(`rust-check: ${mode} ${verdict} in ${seconds} s`);
  process.exit(result.status ?? 1);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
