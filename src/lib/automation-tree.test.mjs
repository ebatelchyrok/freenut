import assert from "node:assert/strict";
import test from "node:test";
import {
  findStepPath,
  flattenStepTree,
  insertSteps,
  isSelfOrDescendant,
  locateStep,
  moveStep,
  removeStep,
  replaceStep,
  stepPathLabel,
} from "./automation-tree.ts";

test("includes nested error and cleanup branches in the right order", () => {
  const steps = [
    {
      id: "try",
      type: "try",
      steps: [{ id: "main", type: "log" }],
      catch: [{ id: "error", type: "log" }],
      finally: [{ id: "cleanup", type: "log" }],
    },
  ];
  assert.deepEqual(
    flattenStepTree(steps).map(({ step, depth, branch }) => [
      step.id,
      depth,
      branch,
    ]),
    [
      ["try", 0, null],
      ["main", 1, "steps"],
      ["error", 1, "catch"],
      ["cleanup", 1, "finally"],
    ],
  );
});

const tree = () => [
  { id: "a", type: "navigate" },
  {
    id: "if",
    type: "if",
    then: [
      { id: "b", type: "click" },
      { id: "loop", type: "loop", steps: [{ id: "c", type: "type" }] },
    ],
    else: [],
  },
  { id: "d", type: "log" },
];

const ids = (steps) =>
  flattenStepTree(steps).map(
    ({ step, depth, branch }) =>
      `${"  ".repeat(depth)}${branch ? `${branch}:` : ""}${step.id}`,
  );

test("locates blocks and builds a readable path", () => {
  assert.deepEqual(locateStep(tree(), "c"), {
    parentId: "loop",
    branch: "steps",
    index: 0,
  });
  assert.equal(locateStep(tree(), "missing"), null);
  assert.equal(
    stepPathLabel(findStepPath(tree(), "c")),
    "#2 if › then #2 loop › steps #1 type",
  );
});

test("moves within the same list using pre-removal indexes", () => {
  const moved = moveStep(tree(), "a", {
    parentId: null,
    branch: null,
    index: 3,
  });
  assert.deepEqual(
    moved.map((s) => s.id),
    ["if", "d", "a"],
  );
  const same = tree();
  assert.equal(
    moveStep(same, "a", { parentId: null, branch: null, index: 1 }),
    same,
  );
});

test("moves across levels, including into empty branches", () => {
  const intoElse = moveStep(tree(), "d", {
    parentId: "if",
    branch: "else",
    index: 0,
  });
  assert.deepEqual(ids(intoElse), [
    "a",
    "if",
    "  then:b",
    "  then:loop",
    "    steps:c",
    "  else:d",
  ]);
  const outToRoot = moveStep(tree(), "c", {
    parentId: null,
    branch: null,
    index: 0,
  });
  assert.deepEqual(
    outToRoot.map((s) => s.id),
    ["c", "a", "if", "d"],
  );
  assert.deepEqual(outToRoot[2].then[1].steps, []);
});

test("refuses to drop a block into itself or its descendants", () => {
  const original = tree();
  assert.equal(isSelfOrDescendant(original, "if", "loop"), true);
  assert.equal(
    moveStep(original, "if", { parentId: "loop", branch: "steps", index: 0 }),
    original,
  );
  assert.equal(
    moveStep(original, "if", { parentId: "if", branch: "else", index: 0 }),
    original,
  );
});

test("insert, remove and replace keep the input untouched", () => {
  const original = tree();
  const snapshot = JSON.stringify(original);
  const inserted = insertSteps(
    original,
    { parentId: "loop", branch: "steps", index: 99 },
    [{ id: "x", type: "wait" }],
  );
  assert.deepEqual(
    inserted[1].then[1].steps.map((s) => s.id),
    ["c", "x"],
  );
  const { steps: removed, removed: block } = removeStep(original, "loop");
  assert.equal(block.id, "loop");
  assert.deepEqual(
    removed[1].then.map((s) => s.id),
    ["b"],
  );
  const replaced = replaceStep(original, { id: "c", type: "type", text: "hi" });
  assert.equal(replaced[1].then[1].steps[0].text, "hi");
  assert.equal(JSON.stringify(original), snapshot);
});
