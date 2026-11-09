import assert from "node:assert/strict";
import test from "node:test";
import { proxyBuildPlan } from "./proxy-build-plan.mjs";

test("explicit host target shares the Tauri target directory", () => {
  const target = "x86_64-pc-windows-msvc";
  const plan = proxyBuildPlan(target, target, true, "release");
  assert.deepEqual(plan.directoryParts, ["target", target, "release"]);
  assert.deepEqual(plan.args, [
    "build",
    "--bin",
    "freenut-proxy",
    "--release",
    "--target",
    target,
  ]);
});
test("implicit host builds use the standard cargo directory", () => {
  const target = "x86_64-unknown-linux-gnu";
  assert.deepEqual(
    proxyBuildPlan(target, target, false, "debug").directoryParts,
    ["target", "debug"],
  );
});
test("the debug sidecar is built with the features of `tauri dev`", () => {
  const target = "x86_64-pc-windows-msvc";
  const plan = proxyBuildPlan(target, target, false, "debug");
  assert.deepEqual(plan.args, [
    "build",
    "--bin",
    "freenut-proxy",
    "--no-default-features",
  ]);
});
test("cross target and custom profile are passed through", () => {
  const plan = proxyBuildPlan(
    "aarch64-apple-darwin",
    "x86_64-apple-darwin",
    false,
    "fast",
  );
  assert.deepEqual(plan.directoryParts, [
    "target",
    "aarch64-apple-darwin",
    "fast",
  ]);
  assert.deepEqual(plan.args.slice(-4), [
    "--profile",
    "fast",
    "--target",
    "aarch64-apple-darwin",
  ]);
});
