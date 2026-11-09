/**
 * Undo/redo for the step editor. Pure, so it can be tested without React.
 * Changes that arrive in quick succession (typing into one field) are merged
 * into one undo point, so Ctrl+Z steps back a whole edit, not one letter.
 */

export interface EditHistory<T> {
  past: T[];
  future: T[];
  lastAt: number;
}

export const HISTORY_LIMIT = 100;
export const MERGE_MS = 700;

export function emptyHistory<T>(): EditHistory<T> {
  return { past: [], future: [], lastAt: 0 };
}

/** Remembers `previous` as an undo point before the value changes. */
export function recordEdit<T>(
  history: EditHistory<T>,
  previous: T,
  now: number,
  merge = true,
): EditHistory<T> {
  const merging =
    merge && history.past.length > 0 && now - history.lastAt < MERGE_MS;
  const past = merging ? history.past : [...history.past, previous];
  return {
    past: past.length > HISTORY_LIMIT ? past.slice(-HISTORY_LIMIT) : past,
    future: [],
    lastAt: now,
  };
}

export function undoEdit<T>(
  history: EditHistory<T>,
  current: T,
): { history: EditHistory<T>; value: T } | null {
  const value = history.past[history.past.length - 1];
  if (value === undefined) return null;
  return {
    value,
    history: {
      past: history.past.slice(0, -1),
      future: [current, ...history.future],
      lastAt: 0,
    },
  };
}

export function redoEdit<T>(
  history: EditHistory<T>,
  current: T,
): { history: EditHistory<T>; value: T } | null {
  const value = history.future[0];
  if (value === undefined) return null;
  return {
    value,
    history: {
      past: [...history.past, current],
      future: history.future.slice(1),
      lastAt: 0,
    },
  };
}
