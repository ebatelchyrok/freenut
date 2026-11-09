/**
 * Reads the first sheet of an .xlsx workbook into CSV text that
 * `parseAutomationData` understands, without a spreadsheet library: the file
 * is a ZIP of XML parts, inflated with the platform `DecompressionStream`.
 */

export type XlsxErrorCode = "not_xlsx" | "unsupported_compression" | "no_sheet";

export class XlsxError extends Error {
  code: XlsxErrorCode;
  constructor(code: XlsxErrorCode) {
    super(code);
    this.code = code;
  }
}

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localOffset: number;
}

function readEntries(bytes: Uint8Array): Map<string, ZipEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // End of central directory: last 22 bytes plus an optional comment.
  let eocd = -1;
  for (
    let i = bytes.length - 22;
    i >= Math.max(0, bytes.length - 65_557);
    i--
  ) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new XlsxError("not_xlsx");
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const entries = new Map<string, ZipEntry>();
  for (let n = 0; n < count; n++) {
    if (
      offset + 46 > bytes.length ||
      view.getUint32(offset, true) !== 0x02014b50
    ) {
      throw new XlsxError("not_xlsx");
    }
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(
      bytes.subarray(offset + 46, offset + 46 + nameLength),
    );
    entries.set(name.replace(/^\/+/, ""), {
      name,
      method,
      compressedSize,
      localOffset,
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  // Blob takes views over a plain ArrayBuffer only, and a `subarray` of the
  // file is typed as possibly shared, so the bytes are copied into one first.
  const owned = new Uint8Array(data.byteLength);
  owned.set(data);
  const stream = new Blob([owned])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function readEntry(bytes: Uint8Array, entry: ZipEntry): Promise<string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const at = entry.localOffset;
  if (view.getUint32(at, true) !== 0x04034b50) throw new XlsxError("not_xlsx");
  const start =
    at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
  const raw = bytes.subarray(start, start + entry.compressedSize);
  let data: Uint8Array;
  if (entry.method === 0) data = raw;
  else if (entry.method === 8) data = await inflate(raw);
  else throw new XlsxError("unsupported_compression");
  return new TextDecoder().decode(data);
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeXml(text: string): string {
  return text
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, code: string) => {
      if (code[0] === "#") {
        const n =
          code[1] === "x" || code[1] === "X"
            ? Number.parseInt(code.slice(2), 16)
            : Number(code.slice(1));
        return Number.isFinite(n) ? String.fromCodePoint(n) : whole;
      }
      return ENTITIES[code] ?? whole;
    })
    .replace(/_x([0-9A-F]{4})_/g, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
}

/** Text of every `<t>` inside a fragment (rich text runs are split). */
function textRuns(fragment: string): string {
  let out = "";
  for (const m of fragment.matchAll(
    /<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g,
  )) {
    out += decodeXml(m[1] ?? "");
  }
  return out;
}

function attr(attrs: string, name: string): string | undefined {
  const m = attrs.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`));
  return m ? decodeXml(m[1] ?? "") : undefined;
}

function columnIndex(ref: string): number {
  const letters = ref.match(/^[A-Z]+/i)?.[0].toUpperCase() ?? "";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function sheetPath(
  entries: Map<string, ZipEntry>,
  workbook: string,
  rels: string,
): string | undefined {
  const first = workbook.match(/<(?:\w+:)?sheet\s([^>]*?)\/?>/);
  const id = first
    ? (attr(first[1] ?? "", "r:id") ?? attr(first[1] ?? "", "[\\w]+:id"))
    : undefined;
  if (id) {
    for (const m of rels.matchAll(/<(?:\w+:)?Relationship\s([^>]*?)\/?>/g)) {
      if (attr(m[1] ?? "", "Id") !== id) continue;
      const target = attr(m[1] ?? "", "Target") ?? "";
      const path = target.startsWith("/")
        ? target.slice(1)
        : `xl/${target.replace(/^\.\//, "")}`;
      if (entries.has(path)) return path;
    }
  }
  if (entries.has("xl/worksheets/sheet1.xml"))
    return "xl/worksheets/sheet1.xml";
  return [...entries.keys()].find((k) =>
    /^xl\/worksheets\/[^/]+\.xml$/.test(k),
  );
}

/** Rows of the first sheet as text cells (formulas give their cached value). */
export async function readXlsxRows(
  input: ArrayBuffer | Uint8Array,
): Promise<string[][]> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const entries = readEntries(bytes);
  const get = async (path: string) => {
    const entry = entries.get(path);
    return entry ? readEntry(bytes, entry) : "";
  };
  if (!entries.has("xl/workbook.xml")) throw new XlsxError("not_xlsx");
  const [workbook, rels, shared] = await Promise.all([
    get("xl/workbook.xml"),
    get("xl/_rels/workbook.xml.rels"),
    get("xl/sharedStrings.xml"),
  ]);
  const path = sheetPath(entries, workbook, rels);
  if (!path) throw new XlsxError("no_sheet");
  const sheet = await get(path);
  const strings = [
    ...shared.matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g),
  ].map((m) => textRuns(m[1] ?? ""));

  const rows: string[][] = [];
  let implicitRow = 0;
  for (const rowMatch of sheet.matchAll(
    /<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g,
  )) {
    const rowNumber = Number(attr(rowMatch[1] ?? "", "r")) || implicitRow + 1;
    implicitRow = rowNumber;
    const cells: string[] = [];
    let implicitCol = -1;
    for (const cell of (rowMatch[2] ?? "").matchAll(
      /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g,
    )) {
      const attrs = cell[1] ?? "";
      const body = cell[2] ?? "";
      const ref = attr(attrs, "r");
      const col = ref ? columnIndex(ref) : implicitCol + 1;
      implicitCol = col;
      const type = attr(attrs, "t");
      const raw = body.match(/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/)?.[1];
      let value = "";
      if (type === "s") value = strings[Number(raw)] ?? "";
      else if (type === "inlineStr") value = textRuns(body);
      else if (type === "b") value = raw === "1" ? "TRUE" : "FALSE";
      else value = raw === undefined ? "" : decodeXml(raw);
      while (cells.length < col) cells.push("");
      cells[col] = value;
    }
    while (rows.length < rowNumber - 1) rows.push([]);
    rows[rowNumber - 1] = cells;
  }
  // Drop trailing empty rows and columns nobody filled.
  while (rows.length && rows[rows.length - 1].every((c) => c.trim() === ""))
    rows.pop();
  const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
  return rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ""));
}

/** The first sheet of an .xlsx as CSV text. */
export async function xlsxToCsv(
  input: ArrayBuffer | Uint8Array,
): Promise<string> {
  const rows = await readXlsxRows(input);
  return rows.map((r) => r.map(csvCell).join(",")).join("\n");
}

const SHEETS_BASE = "https" + "://docs.google.com/spreadsheets/d/";

/**
 * The CSV export address of a Google Sheets link (keeps the tab from `gid`),
 * or undefined when the text is not a Google Sheets link.
 */
export function googleSheetCsvUrl(link: string): string | undefined {
  const text = link.trim();
  const id = text.match(
    /docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]{10,})/,
  )?.[1];
  if (!id) return undefined;
  const gid = text.match(/[#?&]gid=(\d+)/)?.[1];
  return `${SHEETS_BASE}${id}/export?format=csv${gid ? `&gid=${gid}` : ""}`;
}
