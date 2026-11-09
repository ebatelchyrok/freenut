import assert from "node:assert/strict";
import test from "node:test";
import {
  googleSheetCsvUrl,
  readXlsxRows,
  XlsxError,
  xlsxToCsv,
} from "./xlsx-read.ts";

/** A stored (uncompressed) ZIP; the reader does not check CRCs. */
function zip(files) {
  const enc = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = enc.encode(name);
    const d = enc.encode(text);
    const local = new Uint8Array(30 + n.length + d.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint32(18, d.length, true);
    lv.setUint32(22, d.length, true);
    lv.setUint16(26, n.length, true);
    local.set(n, 30);
    local.set(d, 30 + n.length);
    const central = new Uint8Array(46 + n.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint32(20, d.length, true);
    cv.setUint32(24, d.length, true);
    cv.setUint16(28, n.length, true);
    cv.setUint32(42, offset, true);
    central.set(n, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const dirSize = centrals.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, centrals.length, true);
  ev.setUint16(10, centrals.length, true);
  ev.setUint32(12, dirSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + dirSize + 22);
  let at = 0;
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const workbook = `<?xml version="1.0"?><workbook xmlns="x" xmlns:r="rel"><sheets><sheet name="Data" sheetId="1" r:id="rId7"/></sheets></workbook>`;
const rels = `<Relationships><Relationship Id="rId7" Type="ws" Target="worksheets/data.xml"/></Relationships>`;
const shared = `<sst><si><t>login</t></si><si><t>password</t></si><si><r><t>user</t></r><r><t xml:space="preserve">, one</t></r></si></sst>`;
const sheet = `<worksheet><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>note</t></is></c></row>
<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>42</v></c><c r="C2" t="str"><f>A2</f><v>say &quot;hi&quot;</v></c></row>
<row r="4"><c r="B4" t="b"><v>1</v></c></row>
<row r="5"><c r="A5"/></row>
</sheetData></worksheet>`;

test("reads the first sheet through workbook relationships", async () => {
  const bytes = zip({
    "[Content_Types].xml": "<Types/>",
    "xl/workbook.xml": workbook,
    "xl/_rels/workbook.xml.rels": rels,
    "xl/sharedStrings.xml": shared,
    "xl/worksheets/data.xml": sheet,
  });
  assert.deepEqual(await readXlsxRows(bytes), [
    ["login", "password", "note"],
    ["user, one", "42", 'say "hi"'],
    ["", "", ""],
    ["", "TRUE", ""],
  ]);
  assert.equal(
    await xlsxToCsv(bytes),
    'login,password,note\n"user, one",42,"say ""hi"""\n,,\n,TRUE,',
  );
});

test("rejects files that are not workbooks", async () => {
  await assert.rejects(
    readXlsxRows(new TextEncoder().encode("a,b\n1,2")),
    XlsxError,
  );
  await assert.rejects(
    readXlsxRows(zip({ "word/document.xml": "<w/>" })),
    XlsxError,
  );
});

test("turns Google Sheets links into CSV export addresses", () => {
  const id = "1AbCdEfGhIjKlMnOpQrStUvWxYz_0123456789-abc";
  const base = `${"https"}://docs.google.com/spreadsheets/d/${id}`;
  assert.equal(
    googleSheetCsvUrl(`${base}/edit#gid=123`),
    `${base}/export?format=csv&gid=123`,
  );
  assert.equal(
    googleSheetCsvUrl(`${base}/edit?usp=sharing`),
    `${base}/export?format=csv`,
  );
  assert.equal(googleSheetCsvUrl("https://example.com/sheet"), undefined);
});
