#!/usr/bin/env node
// `beforeDevCommand` of `pnpm tauri dev`: starts the Next.js dev server right
// away and builds the freenut-proxy sidecar next to it.
//
// It was `pnpm copy-proxy-binary && pnpm dev`. On a cold cache the sidecar
// build takes minutes, the dev server started only after it, and `tauri dev`
// gave up waiting for the server after 180 s. Now the server answers in
// seconds; the app build waits for the sidecar build on Cargo's lock and
// reuses what it compiled.
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const children = [];

// `pnpm` is a .cmd shim on Windows and needs a shell. Node 24+ warns (DEP0190)
// when arguments are passed next to `shell: true`, so the shell gets one
// command line; node itself starts without one.
function start(command, args) {
  const options = { cwd: ROOT, stdio: "inherit" };
  const child =
    process.platform === "win32" && command !== process.execPath
      ? spawn([command, ...args].join(" "), { ...options, shell: true })
      : spawn(command, args, options);
  children.push(child);
  return child;
}

const proxy = start(process.execPath, ["src-tauri/copy-proxy-binary.mjs"]);
proxy.on("exit", (code) => {
  if (code) {
    console.error(
      `dev: building freenut-proxy failed (exit ${code}); profiles with a proxy use the previous copy, if there is one`,
    );
  }
});

const server = start("pnpm", ["dev"]);
server.on("exit", (code) => {
  for (const child of children) {
    if (child !== server && child.exitCode === null) child.kill();
  }
  process.exit(code ?? 0);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    for (const child of children) {
      if (child.exitCode === null) child.kill(signal);
    }
    process.exit(0);
  });
}
