import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRobotScenario,
  cookieGain,
  defaultRobotSettings,
  estimateMinutes,
  normalizeRobotSettings,
  normalizeSite,
  REGION_PRESETS,
  ROBOT_REGIONS,
} from "./cookie-robot.ts";

const LABELS = {
  name: "Cookie Robot",
  cookiesBefore: "before",
  search: "search",
  visit: "visit",
  target: "target",
  cookiesAfter: "after",
  pause: "pause",
};

test("every region has sites and queries", () => {
  for (const region of ROBOT_REGIONS) {
    const preset = REGION_PRESETS[region];
    assert.ok(preset.sites.length >= 8, region);
    assert.ok(preset.queries.length >= 8, region);
    for (const site of preset.sites) assert.match(site, /^https:\/\//);
  }
});

test("scenario counts cookies, searches, browses and visits the target", () => {
  const settings = {
    ...defaultRobotSettings("de"),
    targetSite: "example.com",
    searches: 2,
    visits: 4,
  };
  const scenario = buildRobotScenario(settings, LABELS);
  const types = scenario.steps.map((s) => s.type);
  assert.deepEqual(types, [
    "count_cookies",
    "loop",
    "loop",
    "browse_site",
    "count_cookies",
    "log",
  ]);
  assert.equal(scenario.steps[1].times, 2);
  assert.equal(scenario.steps[1].steps[0].type, "search_web");
  assert.equal(scenario.steps[1].steps[0].query, "{{pick_line:queries}}");
  assert.equal(scenario.steps[2].steps[0].url, "{{pick_line:sites}}");
  assert.equal(scenario.variables.target_site, "https://example.com");
  assert.ok(scenario.variables.sites.includes("https://www.spiegel.de"));
  const ids = new Set();
  const walk = (steps) => {
    for (const s of steps) {
      assert.ok(!ids.has(s.id));
      ids.add(s.id);
      walk(s.steps ?? []);
    }
  };
  walk(scenario.steps);
});

test("no queries or visits leave those loops out", () => {
  const settings = {
    ...defaultRobotSettings(),
    queries: "",
    visits: 0,
  };
  const types = buildRobotScenario(settings, LABELS).steps.map((s) => s.type);
  assert.deepEqual(types, ["count_cookies", "count_cookies", "log"]);
});

test("stored settings are repaired", () => {
  const fixed = normalizeRobotSettings({
    region: "mars",
    visits: 999,
    minSeconds: 50,
    maxSeconds: 10,
    engine: "altavista",
    concurrency: 0,
  });
  assert.equal(fixed.region, "world");
  assert.equal(fixed.visits, 50);
  assert.equal(fixed.maxSeconds, 50);
  assert.equal(fixed.engine, "google");
  assert.equal(fixed.concurrency, 1);
  assert.equal(normalizeRobotSettings(null).intensity, "normal");
});

test("helpers", () => {
  assert.equal(normalizeSite("bbc.com"), "https://bbc.com");
  assert.equal(normalizeSite("http://x.org/a"), "http://x.org/a");
  assert.deepEqual(cookieGain({ cookies_before: "3", cookies_after: "41" }), {
    before: 3,
    after: 41,
  });
  assert.equal(cookieGain({}), null);
  const minutes = estimateMinutes(defaultRobotSettings());
  assert.ok(minutes >= 5 && minutes <= 30, String(minutes));
});
