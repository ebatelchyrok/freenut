import assert from "node:assert/strict";
import test from "node:test";
import {
  collectVariables,
  diffSteps,
  duplicateSteps,
  matchSteps,
  removeSteps,
  setEnabledFor,
  topLevelIndex,
  wrapMany,
} from "./automation-edit.ts";
import { flattenStepTree } from "./automation-tree.ts";

const tree = () => [
  { id: "a", type: "navigate", url: "https://site.test/signup" },
  {
    id: "b",
    type: "if",
    condition: { kind: "url_contains", text: "captcha" },
    then: [
      { id: "c", type: "click", selector: "#submit" },
      {
        id: "d",
        type: "type",
        selector: "#mail",
        text: "{{login}}",
        save_as: "typed",
      },
    ],
  },
  { id: "e", type: "wait", ms: 500 },
];

const ids = (steps) => flattenStepTree(steps).map((row) => row.step.id);

test("matchSteps finds by field text, label and nested condition", () => {
  assert.deepEqual(matchSteps(tree(), "SUBMIT"), ["c"]);
  assert.deepEqual(matchSteps(tree(), "captcha"), ["b"]);
  assert.deepEqual(
    matchSteps(tree(), "Пауза", (t) => (t === "wait" ? "Пауза" : t)),
    ["e"],
  );
  assert.deepEqual(matchSteps(tree(), "   "), []);
  assert.deepEqual(matchSteps(tree(), "500"), ["e"]);
});

test("setEnabledFor touches only the chosen blocks", () => {
  const next = setEnabledFor(tree(), new Set(["c", "e"]), false);
  assert.equal(next[1].then[0].enabled, false);
  assert.equal(next[2].enabled, false);
  assert.equal(next[0].enabled, undefined);
  assert.equal(next[1].then[1].enabled, undefined);
});

test("removeSteps drops blocks with their children", () => {
  assert.deepEqual(ids(removeSteps(tree(), new Set(["b"]))), ["a", "e"]);
  assert.deepEqual(ids(removeSteps(tree(), new Set(["c", "e"]))), [
    "a",
    "b",
    "d",
  ]);
});

test("duplicateSteps inserts a copy after each chosen block", () => {
  let n = 0;
  const clone = (step) => ({ ...structuredClone(step), id: `copy${++n}` });
  const next = duplicateSteps(tree(), new Set(["a", "d"]), clone);
  assert.deepEqual(ids(next), ["a", "copy1", "b", "c", "d", "copy2", "e"]);
});

test("wrapMany moves neighbours of one list into a container", () => {
  const loop = { id: "L", type: "loop", count: 3, steps: [] };
  const next = wrapMany(tree(), ["e", "a"], loop, "steps");
  assert.equal(next[0].id, "L");
  assert.deepEqual(
    next[0].steps.map((s) => s.id),
    ["a", "e"],
  );
  assert.deepEqual(
    next.map((s) => s.id),
    ["L", "b"],
  );
  const nested = wrapMany(tree(), ["c", "d"], loop, "steps");
  assert.deepEqual(
    nested[1].then.map((s) => s.id),
    ["L"],
  );
  const mixed = tree();
  assert.equal(wrapMany(mixed, ["a", "c"], loop, "steps"), mixed);
});

test("topLevelIndex maps nested blocks to their root", () => {
  assert.equal(topLevelIndex(tree(), "a"), 0);
  assert.equal(topLevelIndex(tree(), "d"), 1);
  assert.equal(topLevelIndex(tree(), "e"), 2);
  assert.equal(topLevelIndex(tree(), "zzz"), -1);
});

test("collectVariables lists scenario, save_as and account names once", () => {
  assert.deepEqual(collectVariables(tree(), ["city", "login"]), [
    "city",
    "login",
    "typed",
    "password",
    "totp",
  ]);
});

test("diffSteps counts added, removed and changed blocks", () => {
  const before = tree();
  const after = removeSteps(tree(), new Set(["e"]));
  after[0] = { ...after[0], url: "https://site.test/login" };
  after.push({ id: "f", type: "wait", ms: 1 });
  assert.deepEqual(diffSteps(before, after), {
    added: 1,
    removed: 1,
    changed: 1,
  });
  assert.deepEqual(diffSteps(before, tree()), {
    added: 0,
    removed: 0,
    changed: 0,
  });
});
