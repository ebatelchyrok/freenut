import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cargoJobs, needsFrontendBuild, sourceHash } from "./fast-build.mjs";

function project() {
  const root = mkdtempSync(join(tmpdir(), "freenut-fast-"));
  mkdirSync(join(root, "src", "app"), { recursive: true });
  mkdirSync(join(root, "public"));
  mkdirSync(join(root, "dist"));
  writeFileSync(join(root, "src", "app", "page.tsx"), "export default 1;");
  writeFileSync(join(root, "public", "a.txt"), "a");
  writeFileSync(join(root, "package.json"), "{}");
  return root;
}

test("the frontend is rebuilt only when its inputs change", () => {
  const root = project();
  try {
    const first = sourceHash(root);
    assert.equal(sourceHash(root), first);
    // no dist yet / no stamp: build
    assert.equal(needsFrontendBuild(root, first), true);
    writeFileSync(join(root, "dist", "index.html"), "<html>");
    assert.equal(needsFrontendBuild(root, first), true);
    writeFileSync(join(root, "dist", ".freenut-source-hash"), `${first}\n`);
    assert.equal(needsFrontendBuild(root, first), false);
    writeFileSync(join(root, "src", "app", "page.tsx"), "export default 2;");
    assert.notEqual(sourceHash(root), first);
    assert.equal(needsFrontendBuild(root), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Rust, build output and node_modules do not trigger a frontend build", () => {
  const root = project();
  try {
    const first = sourceHash(root);
    mkdirSync(join(root, "src", "node_modules"));
    writeFileSync(join(root, "src", "node_modules", "x.js"), "x");
    mkdirSync(join(root, "src-tauri"));
    writeFileSync(join(root, "src-tauri", "main.rs"), "fn main(){}");
    assert.equal(sourceHash(root), first);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rustc jobs follow free memory and never drop below one", () => {
  const GB = 1024 ** 3;
  assert.equal(cargoJobs(32 * GB, 8), 8);
  assert.equal(cargoJobs(10 * GB, 16), 4);
  assert.equal(cargoJobs(2 * GB, 16), 1);
});
