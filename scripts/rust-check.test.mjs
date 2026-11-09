import assert from "node:assert/strict";
import test from "node:test";
import { cargoJobs } from "./fast-build.mjs";
import { cargoArgs, DEBUG_MEMORY } from "./rust-check.mjs";

const GB = 1024 ** 3;

test("checks and tests leave the production feature off", () => {
  assert.deepEqual(cargoArgs("check"), [
    "check",
    "--no-default-features",
    "--lib",
    "--bins",
  ]);
  assert.deepEqual(cargoArgs("test"), [
    "test",
    "--no-default-features",
    "--lib",
  ]);
  assert.deepEqual(cargoArgs("test", ["walnut", "proxy_manager"]), [
    "test",
    "--no-default-features",
    "--lib",
    "--",
    "walnut",
    "proxy_manager",
  ]);
  assert.throws(() => cargoArgs("build"), /unknown mode/);
});

test("an unoptimised build gets more jobs from the same memory", () => {
  assert.equal(cargoJobs(8 * GB, 8, DEBUG_MEMORY), 6);
  assert.equal(cargoJobs(8 * GB, 8), 2);
  assert.equal(cargoJobs(2 * GB, 8, DEBUG_MEMORY), 1);
  assert.equal(cargoJobs(64 * GB, 4, DEBUG_MEMORY), 4);
});
