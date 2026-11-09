import assert from "node:assert/strict";
// accounts.ts imports the Tauri API; test the pure helpers through a copy
// of the module without that import.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const source = readFileSync(
  new URL("./accounts.ts", import.meta.url),
  "utf8",
).replace(
  /^import \{ invoke \} from "@tauri-apps\/api\/core";$/m,
  "const invoke = () => {};",
);
const dir = mkdtempSync(join(tmpdir(), "accounts-test-"));
// Without a package.json here Node takes the module type from one higher up
// (even the home folder) and warns MODULE_TYPELESS_PACKAGE_JSON.
writeFileSync(join(dir, "package.json"), '{ "type": "module" }\n');
const file = join(dir, "accounts.ts");
writeFileSync(file, source);
const {
  IMPORT_FIELDS,
  detectSeparator,
  emptyAccount,
  formatFields,
  guessImport,
  importLineCount,
  previewImport,
  siteHost,
  splitImportLine,
} = await import(pathToFileURL(file).href);

test("format fields", () => {
  assert.deepEqual(formatFields("login:password:totp"), [
    "login",
    "password",
    "totp",
  ]);
  assert.deepEqual(formatFields("Login, Password"), ["login", "password"]);
});

test("separator detection matches the backend", () => {
  assert.equal(detectSeparator("a;b\nc;d"), ";");
  assert.equal(detectSeparator("a\tb"), "\t");
  assert.equal(detectSeparator("a:b"), ":");
  assert.equal(detectSeparator("a,b"), ",");
  assert.equal(detectSeparator("user1:pa;ss:KEY\nuser2:pass:KEY", 3), ":");
  assert.equal(detectSeparator("user1;pa:ss\nuser2;pass", 2), ";");
});

test("preview keeps the rest of the line in the last field", () => {
  const rows = previewImport(
    "user1:pass:with:colons\n# comment\nuser2:p2",
    "login:password",
    "",
  );
  assert.deepEqual(rows, [
    { login: "user1", password: "pass:with:colons" },
    { login: "user2", password: "p2" },
  ]);
  assert.deepEqual(previewImport("a|b|c", "login:skip:password", "|"), [
    { login: "a", password: "c" },
  ]);
  assert.equal(importLineCount("a\n\n# x\nb"), 2);
});

// Passwords moved to account-generators.ts (account-generators.test.mjs).
test("hosts", () => {
  assert.equal(siteHost("  "), "");
  assert.equal(siteHost("https://www.Facebook.com/login?x=1"), "facebook.com");
  assert.equal(siteHost("mail.google.com"), "mail.google.com");
});

test("seed phrases are a field of their own", () => {
  assert.equal(emptyAccount().seed, "");
  assert.ok(IMPORT_FIELDS.includes("seed"));
  assert.deepEqual(formatFields("login:password:mnemonic"), [
    "login",
    "password",
    "seed",
  ]);
  assert.deepEqual(formatFields("login|pass|Seed_Phrase|backup_codes"), [
    "login",
    "password",
    "seed",
    "seed",
  ]);
  const phrase =
    "legal winner thank year wave sausage worth useful legal winner thank yellow";
  assert.deepEqual(
    guessImport(
      `user1:Passw0rd:${phrase}\nuser2:Secret2:${phrase.replace("yellow", "zoo")}`,
    ),
    { format: "login:password:seed", separator: ":" },
  );
  // Eleven words are a sentence, not a phrase.
  const short = phrase.split(" ").slice(0, 11).join(" ");
  assert.notEqual(
    guessImport(`user1:Passw0rd:${short}\nuser2:Secret2:${short}`)?.format,
    "login:password:seed",
  );
});

test("import guesses the field order and separator", () => {
  assert.deepEqual(
    guessImport(
      "user1:Passw0rd:JBSWY3DPEHPK3PXP\nuser2:Secret2:KRSXG5CTMVRXEZLU",
    ),
    { format: "login:password:totp", separator: ":" },
  );
  assert.deepEqual(
    guessImport(
      "john@mail.com;pa:ss;john@mail.com;mailpw\nann@mail.com;pw2;ann@x.org;mp2",
    ),
    { format: "login:password:email:email_password", separator: ";" },
  );
  assert.deepEqual(guessImport("facebook.com|bob|pw|+1 202 555 0143"), {
    format: "site:login:password:phone",
    separator: "|",
  });
  assert.deepEqual(
    guessImport(
      'bob:pw:[{"name":"c_user","value":"1"}]\nann:pw2:[{"name":"x","value":"2"}]',
    ),
    { format: "login:password:cookies", separator: ":" },
  );
  assert.deepEqual(guessImport("a\tb"), {
    format: "login:password",
    separator: "tab",
  });
  assert.equal(guessImport(""), null);
  assert.equal(guessImport("just-one-column"), null);
});

test("cookies JSON stays whole in any column, like the backend", () => {
  const line = 'user|pass|[{"name":"c_user","value":"1|2"}]|mail@x.com|mp';
  const parts = splitImportLine(line, "|", 5);
  assert.equal(parts.length, 5);
  assert.equal(parts[2], '[{"name":"c_user","value":"1|2"}]');
  assert.equal(parts[3], "mail@x.com");
  assert.deepEqual(splitImportLine('u:p:{"a":"b:c"}:note', ":", 4), [
    "u",
    "p",
    '{"a":"b:c"}',
    "note",
  ]);
  assert.deepEqual(splitImportLine("u:[pa:ss", ":", 3), ["u", "[pa", "ss"]);
  assert.equal(detectSeparator('u;p;[{"a":"1|2|3|4"}]\nv;q;[]', 3), ";");
});

test("seller formats: 2fa, cookies in the middle, UA and token", () => {
  assert.deepEqual(formatFields("login:pass:2fa:mail:mailpass:ua"), [
    "login",
    "password",
    "totp",
    "email",
    "email_password",
    "user_agent",
  ]);
  const text = [
    'bob|pw1|JBSWY3DPEHPK3PXP|[{"name":"c_user","value":"1"}]|EAABsbCS1iHgBAKZBZB12345|Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    'ann|pw2|KRSXG5CTMVRXEZLU|[{"name":"xs","value":"2|3"}]|EAABsbCS1iHgBAKZBZB67890|Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
  ].join("\n");
  assert.deepEqual(guessImport(text), {
    format: "login:password:totp:cookies:token:user_agent",
    separator: "|",
  });
  const [row] = previewImport(
    text,
    "login:password:skip:cookies:notes:notes",
    "|",
  );
  assert.equal(row.cookies, '[{"name":"c_user","value":"1"}]');
  assert.equal(
    row.notes,
    "EAABsbCS1iHgBAKZBZB12345 · Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
  );
});
