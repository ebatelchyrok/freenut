import assert from "node:assert/strict";
import test from "node:test";
import { parseAutomationData as parse } from "./automation-data.ts";

test("handles BOM, quoted separators, quotes, multiline values and CRLF", () => {
  const x = parse(
    '\uFEFFlogin;password\r\n"user, one";" p; "\r\n"two";"x\n""y"""',
  );
  assert.equal(x.error, undefined);
  assert.deepEqual(x.rows, [
    { login: "user, one", password: " p; " },
    { login: "two", password: 'x\n"y"' },
  ]);
});
test("rejects duplicate or empty column names", () => {
  assert.equal(parse("name,name\na,b").error, "duplicateHeader");
  assert.equal(parse("name,\na,b").error, "emptyHeader");
});
test("rejects missing and extra cells instead of silently shifting data", () => {
  assert.equal(parse("a,b\n1").error, "rowWidth");
  assert.equal(parse("a,b\n1,2,3").error, "rowWidth");
});
test("rejects invalid quotes and a header with no data", () => {
  assert.equal(parse('a,b\n"hello,world').error, "unclosedQuote");
  assert.equal(parse('a,b\n"hi"x,2').error, "invalidQuote");
  assert.equal(parse("a,b").error, "headerOnly");
});
test("handles tabs and ignores blank lines without dropping spaces in values", () => {
  assert.deepEqual(parse("user\tpassword\nA\t  secret  \n\n").rows, [
    { user: "A", password: "  secret  " },
  ]);
  assert.deepEqual(parse("").rows, []);
});

test("keeps explicitly empty records so later credentials cannot shift profiles", () => {
  const x = parse("user,password\nfirst,one\n,\nthird,three");
  assert.deepEqual(x.rows, [
    { user: "first", password: "one" },
    { user: "", password: "" },
    { user: "third", password: "three" },
  ]);
  assert.deepEqual(parse('user\n""\nthird').rows, [
    { user: "" },
    { user: "third" },
  ]);
});
test("reports the physical line of a malformed row after a quoted newline", () => {
  assert.equal(parse('a,b\n"multi\nline",ok\nbad').errorRow, 4);
});

test("extra variables reject missing equals, invalid names and duplicates without leaking values", async () => {
  const { parseAutomationVariables: vars } = await import(
    "./automation-data.ts"
  );
  assert.deepEqual(vars("one = a=b\ntwo= value ").variables, {
    one: "a=b",
    two: "value",
  });
  assert.deepEqual(vars("one=secret\none=other"), {
    variables: {},
    error: "duplicateName",
    errorLine: 2,
  });
  assert.deepEqual(vars("   \ninvalid text"), {
    variables: {},
    error: "missingEquals",
    errorLine: 2,
  });
  assert.equal(vars("bad name=secret").error, "invalidName");
  assert.deepEqual(
    vars("__proto__=x").variables,
    Object.fromEntries([["__proto__", "x"]]),
  ); // own data property, not prototype mutation
});
