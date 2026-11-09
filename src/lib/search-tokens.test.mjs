import assert from "node:assert/strict";
import test from "node:test";
import { deviceInfoOf, deviceLine, shortGpu } from "./device-line.ts";
import {
  chipState,
  formatToken,
  removeKey,
  splitQuery,
  toggleChip,
  usesKey,
} from "./search-tokens.ts";

test("splitQuery keeps quoted values together", () => {
  assert.deepEqual(splitQuery('tag:"two words"  name:x'), [
    'tag:"two words"',
    "name:x",
  ]);
});

test("formatToken quotes when needed", () => {
  assert.equal(formatToken("tag", "shop"), "tag:shop");
  assert.equal(formatToken("tag", "two words", true), '-tag:"two words"');
  assert.equal(formatToken("tag", "none"), 'tag:"none"');
});

test("toggleChip adds, flips and removes", () => {
  let q = toggleChip("name:bob", "tag", "shop");
  assert.equal(q, "name:bob tag:shop");
  assert.equal(chipState(q, "tag", "SHOP"), "include");
  q = toggleChip(q, "tag", "shop", "exclude");
  assert.equal(q, "name:bob -tag:shop");
  assert.equal(chipState(q, "tag", "shop"), "exclude");
  q = toggleChip(q, "tag", "shop", "exclude");
  assert.equal(q, "name:bob");
});

test("aliases and != count as the same chip", () => {
  assert.equal(chipState("tags:shop", "tag", "shop", ["tags"]), "include");
  assert.equal(chipState("tag!=shop", "tag", "shop"), "exclude");
  assert.equal(toggleChip("tags:shop", "tag", "shop", "include", ["tags"]), "");
});

test("dangling or is cleaned up", () => {
  assert.equal(toggleChip("tag:a or tag:b", "tag", "b"), "tag:a");
  assert.equal(toggleChip("tag:a or tag:b", "tag", "a"), "tag:b");
});

test("removeKey and usesKey", () => {
  assert.equal(removeKey("smart:new tag:a x", ["smart", "auto"]), "tag:a x");
  assert.equal(usesKey("-smart:new", ["smart"]), true);
  assert.equal(usesKey("hello", ["smart"]), false);
});

test("shortGpu trims ANGLE and vendor noise", () => {
  assert.equal(
    shortGpu(
      "ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00003EA0) Direct3D11 vs_5_0 ps_5_0, D3D11)",
    ),
    "Intel UHD 620",
  );
  assert.equal(
    shortGpu(
      "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)",
    ),
    "NVIDIA GeForce RTX 3060",
  );
  assert.equal(
    shortGpu("ANGLE Metal Renderer: Apple M1, Unspecified Version"),
    "Apple M1",
  );
  assert.equal(
    shortGpu("Mesa Intel(R) UHD Graphics 620 (KBL GT2)"),
    "Intel UHD 620",
  );
  assert.equal(shortGpu(""), "");
});

test("deviceLine reads Camoufox and Walnut fingerprints", () => {
  const camoufox = {
    camoufox_config: {
      os: "windows",
      fingerprint: JSON.stringify({
        "screen.width": 1920,
        "screen.height": 1080,
        "navigator.hardwareConcurrency": 8,
        "webGl:renderer":
          "ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)",
      }),
    },
  };
  assert.equal(
    deviceLine(deviceInfoOf(camoufox)),
    "Windows · 1920×1080 · 8 CPU · Intel UHD 620",
  );
  const walnut = {
    walnut_config: {
      fingerprint: JSON.stringify({
        screen: { width: 1440, height: 900 },
        navigator: {
          hardwareConcurrency: 8,
          userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        },
        webgl: {
          renderer: "ANGLE Metal Renderer: Apple M1, Unspecified Version",
        },
      }),
    },
  };
  assert.equal(
    deviceLine(deviceInfoOf(walnut)),
    "macOS · 1440×900 · 8 CPU · Apple M1",
  );
  assert.equal(deviceLine(deviceInfoOf({})), "");
  assert.equal(
    deviceInfoOf({ camoufox_config: { fingerprint: "{bad" } }),
    null,
  );
});
