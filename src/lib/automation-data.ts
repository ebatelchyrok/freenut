/** CSV/TSV used for per-profile automation. Never log or return cell values in errors. */
export type DataError =
  | "unclosedQuote"
  | "invalidQuote"
  | "emptyHeader"
  | "duplicateHeader"
  | "rowWidth"
  | "headerOnly";
export type ParsedAutomationData = {
  columns: string[];
  rows: Record<string, string>[];
  error?: DataError;
  errorRow?: number;
};

export function parseAutomationData(input: string): ParsedAutomationData {
  const empty = { columns: [], rows: [] };
  const text = input.replace(/^\uFEFF/, "");
  if (!text.trim()) return empty;
  // Count only separators outside quoted fields in the first logical row.
  const counts = new Map([
    [",", 0],
    [";", 0],
    ["\t", 0],
  ]);
  let inQuote = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (inQuote && text[i + 1] === '"') i++;
      else inQuote = !inQuote;
    } else if (!inQuote && (c === "\n" || c === "\r")) break;
    else if (!inQuote && counts.has(c)) counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const delimiter = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  const parsed: { values: string[]; blank: boolean; line: number }[] = [];
  let row: string[] = [];
  let rowHasSyntax = false;
  let recordStartLine = 1;
  let cell = "";
  let quoted = false;
  let closed = false;
  let rowNumber = 1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
        closed = true;
      } else {
        cell += c;
        if (c === "\n" || (c === "\r" && text[i + 1] !== "\n")) rowNumber++;
      }
    } else if (c === '"') {
      if (cell || closed)
        return { ...empty, error: "invalidQuote", errorRow: rowNumber };
      quoted = true;
      rowHasSyntax = true;
    } else if (c === delimiter) {
      rowHasSyntax = true;
      row.push(cell);
      cell = "";
      closed = false;
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      parsed.push({
        values: row,
        blank: !rowHasSyntax && !cell.trim(),
        line: recordStartLine,
      });
      row = [];
      cell = "";
      closed = false;
      rowHasSyntax = false;
      rowNumber++;
      recordStartLine = rowNumber;
    } else {
      if (closed)
        return { ...empty, error: "invalidQuote", errorRow: rowNumber };
      cell += c;
    }
  }
  if (quoted) return { ...empty, error: "unclosedQuote", errorRow: rowNumber };
  if (cell || row.length || closed) {
    row.push(cell);
    parsed.push({
      values: row,
      blank: !rowHasSyntax && !cell.trim(),
      line: recordStartLine,
    });
  }
  const [header, ...body] = parsed;
  if (!header) return empty;
  const columns = header.values.map((name) => name.trim());
  if (columns.some((name) => !name)) return { ...empty, error: "emptyHeader" };
  if (new Set(columns).size !== columns.length)
    return { ...empty, error: "duplicateHeader" };
  const rows: Record<string, string>[] = [];
  for (let i = 0; i < body.length; i++) {
    const record = body[i];
    if (record.blank) continue;
    const values = record.values;
    if (values.length !== columns.length)
      return { columns, rows: [], error: "rowWidth", errorRow: record.line };
    rows.push(Object.fromEntries(columns.map((name, j) => [name, values[j]])));
  }
  if (!rows.length) return { columns, rows, error: "headerOnly" };
  return { columns, rows };
}

export type VariableInputError =
  | "missingEquals"
  | "invalidName"
  | "duplicateName";
/** Validate each line before a run; errors contain only line numbers, never values. */
export function parseAutomationVariables(input: string): {
  variables: Record<string, string>;
  error?: VariableInputError;
  errorLine?: number;
} {
  const pairs: [string, string][] = [];
  const seen = new Set<string>();
  for (const [index, line] of input.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const split = line.indexOf("=");
    if (split < 0)
      return { variables: {}, error: "missingEquals", errorLine: index + 1 };
    const name = line.slice(0, split).trim();
    if (!/^[A-Za-z0-9_.-]+$/.test(name))
      return { variables: {}, error: "invalidName", errorLine: index + 1 };
    if (seen.has(name))
      return { variables: {}, error: "duplicateName", errorLine: index + 1 };
    seen.add(name);
    pairs.push([name, line.slice(split + 1).trim()]);
  }
  return { variables: Object.fromEntries(pairs) };
}
