import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { importLib } from "./ts-test-loader.mjs";

const {
  applyRealProfile,
  chromeUserAgent,
  fontList,
  formatShare,
  GPU_PRESETS,
  getNumber,
  gpuChoices,
  gpuName,
  gpuOf,
  gpuShare,
  hardwareShare,
  majorOf,
  majorOfUserAgent,
  noiseOn,
  osOfUserAgent,
  parseFontText,
  parseFp,
  randomRealProfile,
  screenFor,
  screenPresets,
  screenShare,
  setGpu,
  setHardware,
  setNoise,
  setPath,
  setWindowsVersion,
  windowsVersionOf,
} = await importLib("walnut-fingerprint");

test("setPath is immutable and prunes empty objects", () => {
  const fp = { navigator: { hardwareConcurrency: 8, hideWebdriver: true } };
  const a = setPath(fp, ["navigator", "hardwareConcurrency"], undefined);
  assert.equal(fp.navigator.hardwareConcurrency, 8);
  assert.deepEqual(a, { navigator: { hideWebdriver: true } });
  const b = setPath({ webgl: { vendor: "x" } }, ["webgl"], undefined);
  assert.deepEqual(b, {});
  assert.deepEqual(setPath({}, ["noise", "canvas"], true), {
    noise: { canvas: true },
  });
});

test("parseFp rejects non-objects", () => {
  assert.equal(parseFp(undefined), null);
  assert.equal(parseFp("[]"), null);
  assert.equal(parseFp("nope"), null);
  assert.deepEqual(parseFp('{"seed":"1"}'), { seed: "1" });
});

test("user agents and versions", () => {
  assert.equal(majorOf("156.0.8078.79"), 156);
  assert.equal(majorOf("abc"), null);
  const ua = chromeUserAgent("windows", 157);
  assert.match(ua, /Windows NT 10\.0; Win64; x64/);
  assert.equal(majorOfUserAgent(ua), 157);
  assert.equal(osOfUserAgent(ua), "windows");
  assert.equal(osOfUserAgent(chromeUserAgent("macos", 157)), "macos");
  assert.equal(osOfUserAgent(chromeUserAgent("linux", 157)), "linux");
});

test("Windows 10 / 11 map to platformVersion", () => {
  let fp = setWindowsVersion({}, "11");
  assert.equal(windowsVersionOf(fp), "11");
  fp = setWindowsVersion(fp, "10");
  assert.equal(windowsVersionOf(fp), "10");
  assert.deepEqual(setWindowsVersion(fp, null), {});
});

test("GPU presets are unique and round-trip", () => {
  for (const [os, list] of Object.entries(GPU_PRESETS)) {
    const ids = new Set(list.map((g) => g.id));
    assert.equal(ids.size, list.length, os);
    const renderers = new Set(list.map((g) => g.webgl.renderer));
    assert.equal(renderers.size, list.length, os);
    for (const gpu of list) {
      assert.ok(gpu.webgl.vendor.startsWith("Google Inc. ("), gpu.id);
      assert.ok(gpu.webgl.renderer.startsWith("ANGLE ("), gpu.id);
      const fp = setGpu({}, gpu);
      assert.equal(gpuOf(fp, os)?.id, gpu.id);
      assert.deepEqual(setGpu(fp, null), {});
    }
  }
  assert.equal(
    gpuName(GPU_PRESETS.windows[2].webgl.renderer),
    "NVIDIA GeForce RTX 4060 Ti",
  );
  assert.equal(gpuName(GPU_PRESETS.macos[1].webgl.renderer), "Apple M2");
  assert.equal(
    gpuName(GPU_PRESETS.linux[0].webgl.renderer),
    "Intel(R) UHD Graphics 620",
  );
});

test("Windows GPU strings follow Chrome's D3D11 format", () => {
  const gpu = GPU_PRESETS.windows.find((g) => g.id === "w-nv-4060ti");
  assert.equal(
    gpu.webgl.renderer,
    "ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Ti (0x00002788) Direct3D11 vs_5_0 ps_5_0, D3D11)",
  );
  assert.equal(gpu.webgl.vendor, "Google Inc. (NVIDIA)");
});

test("screens keep the area the OS reserves", () => {
  assert.equal(screenFor("windows", 1920, 1080).availHeight, 1032);
  assert.equal(screenFor("linux", 1920, 1080).availTop, 32);
  assert.equal(screenFor("linux", 1920, 1080).availHeight, 1048);
  assert.equal(screenFor("macos", 1440, 900).availHeight, 875);
});

test("noise and hardware switches", () => {
  let fp = setNoise({}, "canvas", true);
  assert.equal(noiseOn(fp, "canvas"), true);
  assert.equal(noiseOn(fp, "audio"), false);
  fp = setHardware(fp, "hardwareConcurrency", 12);
  assert.equal(getNumber(fp, ["navigator", "hardwareConcurrency"]), 12);
  fp = setHardware(fp, "hardwareConcurrency", undefined);
  assert.equal(fp.navigator, undefined);
});

test("font text parsing", () => {
  assert.deepEqual(parseFontText("Arial, arial\nCalibri;  Segoe UI\n\n"), [
    "Arial",
    "Calibri",
    "Segoe UI",
  ]);
  assert.equal(fontList({}), null);
  assert.deepEqual(fontList({ fonts: ["A", 1, "B"] }), ["A", "B"]);
});

const OSES = ["windows", "macos", "linux"];

function seeded(seed) {
  let x = seed;
  return () => {
    x = (x * 1664525 + 1013904223) % 4294967296;
    return x / 4294967296;
  };
}

test("both copies of the real catalog are identical", () => {
  const a = readFileSync(
    new URL("./walnut-real-catalog.json", import.meta.url),
    "utf8",
  );
  const b = readFileSync(
    new URL(
      "../../engines/walnut/fingerprint/real-catalog.json",
      import.meta.url,
    ),
    "utf8",
  );
  assert.equal(a, b);
});

test("GPU choices start with the measured GPUs and have unique labels", () => {
  for (const os of OSES) {
    const list = gpuChoices(os);
    assert.ok(list.length >= 20, `${os} has ${list.length} GPUs`);
    assert.equal(new Set(list.map((g) => g.label)).size, list.length);
    assert.equal(new Set(list.map((g) => g.id)).size, list.length);
    assert.ok(gpuShare(os, list[0].webgl.renderer) > 0);
    // most common first
    assert.ok(
      gpuShare(os, list[0].webgl.renderer) >=
        gpuShare(os, list[5].webgl.renderer),
    );
  }
  // a catalog GPU is recognised again after being written to a fingerprint
  const g = gpuChoices("windows")[3];
  assert.equal(gpuOf(setGpu({}, g), "windows")?.label, g.label);
});

test("screen presets list real sizes first and know their share", () => {
  const [w, h] = screenPresets("windows")[0];
  assert.deepEqual([w, h], [1920, 1080]);
  assert.ok(screenShare("windows", w, h) > 0.1);
  assert.equal(screenShare("windows", 123, 45), 0);
  assert.ok(hardwareShare("windows", 8, 16) > 0.05);
  assert.equal(hardwareShare("windows", 2, 32), 0);
  assert.equal(formatShare(0.123), "12%");
  assert.equal(formatShare(0.0042), "0.4%");
  assert.equal(formatShare(0.00001), "<0.1%");
});

test("a random real profile follows the distribution and the host limits", () => {
  const rnd = seeded(7);
  let top = 0;
  const n = 2000;
  for (let i = 0; i < n; i++) {
    const p = randomRealProfile("windows", rnd, { cpus: 8, memoryGb: 16 });
    assert.ok(p.gpu && p.screen && p.cores && p.memory);
    assert.ok(p.cores <= 8 && p.memory <= 16);
    assert.ok(hardwareShare("windows", p.cores, p.memory) > 0);
    if (p.screen[0] === 1920 && p.screen[1] === 1080) top++;
  }
  // 1920x1080 is ~26% of real Windows PCs
  assert.ok(top / n > 0.18 && top / n < 0.36, `top share ${top / n}`);
  const fp = applyRealProfile(
    {},
    "windows",
    randomRealProfile("windows", seeded(1)),
  );
  assert.ok(fp.webgl && fp.webgpu && fp.screen && fp.navigator);
});

test("random hardware never exceeds constrained hosts without matching catalog entries", () => {
  for (const os of ["windows", "macos", "linux"]) {
    const p = randomRealProfile(os, seeded(3), { cpus: 1, memoryGb: 2 });
    assert.equal(p.cores, null);
    assert.equal(p.memory, null);
    const fp = applyRealProfile({}, os, p);
    assert.equal(
      getNumber(fp, ["navigator", "hardwareConcurrency"]),
      undefined,
    );
    assert.equal(getNumber(fp, ["navigator", "deviceMemory"]), undefined);
  }
});
