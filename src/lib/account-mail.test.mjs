import assert from "node:assert/strict";
import test from "node:test";
import { importLib } from "./ts-test-loader.mjs";

const m = await importLib("account-mail");

const source = (patch) => ({
  id: "s",
  name: "",
  kind: "imap",
  address: "",
  imap_host: "",
  imap_port: 993,
  imap_user: "",
  has_imap_password: false,
  has_icloud_cookies: false,
  alias_count: 0,
  ...patch,
});

const alias = (patch) => ({
  id: "a",
  address: "",
  kind: "temp",
  service: "mail.tm",
  source_id: "",
  label: "",
  note: "",
  profile_ids: [],
  active: true,
  readable: true,
  has_password: true,
  created_at: 0,
  ...patch,
});

const SOURCES = [
  source({
    id: "ic",
    name: "Main iCloud",
    kind: "icloud",
    address: "me@icloud.com",
    has_icloud_cookies: true,
  }),
  source({ id: "gm", imap_user: "john@gmail.com" }),
  source({ id: "old", kind: "icloud", imap_user: "nobody" }),
];
const SERVICES = [
  { id: "mail.tm", name: "Mail.tm" },
  { id: "guerrilla", name: "" },
];

const ACCOUNT = {
  label: " Shop ",
  site: "https://www.shop.example/login",
  login: "Anna.Kozlova94@old.mail",
  profile_ids: ["p1"],
};

test("iCloud comes first, then plus aliases, then temp mail", () => {
  const methods = m.emailMethods(SOURCES, SERVICES);
  assert.deepEqual(methods.map(m.methodKey), [
    "hme:ic",
    "plus:ic",
    "plus:gm",
    "temp:mail.tm",
    "temp:guerrilla",
  ]);
  assert.deepEqual(
    methods.map((method) => method.title),
    [
      "Main iCloud",
      "me+…@icloud.com",
      "john+…@gmail.com",
      "Mail.tm",
      "guerrilla",
    ],
  );
  assert.deepEqual(m.emailMethods([], []), []);
  // An iCloud source without a name or address still gets a title.
  const bare = m.emailMethods([source({ has_icloud_cookies: true })], []);
  assert.equal(bare[0].title, "iCloud");
});

test("plus aliases need a real address", () => {
  assert.equal(m.plusBase(source({ address: " me@x.com " })), "me@x.com");
  assert.equal(
    m.plusBase(source({ address: "nope", imap_user: "u@y.org" })),
    "u@y.org",
  );
  assert.equal(
    m.plusBase(source({ address: "@x.com", imap_user: "user" })),
    "",
  );
  assert.equal(m.plusBase(source({ address: "a b@x.com" })), "");
  assert.equal(m.plusBase(source({})), "");
});

test("the remembered method wins while it exists", () => {
  const methods = m.emailMethods(SOURCES, SERVICES);
  const keyOf = (method) => (method ? m.methodKey(method) : undefined);
  assert.equal(
    keyOf(m.preferredMethod(methods, "temp:guerrilla")),
    "temp:guerrilla",
  );
  assert.equal(keyOf(m.preferredMethod(methods, "hme:deleted")), "hme:ic");
  assert.equal(keyOf(m.preferredMethod(methods, "")), "hme:ic");
  assert.equal(m.preferredMethod([], "temp:mail.tm"), undefined);
  assert.equal(m.normalizeMethodKey("temp:x"), "temp:x");
  assert.equal(m.normalizeMethodKey({}), "");
  assert.equal(m.normalizeMethodKey(undefined), "");
});

test("requests are labelled after the account", () => {
  const [hme, plus, , temp] = m.emailMethods(SOURCES, SERVICES);
  const common = {
    note: "FreeNut · shop.example",
    profile_ids: ["p1"],
    count: 1,
  };
  assert.deepEqual(m.emailRequest(hme, ACCOUNT), {
    kind: "hme",
    source_id: "ic",
    label: "Shop",
    ...common,
  });
  // An empty label makes the backend pick a random plus tag.
  assert.deepEqual(m.emailRequest(plus, ACCOUNT), {
    kind: "plus",
    source_id: "ic",
    label: "",
    ...common,
  });
  assert.deepEqual(m.emailRequest(temp, ACCOUNT), {
    kind: "temp",
    service: "mail.tm",
    label: "annakozlova9",
    ...common,
  });
  // Without a label the site names the address; without a site, FreeNut.
  assert.equal(
    m.emailRequest(hme, { ...ACCOUNT, label: "" }).label,
    "shop.example",
  );
  const bare = m.emailRequest(hme, {
    label: "",
    site: "",
    login: "",
    profile_ids: [],
  });
  assert.equal(bare.label, "FreeNut");
  assert.equal(bare.note, "FreeNut");
  assert.equal(
    m.emailRequest(hme, { ...ACCOUNT, site: "not a url ::" }).note,
    "FreeNut",
  );
  assert.equal(
    m.emailRequest(hme, { ...ACCOUNT, site: "Shop.Example" }).note,
    common.note,
  );
  // The request gets its own copy of the profile list.
  m.emailRequest(temp, ACCOUNT).profile_ids.push("p2");
  assert.deepEqual(ACCOUNT.profile_ids, ["p1"]);
});

test("mailbox hints are short latin names", () => {
  assert.equal(m.mailboxHint("Anna.Kozlova94@old.mail"), "annakozlova9");
  assert.equal(m.mailboxHint("  silent_fox "), "silentfox");
  assert.equal(m.mailboxHint("анна"), "");
  assert.equal(m.mailboxHint(""), "");
});

test("aliases are found without case and free ones listed newest first", () => {
  const aliases = [
    alias({ id: "1", address: "Old@Mail.tm", created_at: 1 }),
    alias({ id: "2", address: "used@x.com", created_at: 5 }),
    alias({ id: "3", address: "new@x.com", created_at: 9 }),
    alias({ id: "4", address: "off@x.com", created_at: 7, active: false }),
    alias({ id: "5", address: "broken", created_at: 8 }),
  ];
  assert.equal(m.findAlias(" old@mail.TM ", aliases)?.id, "1");
  assert.equal(m.findAlias("missing@x.com", aliases), undefined);
  assert.equal(m.findAlias("broken", aliases), undefined);
  assert.equal(m.findAlias("", aliases), undefined);
  const ids = (list) => list.map((a) => a.id);
  assert.deepEqual(ids(m.freeAliases(aliases, ["USED@x.com", ""])), ["3", "1"]);
  assert.deepEqual(ids(m.freeAliases(aliases, [], 1)), ["3"]);
  assert.deepEqual(ids(m.freeAliases(aliases, new Set(["new@x.com"]))), [
    "2",
    "1",
  ]);
  assert.deepEqual(ids(m.freeAliases([], [])), []);
  // The hub's own order is left alone.
  assert.deepEqual(ids(aliases), ["1", "2", "3", "4", "5"]);
});
