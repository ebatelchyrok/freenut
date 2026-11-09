/**
 * Text-level edits of the profile search query for one-click filters: a chip
 * in the quick filter bar adds `tag:shop`, Alt+click adds `-tag:shop`, and a
 * second click takes the token away again. The parser in `profile-search.ts`
 * stays the only place that decides what a query means; this file only keeps
 * the text the user can still read and edit by hand.
 */

export type ChipState = "off" | "include" | "exclude";

interface ParsedToken {
  negated: boolean;
  key: string;
  value: string;
}

const TOKEN_PATTERN = /^([-!]?)([a-z0-9_]+)(!=|:)(=?)(.*)$/i;

/** Splits on whitespace, keeping double-quoted parts together. */
export function splitQuery(query: string): string[] {
  const out: string[] = [];
  let current = "";
  let quoted = false;
  for (const c of query) {
    if (c === '"') {
      quoted = !quoted;
      current += c;
    } else if (!quoted && /\s/.test(c)) {
      if (current) out.push(current);
      current = "";
    } else {
      current += c;
    }
  }
  if (current) out.push(current);
  return out;
}

function parseToken(token: string): ParsedToken | null {
  const match = TOKEN_PATTERN.exec(token);
  if (!match) return null;
  const [, prefix, key, op, , rawValue] = match;
  let value = rawValue ?? "";
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    value = value.slice(1, -1);
  }
  if (!value) return null;
  const negated = Boolean(prefix) !== (op === "!=");
  return { negated, key: (key ?? "").toLowerCase(), value };
}

function needsQuotes(value: string): boolean {
  return /[\s,"():<>!=]/.test(value) || /^(or|none|any)$/i.test(value);
}

/** `tag:shop`, `-tag:"two words"`. Quotes inside a value are dropped. */
export function formatToken(
  key: string,
  value: string,
  negated = false,
): string {
  const clean = value.replace(/"/g, "");
  const shown = needsQuotes(clean) ? `"${clean}"` : clean;
  return `${negated ? "-" : ""}${key}:${shown}`;
}

function sameToken(
  token: ParsedToken,
  keys: readonly string[],
  value: string,
): boolean {
  return (
    keys.includes(token.key) &&
    token.value.toLowerCase() === value.toLowerCase()
  );
}

/** Whether the query already filters on exactly this key and value. */
export function chipState(
  query: string,
  key: string,
  value: string,
  aliases: readonly string[] = [],
): ChipState {
  const keys = [key, ...aliases].map((k) => k.toLowerCase());
  let state: ChipState = "off";
  for (const raw of splitQuery(query)) {
    const token = parseToken(raw);
    if (token && sameToken(token, keys, value)) {
      state = token.negated ? "exclude" : "include";
    }
  }
  return state;
}

function tidy(tokens: string[]): string {
  const out: string[] = [];
  for (const token of tokens) {
    const isOr = token.toLowerCase() === "or";
    const last = out[out.length - 1];
    if (isOr && (!last || last.toLowerCase() === "or")) continue;
    out.push(token);
  }
  while (out.length > 0 && out[out.length - 1]?.toLowerCase() === "or") {
    out.pop();
  }
  return out.join(" ");
}

/**
 * Adds the token, flips it between include and exclude, or removes it when it
 * is already there in the requested mode. Everything else in the query stays.
 */
export function toggleChip(
  query: string,
  key: string,
  value: string,
  mode: "include" | "exclude" = "include",
  aliases: readonly string[] = [],
): string {
  const keys = [key, ...aliases].map((k) => k.toLowerCase());
  const before = chipState(query, key, value, aliases);
  const kept = splitQuery(query).filter((raw) => {
    const token = parseToken(raw);
    return !(token && sameToken(token, keys, value));
  });
  if (before !== mode) kept.push(formatToken(key, value, mode === "exclude"));
  return tidy(kept);
}

/** Removes every token of these keys, for the "clear" button of one row. */
export function removeKey(query: string, keys: readonly string[]): string {
  const lower = keys.map((k) => k.toLowerCase());
  return tidy(
    splitQuery(query).filter((raw) => {
      const token = parseToken(raw);
      return !(token && lower.includes(token.key));
    }),
  );
}

/** Whether the query uses any of these keys at all. */
export function usesKey(query: string, keys: readonly string[]): boolean {
  const lower = keys.map((k) => k.toLowerCase());
  return splitQuery(query).some((raw) => {
    const token = parseToken(raw);
    return Boolean(token && lower.includes(token.key));
  });
}
