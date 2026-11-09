import assert from "node:assert/strict";
import test from "node:test";
import { validateSteps } from "./automation-edit.ts";

const spec = () => ({ fields: [] });

test("case outside a switch is flagged", () => {
  const issues = validateSteps(
    [{ id: "c1", type: "case", enabled: true, equals: "ok", steps: [] }],
    spec,
  );
  assert.equal(issues.length, 1);
  assert.deepEqual(issues[0].fields, ["caseOutsideSwitch"]);
});

test("switch with cases passes, empty switch is flagged", () => {
  const good = validateSteps(
    [
      {
        id: "s1",
        type: "switch",
        enabled: true,
        value: "x",
        steps: [
          { id: "c1", type: "case", enabled: true, equals: "*", steps: [] },
        ],
      },
    ],
    spec,
  );
  assert.equal(good.length, 0);
  const empty = validateSteps(
    [{ id: "s2", type: "switch", enabled: true, value: "x", steps: [] }],
    spec,
  );
  assert.deepEqual(empty[0].fields, ["switchWithoutCases"]);
});
