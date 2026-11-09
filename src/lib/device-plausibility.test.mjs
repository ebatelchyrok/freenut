import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { importLib } from "./ts-test-loader.mjs";

const { deviceProblems, isPlausibleDevice } = await importLib(
  "device-plausibility",
);
const { randomRealProfile } = await importLib("walnut-fingerprint");
const { checkFingerprint, describeGpu } = await importLib(
  "camoufox-fingerprint",
);

const CATALOG = JSON.parse(
  readFileSync(new URL("./walnut-real-catalog.json", import.meta.url), "utf8"),
);
const OSES = ["windows", "macos", "linux"];

/** A seeded generator, so a failing draw can be replayed. */
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const metal = (chip) =>
  `ANGLE (Apple, ANGLE Metal Renderer: ${chip}, Unspecified Version)`;
const d3d = (vendor, card) =>
  `ANGLE (${vendor}, ${card} Direct3D11 vs_5_0 ps_5_0, D3D11)`;
const claimOf = (p) => ({
  renderer: p.gpu?.webgl.renderer,
  cores: p.cores,
  memory: p.memory,
  screenWidth: p.screen?.[0],
});

test("Apple chips have fixed core counts and at least 8 GB", () => {
  assert.ok(isPlausibleDevice({ renderer: metal("Apple M1"), cores: 8 }));
  assert.deepEqual(deviceProblems({ renderer: metal("Apple M1"), cores: 4 }), [
    { kind: "cores", expected: "8", suggested: 8 },
  ]);
  assert.ok(isPlausibleDevice({ renderer: metal("Apple M1 Pro"), cores: 10 }));
  assert.ok(!isPlausibleDevice({ renderer: metal("Apple M1 Pro"), cores: 12 }));
  assert.ok(isPlausibleDevice({ renderer: metal("Apple M3 Max"), cores: 16 }));
  // A chip newer than the table still has 8 cores or more.
  assert.ok(!isPlausibleDevice({ renderer: metal("Apple M5"), cores: 4 }));
  assert.ok(isPlausibleDevice({ renderer: metal("Apple M5"), cores: 10 }));
  assert.deepEqual(
    deviceProblems({ renderer: "Apple M2, or similar", cores: 8, memory: 4 }),
    [{ kind: "memory", min: 8 }],
  );
});

test("Intel integrated graphics limit cores, memory and screens", () => {
  const xe = d3d("Intel", "Intel(R) Iris(R) Xe Graphics");
  assert.deepEqual(deviceProblems({ renderer: xe, cores: 4 }), [
    { kind: "cores", expected: "8–20", suggested: 8 },
  ]);
  assert.ok(isPlausibleDevice({ renderer: xe, cores: 12, memory: 16 }));
  assert.ok(!isPlausibleDevice({ renderer: xe, cores: 8, memory: 4 }));
  const uhd620 = d3d("Intel", "Intel(R) UHD Graphics 620");
  assert.ok(isPlausibleDevice({ renderer: uhd620, cores: 8 }));
  assert.ok(!isPlausibleDevice({ renderer: uhd620, cores: 16 }));
  const uhd630 = d3d("Intel", "Intel(R) UHD Graphics 630");
  assert.ok(isPlausibleDevice({ renderer: uhd630, cores: 16 }));
  const hd4000 = d3d("Intel", "Intel(R) HD Graphics 4000");
  assert.deepEqual(deviceProblems({ renderer: hd4000, screenWidth: 3840 }), [
    { kind: "screen", max: 2560 },
  ]);
  assert.ok(
    isPlausibleDevice({ renderer: hd4000, cores: 4, screenWidth: 1920 }),
  );
});

test("discrete cards need a matching CPU, unknown ones pass", () => {
  const rtx4090 = d3d("NVIDIA", "NVIDIA GeForce RTX 4090 (0x00002684)");
  assert.deepEqual(deviceProblems({ renderer: rtx4090, cores: 2 }), [
    { kind: "cores", expected: "≥ 6", suggested: 6 },
  ]);
  assert.ok(isPlausibleDevice({ renderer: rtx4090, cores: 16, memory: 32 }));
  const rtx3060 = d3d("NVIDIA", "NVIDIA GeForce RTX 3060 (0x00002504)");
  assert.ok(!isPlausibleDevice({ renderer: rtx3060, cores: 2 }));
  assert.ok(isPlausibleDevice({ renderer: rtx3060, cores: 4 }));
  const gtx980 = d3d("NVIDIA", "NVIDIA GeForce GTX 980");
  assert.ok(isPlausibleDevice({ renderer: gtx980, cores: 2 }));
  assert.ok(isPlausibleDevice({ renderer: "Future GPU 9000", cores: 1 }));
  const swiftshader =
    "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)";
  assert.ok(isPlausibleDevice({ renderer: swiftshader, cores: 64 }));
  assert.deepEqual(deviceProblems({ renderer: null, cores: 3 }), []);
});

test("every random Walnut profile is a machine that exists", () => {
  for (const os of OSES) {
    const rnd = seeded(1 + OSES.indexOf(os));
    for (let i = 0; i < 1500; i += 1) {
      const claim = claimOf(randomRealProfile(os, rnd));
      assert.deepEqual(
        deviceProblems(claim),
        [],
        `${os} #${i}: ${JSON.stringify(claim)}`,
      );
    }
  }
});

test("the catalog keeps nearly all GPU weight after the checks", () => {
  for (const os of OSES) {
    const { gpus, coresMemory } = CATALOG[os];
    const total = gpus.reduce((sum, g) => sum + g.weight, 0);
    const kept = gpus
      .filter((g) =>
        coresMemory.some((p) =>
          isPlausibleDevice({
            renderer: g.renderer,
            cores: p.cores,
            memory: p.memory,
          }),
        ),
      )
      .reduce((sum, g) => sum + g.weight, 0);
    assert.ok(kept / total > 0.99, `${os}: ${kept} of ${total}`);
  }
});

test("a small host gets a small machine that still exists", () => {
  for (const os of OSES) {
    const rnd = seeded(100 + OSES.indexOf(os));
    for (let i = 0; i < 300; i += 1) {
      const p = randomRealProfile(os, rnd, { cpus: 4, memoryGb: 8 });
      if (p.cores !== null) assert.ok(p.cores <= 4, `${os} cores ${p.cores}`);
      if (p.memory !== null) {
        assert.ok(p.memory <= 8, `${os} memory ${p.memory}`);
      }
      assert.deepEqual(deviceProblems(claimOf(p)), [], `${os} #${i}`);
    }
  }
});

test("the Camoufox check flags a GPU and CPU no machine combines", () => {
  const ctx = { os: "windows", geoAuto: true };
  const map = {
    "webGl:vendor": "Google Inc. (Intel)",
    "webGl:renderer": d3d("Intel", "Intel(R) Iris(R) Xe Graphics"),
    "navigator.hardwareConcurrency": 2,
  };
  const issue = checkFingerprint(map, ctx).find((i) => i.id === "gpuCores");
  assert.ok(issue, "gpuCores is reported");
  assert.deepEqual(issue.params, {
    gpu: "Intel(R) Iris(R) Xe Graphics",
    cores: 2,
    expected: "8–20",
  });
  const fixed = issue.fix(map);
  assert.equal(fixed["navigator.hardwareConcurrency"], 8);
  assert.ok(!checkFingerprint(fixed, ctx).some((i) => i.id === "gpuCores"));

  const screen = checkFingerprint(
    {
      ...map,
      "webGl:renderer": d3d("Intel", "Intel(R) HD Graphics 4000"),
      "navigator.hardwareConcurrency": 4,
      "screen.width": 3840,
      "screen.height": 2160,
    },
    ctx,
  ).find((i) => i.id === "gpuScreen");
  assert.ok(screen, "gpuScreen is reported");
  assert.equal(screen.action, "pickWebgl");
  assert.equal(screen.params.max, 2560);
});

test("GPU names keep their own brackets", () => {
  assert.equal(
    describeGpu(d3d("Intel", "Intel(R) UHD Graphics 620")),
    "Intel(R) UHD Graphics 620",
  );
  assert.equal(
    describeGpu(d3d("AMD", "AMD Radeon(TM) Graphics")),
    "AMD Radeon(TM) Graphics",
  );
  assert.equal(
    describeGpu(d3d("NVIDIA", "NVIDIA GeForce RTX 3060 (0x00002504)")),
    "NVIDIA GeForce RTX 3060",
  );
  assert.equal(describeGpu(metal("Apple M1")), "Apple M1");
  assert.equal(
    describeGpu(
      "ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)",
    ),
    "Mesa Intel(R) UHD Graphics 620 (KBL GT2)",
  );
});
