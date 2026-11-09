import { execFileSync, execSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { downloadXray } from "./download-xray.mjs";
import { proxyBuildPlan } from "./proxy-build-plan.mjs";

const MANIFEST_DIR = dirname(fileURLToPath(import.meta.url));
// Cargo profile of the build: `--release`, `--profile <name>` (for example the
// `fast` profile of `pnpm build:fast`) or the default debug build.
function profileName() {
  const flag = process.argv.indexOf("--profile");
  if (flag !== -1 && process.argv[flag + 1]) return process.argv[flag + 1];
  if (process.env.FREENUT_CARGO_PROFILE)
    return process.env.FREENUT_CARGO_PROFILE;
  return process.argv.includes("--release") || process.env.PROFILE === "release"
    ? "release"
    : "debug";
}

const PROFILE = profileName();

function getTarget() {
  if (process.env.TARGET) return process.env.TARGET;
  try {
    const output = execSync("rustc -vV", { encoding: "utf-8" });
    const match = output.match(/host:\s*(.+)/);
    if (match) return match[1].trim();
  } catch {}
  return "unknown";
}

function getHostTarget() {
  try {
    const output = execSync("rustc -vV", { encoding: "utf-8" });
    const match = output.match(/host:\s*(.+)/);
    if (match) return match[1].trim();
  } catch {}
  return "unknown";
}

const TARGET = getTarget();
const HOST_TARGET = getHostTarget();
const isWindows = TARGET.includes("windows");

// If the caller supplied TARGET, Cargo must receive --target even when it is
// the host target, or the portable packager looks in a different directory.
const plan = proxyBuildPlan(
  TARGET,
  HOST_TARGET,
  Boolean(process.env.TARGET),
  PROFILE,
);
const srcDir = join(MANIFEST_DIR, ...plan.directoryParts);

const destDir = join(MANIFEST_DIR, "binaries");
mkdirSync(destDir, { recursive: true });

/** True when `dest` already holds the bytes of `source`. */
function sameFile(source, dest) {
  if (!existsSync(dest)) return false;
  if (statSync(source).size !== statSync(dest).size) return false;
  return readFileSync(source).equals(readFileSync(dest));
}

function copyBinary(baseName) {
  const binName = isWindows ? `${baseName}.exe` : baseName;
  const source = join(srcDir, binName);

  let destName = `${baseName}-${TARGET}`;
  if (isWindows) destName += ".exe";
  const dest = join(destDir, destName);

  const buildArgs = plan.args;
  execFileSync("cargo", buildArgs, {
    cwd: MANIFEST_DIR,
    stdio: "inherit",
  });

  if (!existsSync(source)) {
    console.error(`Error: Failed to build ${baseName} binary`);
    process.exit(1);
  }
  // An unchanged copy keeps its timestamp, so nothing in binaries/ looks new
  // to Cargo or to the `tauri dev` watcher.
  if (sameFile(source, dest)) {
    console.log(`${binName} in ${destDir} is up to date`);
    return;
  }
  // macOS kills an executable that was overwritten in place.
  rmSync(dest, { force: true });
  copyFileSync(source, dest);
  console.log(`Built and copied ${binName} to ${dest}`);
}

copyBinary("freenut-proxy");
await downloadXray(TARGET);
