import assert from "node:assert/strict";
import test from "node:test";
import {
  ACHIEVEMENTS,
  achievementProgress,
  CLUB_STORAGE_KEY,
  clubRank,
  countDistinctTags,
  evaluateAchievements,
  isNightOwlHour,
  loadUnlockRecord,
  saveUnlockRecord,
} from "./achievements.ts";

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, value),
  };
}

test("badge ids are unique and goals positive", () => {
  assert.equal(
    new Set(ACHIEVEMENTS.map((a) => a.id)).size,
    ACHIEVEMENTS.length,
  );
  for (const a of ACHIEVEMENTS) assert.ok(a.goal > 0, a.id);
});

test("only the metrics present are judged, and badges stay earned", () => {
  const now = new Date("2026-01-02T03:04:05Z");
  const first = evaluateAchievements({ profiles: 12 }, {}, now);
  assert.deepEqual(
    first.unlocked.map((a) => a.id),
    ["firstAcorn", "squirrelFarm"],
  );
  assert.equal(first.record.firstAcorn, now.toISOString());
  // A later partial view with fewer profiles takes nothing back.
  const second = evaluateAchievements(
    { profiles: 0, accounts: 10 },
    first.record,
    now,
  );
  assert.deepEqual(
    second.unlocked.map((a) => a.id),
    ["keyKeeper"],
  );
  assert.ok(second.record.squirrelFarm);
});

test("boolean metrics count as one", () => {
  const { unlocked } = evaluateAchievements(
    { funTheme: true, nightOwl: false },
    {},
  );
  assert.deepEqual(
    unlocked.map((a) => a.id),
    ["stylish"],
  );
  const night = ACHIEVEMENTS.find((a) => a.id === "nightShift");
  assert.deepEqual(achievementProgress(night, { nightOwl: true }), {
    current: 1,
    goal: 1,
    done: true,
  });
});

test("progress is capped at the goal", () => {
  const grove = ACHIEVEMENTS.find((a) => a.id === "oakGrove");
  assert.deepEqual(achievementProgress(grove, { profiles: 250 }), {
    current: 100,
    goal: 100,
    done: true,
  });
  assert.equal(achievementProgress(grove, {}).current, 0);
});

test("ranks follow the badge count", () => {
  assert.equal(clubRank({}).rank.id, "sprout");
  const three = Object.fromEntries(
    ACHIEVEMENTS.slice(0, 3).map((a) => [a.id, "x"]),
  );
  const rank = clubRank(three);
  assert.equal(rank.rank.id, "squirrel");
  assert.equal(rank.count, 3);
  assert.equal(rank.next.id, "forester");
  const all = Object.fromEntries(ACHIEVEMENTS.map((a) => [a.id, "x"]));
  assert.equal(clubRank(all).rank.id, "legend");
  assert.equal(clubRank(all).next, null);
});

test("night owl hours", () => {
  assert.equal(isNightOwlHour(new Date(2026, 0, 1, 2, 0)), true);
  assert.equal(isNightOwlHour(new Date(2026, 0, 1, 4, 59)), true);
  assert.equal(isNightOwlHour(new Date(2026, 0, 1, 5, 0)), false);
  assert.equal(isNightOwlHour(new Date(2026, 0, 1, 23, 0)), false);
});

test("the record survives storage and ignores junk", () => {
  const storage = memoryStorage();
  assert.equal(loadUnlockRecord(storage), null);
  saveUnlockRecord(storage, { firstAcorn: "2026-01-01T00:00:00.000Z" });
  assert.deepEqual(loadUnlockRecord(storage), {
    firstAcorn: "2026-01-01T00:00:00.000Z",
  });
  const junk = memoryStorage({
    [CLUB_STORAGE_KEY]: JSON.stringify({
      firstAcorn: 5,
      nope: "x",
      stylish: "y",
    }),
  });
  assert.deepEqual(loadUnlockRecord(junk), { stylish: "y" });
  assert.equal(
    loadUnlockRecord(memoryStorage({ [CLUB_STORAGE_KEY]: "{" })),
    null,
  );
  assert.equal(loadUnlockRecord(undefined), null);
});

test("tags are counted once regardless of case", () => {
  assert.equal(
    countDistinctTags([
      { tags: ["FB", " fb ", "Warm"] },
      { tags: null },
      { tags: ["warm", ""] },
    ]),
    2,
  );
});
