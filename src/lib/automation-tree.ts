import type { Step } from "./automation";

const branches = ["then", "else", "steps", "catch", "finally"] as const;
export type StepBranch = (typeof branches)[number];
export type StepRow = { step: Step; depth: number; branch: StepBranch | null };

/** Where a block lives: parent block (null = scenario root), branch and index. */
export type StepSlot = {
  parentId: string | null;
  branch: StepBranch | null;
  index: number;
};

/** One hop of the path from the scenario root down to a block. */
export type StepPathItem = {
  step: Step;
  branch: StepBranch | null;
  index: number;
};

export const STEP_BRANCHES: readonly StepBranch[] = branches;

/** Preserve control-flow branches in previews; include error and cleanup paths. */
export function flattenStepTree(steps: Step[]): StepRow[] {
  const rows: StepRow[] = [];
  const visit = (items: Step[], depth: number, branch: StepBranch | null) => {
    for (const step of items) {
      rows.push({ step, depth, branch });
      for (const key of branches) {
        const children = step[key];
        if (Array.isArray(children)) visit(children, depth + 1, key);
      }
    }
  };
  visit(steps, 0, null);
  return rows;
}

/** Path from the root to the block with `id`, or null when it is absent. */
export function findStepPath(steps: Step[], id: string): StepPathItem[] | null {
  const visit = (
    items: Step[],
    branch: StepBranch | null,
    trail: StepPathItem[],
  ): StepPathItem[] | null => {
    for (let index = 0; index < items.length; index++) {
      const step = items[index];
      const here = [...trail, { step, branch, index }];
      if (step.id === id) return here;
      for (const key of branches) {
        const children = step[key];
        if (!Array.isArray(children)) continue;
        const found = visit(children, key, here);
        if (found) return found;
      }
    }
    return null;
  };
  return visit(steps, null, []);
}

export function findStep(steps: Step[], id: string): Step | null {
  const path = findStepPath(steps, id);
  return path ? path[path.length - 1].step : null;
}

/** Slot currently occupied by the block, or null when it is absent. */
export function locateStep(steps: Step[], id: string): StepSlot | null {
  const path = findStepPath(steps, id);
  if (!path) return null;
  const last = path[path.length - 1];
  const parent = path.length > 1 ? path[path.length - 2].step : null;
  return {
    parentId: parent?.id ?? null,
    branch: last.branch,
    index: last.index,
  };
}

/** True when `id` is `ancestorId` itself or lives anywhere inside it. */
export function isSelfOrDescendant(
  steps: Step[],
  ancestorId: string,
  id: string | null,
): boolean {
  if (id === null) return false;
  const path = findStepPath(steps, id);
  return !!path?.some((item) => item.step.id === ancestorId);
}

/** Immutable update of the block list that a slot points into. */
function editList(
  steps: Step[],
  parentId: string | null,
  branch: StepBranch | null,
  edit: (items: Step[]) => Step[],
): Step[] | null {
  if (parentId === null) return edit([...steps]);
  if (branch === null) return null;
  let changed = false;
  const visit = (items: Step[]): Step[] =>
    items.map((step) => {
      if (changed) return step;
      if (step.id === parentId) {
        changed = true;
        const current = Array.isArray(step[branch])
          ? (step[branch] as Step[])
          : [];
        return { ...step, [branch]: edit([...current]) };
      }
      let next: Step | null = null;
      for (const key of branches) {
        const children = step[key];
        if (!Array.isArray(children) || changed) continue;
        const updated = visit(children);
        if (changed) next = { ...step, [key]: updated };
      }
      return next ?? step;
    });
  const result = visit(steps);
  return changed ? result : null;
}

/** Remove a block (with its children). Returns the new tree and the removed block. */
export function removeStep(
  steps: Step[],
  id: string,
): { steps: Step[]; removed: Step | null } {
  const slot = locateStep(steps, id);
  if (!slot) return { steps, removed: null };
  let removed: Step | null = null;
  const next = editList(steps, slot.parentId, slot.branch, (items) => {
    [removed] = items.splice(slot.index, 1);
    return items;
  });
  return next ? { steps: next, removed } : { steps, removed: null };
}

/** Insert blocks at a slot. Out-of-range indexes are clamped. */
export function insertSteps(
  steps: Step[],
  slot: StepSlot,
  inserted: Step[],
): Step[] {
  const next = editList(steps, slot.parentId, slot.branch, (items) => {
    const index = Math.max(0, Math.min(slot.index, items.length));
    items.splice(index, 0, ...inserted);
    return items;
  });
  return next ?? steps;
}

/** Replace one block anywhere in the tree. */
export function replaceStep(steps: Step[], step: Step): Step[] {
  const slot = locateStep(steps, step.id);
  if (!slot) return steps;
  return (
    editList(steps, slot.parentId, slot.branch, (items) => {
      items[slot.index] = step;
      return items;
    }) ?? steps
  );
}

/**
 * Move a block to a slot anywhere in the tree. `slot.index` is the position
 * in the target list *before* the block is taken out. Moving a block into
 * itself or its own descendants is refused (returns the input unchanged).
 */
export function moveStep(steps: Step[], id: string, slot: StepSlot): Step[] {
  if (isSelfOrDescendant(steps, id, slot.parentId)) return steps;
  const from = locateStep(steps, id);
  if (!from) return steps;
  let index = slot.index;
  if (
    from.parentId === slot.parentId &&
    from.branch === slot.branch &&
    from.index < slot.index
  ) {
    index -= 1;
  }
  if (
    from.parentId === slot.parentId &&
    from.branch === slot.branch &&
    from.index === index
  ) {
    return steps;
  }
  const { steps: without, removed } = removeStep(steps, id);
  if (!removed) return steps;
  return insertSteps(without, { ...slot, index }, [removed]);
}

/** Human-readable location, e.g. "3 › then 2 › catch 1" (1-based). */
export function stepPathLabel(
  path: StepPathItem[],
  name: (step: Step) => string = (step) => step.label || step.type,
): string {
  return path
    .map((item) =>
      `${item.branch ? `${item.branch} ` : ""}#${item.index + 1} ${name(item.step)}`.trim(),
    )
    .join(" › ");
}

/** Total number of blocks, nested ones included. */
export function countSteps(steps: Step[]): number {
  return flattenStepTree(steps).length;
}
