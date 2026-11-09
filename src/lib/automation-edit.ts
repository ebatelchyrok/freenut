import type { Step } from "./automation";
import type { StepBranch } from "./automation-tree";

/**
 * Structural edits of the step tree that the editor offers in one click:
 * wrap a block into a condition, loop or try, unwrap a container, and check
 * which blocks would fail at once because a required field is empty.
 */

// Same order as `STEP_BRANCHES` in automation-tree.ts. Kept local so the file
// has no runtime imports and `node --test` can load it directly.
const STEP_BRANCHES: readonly StepBranch[] = [
  "then",
  "else",
  "steps",
  "catch",
  "finally",
];

function mapLists(
  steps: Step[],
  edit: (list: Step[]) => Step[] | null,
): Step[] {
  const direct = edit(steps);
  if (direct) return direct;
  return steps.map((step) => {
    let changed: Step | null = null;
    for (const branch of STEP_BRANCHES) {
      const children = step[branch];
      if (!Array.isArray(children)) continue;
      const next = mapLists(children as Step[], edit);
      if (next !== children) {
        changed = { ...(changed ?? step), [branch]: next };
      }
    }
    return changed ?? step;
  });
}

function withChange(steps: Step[], next: Step[]): Step[] {
  return JSON.stringify(steps) === JSON.stringify(next) ? steps : next;
}

/** Puts the block into `wrapper[branch]` at the same place in the tree. */
export function wrapStep(
  steps: Step[],
  id: string,
  wrapper: Step,
  branch: StepBranch,
): Step[] {
  return withChange(
    steps,
    mapLists(steps, (list) => {
      const index = list.findIndex((step) => step.id === id);
      if (index === -1) return null;
      const target = list[index] as Step;
      const next = [...list];
      next[index] = { ...wrapper, [branch]: [target] };
      return next;
    }),
  );
}

/** Every child of a container, in the order the branches run. */
export function stepChildren(step: Step): Step[] {
  const out: Step[] = [];
  for (const branch of STEP_BRANCHES) {
    const children = step[branch];
    if (Array.isArray(children)) out.push(...(children as Step[]));
  }
  return out;
}

/** Replaces a container with its children, keeping their order. */
export function unwrapStep(steps: Step[], id: string): Step[] {
  return withChange(
    steps,
    mapLists(steps, (list) => {
      const index = list.findIndex((step) => step.id === id);
      if (index === -1) return null;
      const target = list[index] as Step;
      return [
        ...list.slice(0, index),
        ...stepChildren(target),
        ...list.slice(index + 1),
      ];
    }),
  );
}

/** Turns every block in the tree on or off ("enable all" / "disable all"). */
export function setAllEnabled(steps: Step[], enabled: boolean): Step[] {
  return steps.map((step) => {
    const next: Step = { ...step, enabled };
    for (const branch of STEP_BRANCHES) {
      const children = step[branch];
      if (Array.isArray(children)) {
        next[branch] = setAllEnabled(children as Step[], enabled);
      }
    }
    return next;
  });
}

export interface StepIssue {
  id: string;
  type: string;
  /** 1-based position in the flattened tree, as the editor numbers blocks. */
  position: number;
  fields: string[];
}

interface SpecLike {
  fields: ReadonlyArray<{ key: string; label: string; required?: boolean }>;
}

const CONDITION_TYPES = new Set(["if", "assert"]);

function isEmpty(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return value.trim() === "";
  return false;
}

/**
 * Blocks that cannot run: a required field is empty, or a condition block has
 * no condition. Disabled blocks and everything inside them are skipped, they
 * do not run anyway.
 */
export function validateSteps(
  steps: Step[],
  specFor: (type: Step["type"]) => SpecLike,
): StepIssue[] {
  const issues: StepIssue[] = [];
  let position = 0;
  const walk = (list: Step[], skipped: boolean, parent?: string) => {
    for (const step of list) {
      position++;
      const off = skipped || step.enabled === false;
      if (!off) {
        const fields = specFor(step.type)
          .fields.filter((field) => field.required && isEmpty(step[field.key]))
          .map((field) => field.label);
        if (CONDITION_TYPES.has(step.type) && !step.condition) {
          fields.push("condition");
        }
        if (step.type === "case" && parent !== "switch") {
          fields.push("caseOutsideSwitch");
        }
        if (
          step.type === "switch" &&
          !(
            Array.isArray(step.steps) &&
            (step.steps as Step[]).some((child) => child.type === "case")
          )
        ) {
          fields.push("switchWithoutCases");
        }
        if (fields.length > 0) {
          issues.push({ id: step.id, type: step.type, position, fields });
        }
      }
      for (const branch of STEP_BRANCHES) {
        const children = step[branch];
        if (Array.isArray(children)) walk(children as Step[], off, step.type);
      }
    }
  };
  walk(steps, false);
  return issues;
}

// --- Search, selection and bulk edits --------------------------------------

function childLists(step: Step): Step[][] {
  const lists: Step[][] = [];
  for (const branch of STEP_BRANCHES) {
    const children = step[branch];
    if (Array.isArray(children)) lists.push(children as Step[]);
  }
  return lists;
}

function mapDeep(steps: Step[], edit: (step: Step) => Step): Step[] {
  return steps.map((step) => {
    let next = edit(step);
    for (const branch of STEP_BRANCHES) {
      const children = next[branch];
      if (!Array.isArray(children)) continue;
      next = { ...next, [branch]: mapDeep(children as Step[], edit) };
    }
    return next;
  });
}

function textOf(value: unknown, out: string[]): void {
  if (typeof value === "string") out.push(value);
  else if (typeof value === "number") out.push(String(value));
  else if (Array.isArray(value)) {
    for (const item of value) textOf(item, out);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) textOf(item, out);
  }
}

/**
 * Ids of the blocks whose type, visible label or any own field contains the
 * query (case-insensitive), in the order they appear in the editor.
 */
export function matchSteps(
  steps: Step[],
  query: string,
  labelFor: (type: string) => string = (type) => type,
): string[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const found: string[] = [];
  const walk = (list: Step[]) => {
    for (const step of list) {
      const hay: string[] = [step.type, labelFor(step.type)];
      for (const [key, value] of Object.entries(step)) {
        if (
          key === "id" ||
          (STEP_BRANCHES as readonly string[]).includes(key)
        ) {
          continue;
        }
        textOf(value, hay);
      }
      if (hay.some((text) => text.toLowerCase().includes(needle))) {
        found.push(step.id);
      }
      for (const children of childLists(step)) walk(children);
    }
  };
  walk(steps);
  return found;
}

/** Turns the given blocks on or off; the rest of the tree is untouched. */
export function setEnabledFor(
  steps: Step[],
  ids: ReadonlySet<string>,
  enabled: boolean,
): Step[] {
  return mapDeep(steps, (step) =>
    ids.has(step.id) && step.enabled !== enabled ? { ...step, enabled } : step,
  );
}

/** Removes the given blocks, with everything nested in them. */
export function removeSteps(steps: Step[], ids: ReadonlySet<string>): Step[] {
  return steps
    .filter((step) => !ids.has(step.id))
    .map((step) => {
      let next = step;
      for (const branch of STEP_BRANCHES) {
        const children = next[branch];
        if (!Array.isArray(children)) continue;
        next = { ...next, [branch]: removeSteps(children as Step[], ids) };
      }
      return next;
    });
}

/** Puts a copy right after every given block. */
export function duplicateSteps(
  steps: Step[],
  ids: ReadonlySet<string>,
  clone: (step: Step) => Step,
): Step[] {
  const out: Step[] = [];
  for (const step of steps) {
    let next = step;
    for (const branch of STEP_BRANCHES) {
      const children = next[branch];
      if (!Array.isArray(children)) continue;
      next = {
        ...next,
        [branch]: duplicateSteps(children as Step[], ids, clone),
      };
    }
    out.push(next);
    if (ids.has(step.id)) out.push(clone(next));
  }
  return out;
}

/**
 * Moves several neighbouring blocks of one list into `wrapper[branch]`, in
 * list order, at the place of the first of them. Returns the same array when
 * the blocks are not all in one list.
 */
export function wrapMany(
  steps: Step[],
  ids: readonly string[],
  wrapper: Step,
  branch: StepBranch,
): Step[] {
  const wanted = new Set(ids);
  if (wanted.size === 0) return steps;
  const next = mapLists(steps, (list) => {
    const members = list.filter((step) => wanted.has(step.id));
    if (members.length !== wanted.size) return null;
    const first = list.findIndex((step) => wanted.has(step.id));
    const rest = list.filter((step) => !wanted.has(step.id));
    rest.splice(first, 0, { ...wrapper, [branch]: members });
    return rest;
  });
  return withChange(steps, next);
}

/**
 * Index of the top-level block that is or contains `id`; -1 when the block is
 * not in the tree. The runner's "start from" works on top-level blocks.
 */
export function topLevelIndex(steps: Step[], id: string): number {
  const contains = (step: Step): boolean =>
    step.id === id || childLists(step).some((list) => list.some(contains));
  return steps.findIndex(contains);
}

/** Variables a text field can use: scenario ones, `save_as` outputs, account data. */
export function collectVariables(
  steps: Step[],
  scenarioVariables: readonly string[],
  builtins: readonly string[] = ["login", "password", "totp"],
): string[] {
  const names: string[] = [];
  const add = (name: unknown) => {
    if (typeof name !== "string") return;
    const clean = name.trim();
    if (clean && !names.includes(clean)) names.push(clean);
  };
  for (const name of scenarioVariables) add(name);
  const walk = (list: Step[]) => {
    for (const step of list) {
      add(step.save_as);
      for (const children of childLists(step)) walk(children);
    }
  };
  walk(steps);
  for (const name of builtins) add(name);
  return names;
}

function ownFields(step: Step): string {
  const own: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(step)) {
    if (!(STEP_BRANCHES as readonly string[]).includes(key)) own[key] = value;
  }
  return JSON.stringify(own);
}

function indexById(steps: Step[], into = new Map<string, string>()) {
  for (const step of steps) {
    into.set(step.id, ownFields(step));
    for (const children of childLists(step)) indexById(children, into);
  }
  return into;
}

export interface StepDiff {
  added: number;
  removed: number;
  changed: number;
}

/** How `to` differs from `from`, counted by block id. */
export function diffSteps(from: Step[], to: Step[]): StepDiff {
  const before = indexById(from);
  const after = indexById(to);
  let added = 0;
  let changed = 0;
  for (const [id, fields] of after) {
    const old = before.get(id);
    if (old === undefined) added += 1;
    else if (old !== fields) changed += 1;
  }
  let removed = 0;
  for (const id of before.keys()) if (!after.has(id)) removed += 1;
  return { added, removed, changed };
}
