import assert from "node:assert/strict";
import { test } from "node:test";
import { PROFILE_SEARCH_FIELDS } from "./profile-search.ts";
import {
  indexAccountsByProfile,
  SMART_TAG_IDS,
  smartTagIds,
  smartTagsFor,
  smartTagsIndex,
  tagHue,
} from "./smart-tags.ts";

const DAY = 86_400;
const now = Date.UTC(2026, 0, 31);
const nowS = Math.floor(now / 1000);

const accounts = indexAccountsByProfile([
  {
    site: "https://www.facebook.com/",
    has_totp: true,
    status: "active",
    profile_ids: ["p1"],
  },
  {
    site: "google.com",
    has_totp: false,
    status: "banned",
    profile_ids: ["p1", "p2"],
  },
]);

const ctx = {
  accountsByProfile: accounts,
  leakScores: {
    p1: { score: 95, at: nowS },
    p2: { score: 70, at: nowS },
    p3: { score: 40, at: nowS },
  },
  hostOs: "windows",
  now,
};

const ids = (profile) => smartTagsFor(profile, ctx).map((t) => t.id);

test("proxy, accounts, 2FA, ban and leak score", () => {
  const tags = smartTagsFor(
    {
      id: "p1",
      browser: "camoufox",
      proxy_id: "x",
      created_at: nowS - 10 * DAY,
      last_launch: nowS - DAY,
    },
    ctx,
  );
  assert.deepEqual(
    tags.map((t) => t.id),
    ["accounts", "banned", "2fa", "leakok"],
  );
  assert.equal(tags[0].params.count, 2);
  assert.equal(tags[0].params.sites, "facebook.com, google.com");
  assert.deepEqual(
    ids({
      id: "p2",
      proxy_id: "x",
      created_at: nowS - 10 * DAY,
      last_launch: nowS,
    }),
    ["accounts", "banned", "leakwarn"],
  );
  assert.deepEqual(
    ids({ id: "p3", created_at: nowS - 10 * DAY, last_launch: nowS }),
    ["noproxy", "leakbad"],
  );
});

test("new and cold profiles", () => {
  assert.deepEqual(ids({ id: "n", vpn_id: "v", created_at: nowS - DAY }), [
    "new",
  ]);
  const cold = smartTagsFor(
    {
      id: "c",
      vpn_id: "v",
      created_at: nowS - 90 * DAY,
      last_launch: nowS - 40 * DAY,
    },
    ctx,
  );
  assert.deepEqual(
    cold.map((t) => t.id),
    ["cold"],
  );
  assert.equal(cold[0].params.days, 40);
  assert.deepEqual(
    ids({ id: "never", vpn_id: "v", created_at: nowS - 31 * DAY }),
    ["cold"],
  );
  assert.deepEqual(
    ids({ id: "e", vpn_id: "v", ephemeral: true, created_at: nowS - DAY }),
    [],
  );
});

test("fingerprint options and cross-OS", () => {
  const tags = smartTagsFor(
    {
      id: "p2",
      browser: "camoufox",
      proxy_id: "x",
      created_at: nowS - 10 * DAY,
      last_launch: nowS,
      camoufox_config: { os: "macos", randomize_fingerprint_on_launch: true },
    },
    { ...ctx, leakScores: {} },
  );
  const random = tags.find((t) => t.id === "randomfp");
  assert.equal(random.tone, "warn", "random with accounts is a warning");
  const cross = tags.find((t) => t.id === "crossos");
  assert.equal(cross.params.os, "macOS");
  assert.equal(cross.params.host, "Windows");
});

test("index and ids", () => {
  const index = smartTagsIndex(
    [{ id: "z", created_at: nowS - 10 * DAY, last_launch: nowS }],
    ctx,
  );
  assert.deepEqual(smartTagIds(index).get("z"), ["noproxy"]);
});

test("tag hues are stable and spread", () => {
  assert.equal(tagHue("Farm"), tagHue(" farm "));
  assert.ok(tagHue("us") % 15 === 0);
  const hues = new Set(
    ["us", "de", "fb", "tiktok", "farm", "ads", "seo", "shop"].map(tagHue),
  );
  assert.ok(hues.size >= 5);
});

test("the search knows every smart tag", () => {
  const field = PROFILE_SEARCH_FIELDS.find((f) => f.key === "smart");
  assert.deepEqual([...field.values], [...SMART_TAG_IDS]);
});

test("a Walnut profile reads its own settings and is never cross-OS", () => {
  assert.deepEqual(
    ids({
      id: "w",
      browser: "walnut",
      proxy_id: "x",
      created_at: nowS - 10 * DAY,
      last_launch: nowS,
      walnut_config: { randomize_fingerprint_on_launch: true },
      // A stray Wayfern config must not make a Walnut device look cross-OS.
      wayfern_config: { os: "macos" },
    }),
    ["randomfp"],
  );
});
