import assert from "node:assert/strict";
import test from "node:test";
import { importLib } from "./ts-test-loader.mjs";

const {
  applyOs,
  applyResolution,
  checkFingerprint,
  describeGpu,
  fingerprintScore,
  fitWindow,
  gpuLooksNative,
  parseFingerprint,
  setKey,
  timezoneOffsetHours,
  userAgentFor,
  withFirefoxVersion,
} = await importLib("camoufox-fingerprint");

const WIN = {
  "navigator.userAgent": userAgentFor("windows", 135),
  "navigator.platform": "Win32",
  "navigator.oscpu": "Windows NT 10.0; Win64; x64",
  "navigator.hardwareConcurrency": 8,
  "navigator.maxTouchPoints": 0,
  "screen.width": 1920,
  "screen.height": 1080,
  "screen.availWidth": 1920,
  "screen.availHeight": 1032,
  "screen.colorDepth": 24,
  "webGl:vendor": "Google Inc. (NVIDIA)",
  "webGl:renderer":
    "ANGLE (NVIDIA, NVIDIA GeForce GTX 980 Direct3D11 vs_5_0 ps_5_0), or similar",
  "webGl:parameters": {},
  fonts: ["Arial", "Segoe UI", "Calibri"],
  timezone: "Europe/Berlin",
  "locale:language": "de",
  "geolocation:longitude": 13.4,
  "geolocation:latitude": 52.5,
};

test("a coherent Windows fingerprint passes with a perfect score", () => {
  const issues = checkFingerprint(WIN, {
    os: "windows",
    firefoxVersion: 135,
    geoAuto: false,
  });
  assert.deepEqual(
    issues.map((i) => i.id),
    [],
  );
  assert.equal(fingerprintScore(issues), 100);
});

test("a Mac user agent on a Windows profile is an error the fix repairs", () => {
  const map = {
    ...WIN,
    "navigator.userAgent": userAgentFor("macos", 135),
    "navigator.platform": "MacIntel",
  };
  const issues = checkFingerprint(map, {
    os: "windows",
    firefoxVersion: 135,
    geoAuto: true,
  });
  const uaOs = issues.find((i) => i.id === "uaOs");
  assert.ok(uaOs);
  assert.equal(uaOs.level, "error");
  const fixed = uaOs.fix(map);
  assert.match(fixed["navigator.userAgent"], /Windows NT 10\.0/);
  assert.equal(fixed["navigator.platform"], "Win32");
  assert.equal(
    checkFingerprint(fixed, {
      os: "windows",
      firefoxVersion: 135,
      geoAuto: true,
    }).filter((i) => i.level === "error").length,
    0,
  );
});

test("the Firefox version follows the installed engine", () => {
  const issues = checkFingerprint(WIN, {
    os: "windows",
    firefoxVersion: 150,
    geoAuto: true,
  });
  const version = issues.find((i) => i.id === "uaVersion");
  assert.ok(version);
  assert.match(
    version.fix(WIN)["navigator.userAgent"],
    /rv:150\.0\) Gecko\/20100101 Firefox\/150\.0$/,
  );
  assert.equal(
    withFirefoxVersion(
      "Mozilla/5.0 (X11; Linux x86_64; rv:135.0) Gecko/20100101 Firefox/135.0",
      151,
    ),
    "Mozilla/5.0 (X11; Linux x86_64; rv:151.0) Gecko/20100101 Firefox/151.0",
  );
});

test("a window larger than its screen is caught and fitted", () => {
  const map = {
    ...WIN,
    "window.outerWidth": 2560,
    "window.outerHeight": 1400,
    "window.innerWidth": 2560,
    "window.innerHeight": 1300,
    "window.screenX": 300,
    "window.screenY": 0,
  };
  const issue = checkFingerprint(map, { os: "windows", geoAuto: true }).find(
    (i) => i.id === "window",
  );
  assert.ok(issue);
  const fixed = issue.fix(map);
  assert.ok(fixed["window.outerWidth"] <= 1920 + 16);
  assert.ok(fixed["window.outerHeight"] <= 1032 + 16);
  assert.ok(fixed["window.innerWidth"] <= fixed["window.outerWidth"]);
  assert.ok(fixed["window.innerHeight"] < fixed["window.outerHeight"]);
  assert.ok(
    !checkFingerprint(fixed, { os: "windows", geoAuto: true }).some(
      (i) => i.id === "window",
    ),
  );
});

test("changing the resolution keeps a maximized window maximized", () => {
  const map = {
    ...WIN,
    "window.outerWidth": 1936,
    "window.outerHeight": 1048,
    "window.innerWidth": 1920,
    "window.innerHeight": 960,
  };
  const next = applyResolution(map, "windows", 1366, 768);
  assert.equal(next["screen.width"], 1366);
  assert.equal(next["screen.availHeight"], 768 - 48);
  assert.equal(next["window.outerWidth"], 1366 + 16);
  assert.equal(next["window.innerWidth"], 1366);
  assert.ok(next["window.innerHeight"] < next["window.outerHeight"]);
  const fitted = fitWindow(
    { "screen.width": 1440, "screen.height": 900 },
    "macos",
  );
  assert.equal(fitted["screen.availHeight"], 875);
});

test("GPUs from another OS, foreign fonts and touch on a Mac are flagged", () => {
  const map = {
    ...WIN,
    "navigator.userAgent": userAgentFor("macos", 135),
    "navigator.platform": "MacIntel",
    "navigator.oscpu": "Intel Mac OS X 10.15",
    "navigator.maxTouchPoints": 5,
    "screen.colorDepth": 30,
  };
  const ids = checkFingerprint(map, { os: "macos", geoAuto: true }).map(
    (i) => i.id,
  );
  assert.ok(ids.includes("webglOs"));
  assert.ok(ids.includes("fontsOs"));
  assert.ok(ids.includes("touch"));
  assert.ok(!ids.includes("colorDepth"), "30-bit color is normal on Macs");
  assert.equal(gpuLooksNative("macos", "Apple", "Apple M1, or similar"), true);
  assert.equal(
    gpuLooksNative(
      "linux",
      "Google Inc. (Intel)",
      "ANGLE (Intel, Intel(R) HD Graphics Direct3D11 vs_5_0 ps_5_0)",
    ),
    false,
  );
  const pairs = [{ vendor: "Apple", renderer: "Apple M1, or similar" }];
  const withList = checkFingerprint(
    {
      ...map,
      "webGl:vendor": "Apple",
      "webGl:renderer": "Apple M1, or similar",
    },
    { os: "macos", geoAuto: true, webglPairs: pairs },
  ).map((i) => i.id);
  assert.ok(!withList.includes("webglOs"));
  assert.ok(withList.includes("webglPartial") === false);
});

test("a manual timezone far from the coordinates is a warning", () => {
  const map = { ...WIN, timezone: "America/New_York" };
  const ids = checkFingerprint(map, { os: "windows", geoAuto: false }).map(
    (i) => i.id,
  );
  assert.ok(ids.includes("timezoneGeo"));
  const auto = checkFingerprint(map, { os: "windows", geoAuto: true }).map(
    (i) => i.id,
  );
  assert.ok(
    !auto.includes("timezoneGeo"),
    "auto location is refreshed at launch",
  );
  assert.equal(timezoneOffsetHours("UTC"), 0);
  assert.equal(
    timezoneOffsetHours("Asia/Kolkata", new Date("2024-01-01T00:00:00Z")),
    5.5,
  );
  assert.equal(timezoneOffsetHours("Not/AZone"), null);
});

test("helpers keep unknown keys and drop emptied ones", () => {
  const map = parseFingerprint('{"custom:key": 1, "timezone": "UTC"}');
  assert.deepEqual(setKey(map, "timezone", ""), { "custom:key": 1 });
  assert.equal(parseFingerprint("[1]"), null);
  assert.equal(parseFingerprint("not json"), null);
  const mac = applyOs(
    {
      "navigator.userAgent": userAgentFor("windows", 140),
      "navigator.maxTouchPoints": 10,
    },
    "macos",
  );
  assert.match(
    mac["navigator.userAgent"],
    /Macintosh; Intel Mac OS X 10\.15; rv:140\.0/,
  );
  assert.equal(mac["navigator.maxTouchPoints"], 0);
  assert.equal(
    describeGpu(
      "ANGLE (NVIDIA, NVIDIA GeForce GTX 980 Direct3D11 vs_5_0 ps_5_0), or similar",
    ),
    "NVIDIA GeForce GTX 980",
  );
  assert.equal(describeGpu("Apple M1, or similar"), "Apple M1");
});
