import assert from "node:assert/strict";
import test from "node:test";
import {
  setAllEnabled,
  stepChildren,
  unwrapStep,
  validateSteps,
  wrapStep,
} from "./automation-edit.ts";
import {
  emptyHistory,
  MERGE_MS,
  recordEdit,
  redoEdit,
  undoEdit,
} from "./automation-history.ts";
import { flattenStepTree } from "./automation-tree.ts";

const tree = () => [
  { id: "a", type: "navigate", url: "x" },
  {
    id: "b",
    type: "if",
    condition: { kind: "url_contains", text: "x" },
    then: [{ id: "c", type: "click", selector: "#ok" }],
    else: [{ id: "d", type: "log", message: "no" }],
  },
];

test("wrapStep puts a nested block into a container in place", () => {
  const next = wrapStep(
    tree(),
    "c",
    { id: "w", type: "loop", steps: [] },
    "steps",
  );
  assert.deepEqual(
    flattenStepTree(next).map((row) => `${row.step.id}:${row.depth}`),
    ["a:0", "b:0", "w:1", "c:2", "d:1"],
  );
  const same = tree();
  assert.equal(wrapStep(same, "zzz", { id: "w", type: "try" }, "steps"), same);
});

test("unwrapStep lifts children in run order", () => {
  const next = unwrapStep(tree(), "b");
  assert.deepEqual(
    next.map((s) => s.id),
    ["a", "c", "d"],
  );
  assert.deepEqual(
    stepChildren(tree()[1]).map((s) => s.id),
    ["c", "d"],
  );
});

test("setAllEnabled reaches nested blocks", () => {
  const off = setAllEnabled(tree(), false);
  assert.ok(flattenStepTree(off).every((row) => row.step.enabled === false));
});

test("validateSteps reports empty required fields and missing conditions", () => {
  const specs = {
    navigate: { fields: [{ key: "url", label: "url", required: true }] },
    click: { fields: [{ key: "selector", label: "selector", required: true }] },
    if: { fields: [] },
    log: { fields: [{ key: "message", label: "message", required: true }] },
  };
  const specFor = (type) => specs[type] ?? { fields: [] };
  assert.deepEqual(validateSteps(tree(), specFor), []);
  const broken = tree();
  broken[0].url = "  ";
  broken[1].condition = null;
  broken[1].then[0].selector = "";
  assert.deepEqual(
    validateSteps(broken, specFor).map((i) => [i.id, i.position, i.fields]),
    [
      ["a", 1, ["url"]],
      ["b", 2, ["condition"]],
      ["c", 3, ["selector"]],
    ],
  );
  broken[1].enabled = false;
  assert.deepEqual(
    validateSteps(broken, specFor).map((i) => i.id),
    ["a"],
  );
});

test("history merges fast edits and undoes/redoes", () => {
  let h = emptyHistory();
  h = recordEdit(h, "v0", 1000);
  h = recordEdit(h, "v1", 1000 + MERGE_MS / 2);
  assert.deepEqual(h.past, ["v0"]);
  h = recordEdit(h, "v2", 1000 + MERGE_MS * 3);
  assert.deepEqual(h.past, ["v0", "v2"]);
  const u = undoEdit(h, "v3");
  assert.equal(u.value, "v2");
  const r = redoEdit(u.history, "v2");
  assert.equal(r.value, "v3");
  assert.equal(undoEdit(emptyHistory(), "x"), null);
  assert.equal(redoEdit(emptyHistory(), "x"), null);
  const unmerged = recordEdit(
    recordEdit(emptyHistory(), "a", 1),
    "b",
    2,
    false,
  );
  assert.deepEqual(unmerged.past, ["a", "b"]);
});
