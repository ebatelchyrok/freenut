import assert from "node:assert/strict";
import test from "node:test";
import { importLib } from "./ts-test-loader.mjs";

const g = await importLib("account-generators");
const { BIP39_ENGLISH } = await importLib("bip39-wordlist");

function memoryStorage() {
  const data = new Map();
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => {
      data.set(key, String(value));
    },
  };
}

const brokenStorage = {
  getItem: () => {
    throw new Error("denied");
  },
  setItem: () => {
    throw new Error("full");
  },
};

const classesOf = (password) => ({
  lower: /[a-z]/.test(password),
  upper: /[A-Z]/.test(password),
  digits: /[0-9]/.test(password),
  symbols: /[^a-zA-Z0-9]/.test(password),
});

const ANNA = {
  first: "Анна",
  last: "Козлова",
  birthYear: 1994,
  birthMonth: 3,
  birthDay: 12,
};

test("a length alone keeps the quick one-click call", () => {
  const password = g.generatePassword(20);
  assert.equal(password.length, 20);
  assert.match(password, /[a-z]/);
  assert.match(password, /[A-Z]/);
  assert.match(password, /[0-9]/);
  assert.equal(g.generatePassword().length, 16);
  assert.notEqual(g.generatePassword(), g.generatePassword());
});

test("character passwords hold every chosen class and nothing else", () => {
  const random = g.seededRandomInt(7);
  const combos = [
    { lower: true, upper: true, digits: true, symbols: true },
    { lower: true, upper: false, digits: true, symbols: false },
    { lower: false, upper: true, digits: false, symbols: true },
    { lower: false, upper: false, digits: true, symbols: false },
    { lower: false, upper: false, digits: false, symbols: true },
  ];
  for (const combo of combos) {
    for (let i = 0; i < 200; i++) {
      const length = 6 + (i % 40);
      const password = g.generatePassword({ ...combo, length }, random);
      assert.equal(password.length, length);
      assert.deepEqual(classesOf(password), combo, password);
      if (combo.lower || combo.upper || combo.digits) {
        assert.match(password[0], /[a-zA-Z0-9]/, "no symbol comes first");
      }
    }
  }
});

test("look-alikes and unwanted symbols stay out", () => {
  const random = g.seededRandomInt(11);
  for (let i = 0; i < 300; i++) {
    const password = g.generatePassword({ length: 40 }, random);
    assert.doesNotMatch(password, /[Il1O0o|]/);
  }
  let lookAlikes = 0;
  for (let i = 0; i < 200; i++) {
    const password = g.generatePassword(
      { length: 30, symbolSet: "_-", avoidAmbiguous: false },
      random,
    );
    assert.match(password, /^[a-zA-Z0-9_-]+$/);
    assert.match(password, /[_-]/);
    if (/[Il1O0o]/.test(password)) lookAlikes++;
  }
  assert.ok(lookAlikes > 0, "look-alikes come back when allowed");
  assert.equal(g.cleanSymbols("a!b!@ #é§"), "!@#");
  assert.equal(g.cleanSymbols(""), "");
});

test("settings from storage are repaired, not trusted", () => {
  const d = g.DEFAULT_PASSWORD_OPTIONS;
  for (const raw of [undefined, null, "junk", 42, []]) {
    assert.deepEqual(g.normalizePasswordOptions(raw), { ...d });
  }
  const o = g.normalizePasswordOptions({
    mode: "bogus",
    length: 1000,
    words: 1,
    pinLength: "8",
    separator: "ab+-*=",
    symbolSet: "xyz",
    lower: "yes",
  });
  assert.equal(o.mode, "chars");
  assert.equal(o.length, 128);
  assert.equal(o.words, 3);
  assert.equal(o.pinLength, 8);
  assert.equal(o.separator, "+-*");
  assert.equal(o.symbolSet, "");
  assert.equal(o.lower, true);
  assert.equal(g.normalizePasswordOptions({ length: 12.6 }).length, 13);
  assert.equal(g.normalizePasswordOptions({ length: Number.NaN }).length, 16);
  assert.equal(g.normalizePasswordOptions({ length: "" }).length, 16);
  assert.equal(g.normalizePasswordOptions({ separator: "" }).separator, "");
  // With no class left, lowercase letters come back.
  const none = { lower: false, upper: false, digits: false, symbols: false };
  assert.equal(g.normalizePasswordOptions(none).lower, true);
  // An emptied symbol set is no class either.
  const emptySymbols = { ...none, symbols: true, symbolSet: "" };
  assert.equal(g.normalizePasswordOptions(emptySymbols).lower, true);
});

test("passphrases use BIP39 words, the separator and an optional number", () => {
  const random = g.seededRandomInt(3);
  const words = new Set(BIP39_ENGLISH);
  for (let i = 0; i < 100; i++) {
    const phrase = g.generatePassword(
      { mode: "words", words: 5, separator: "-", capitalize: true },
      random,
    );
    const parts = phrase.split("-");
    assert.equal(parts.length, 6);
    assert.match(parts[5], /^\d{2}$/);
    for (const part of parts.slice(0, 5)) {
      assert.match(part, /^[A-Z][a-z]+$/);
      assert.ok(words.has(part.toLowerCase()), part);
    }
  }
  const plain = g.generatePassword(
    {
      mode: "words",
      words: 3,
      separator: " ",
      capitalize: false,
      addNumber: false,
    },
    random,
  );
  assert.match(plain, /^[a-z]+ [a-z]+ [a-z]+$/);
  const glued = g.generatePassword(
    { mode: "words", words: 4, separator: "", addNumber: false },
    random,
  );
  assert.match(glued, /^(?:[A-Z][a-z]+){4}$/);
});

test("PINs are digits and never the obvious ones", () => {
  const random = g.seededRandomInt(5);
  for (let i = 0; i < 300; i++) {
    const length = 4 + (i % 9);
    const pin = g.generatePassword({ mode: "pin", pinLength: length }, random);
    assert.match(pin, /^\d+$/);
    assert.equal(pin.length, length);
    assert.equal(g.isTrivialPin(pin), false, pin);
  }
  for (const pin of ["0000", "1111", "1234", "4567", "9876", "3210"]) {
    assert.equal(g.isTrivialPin(pin), true, pin);
  }
  for (const pin of ["1235", "0101", "7391", "9", ""]) {
    assert.equal(g.isTrivialPin(pin), false, pin);
  }
  // A source that only gives zeros still ends (with the last try).
  assert.equal(
    g.generatePassword({ mode: "pin" }, () => 0),
    "000000",
  );
});

test("entropy and strength", () => {
  const close = (a, b) => Math.abs(a - b) < 1e-9;
  // 24 + 24 letters and 8 digits without look-alikes, 13 symbols.
  assert.ok(close(g.passwordEntropy(), 16 * Math.log2(69)));
  assert.ok(
    close(g.passwordEntropy({ mode: "words", words: 5, addNumber: false }), 55),
  );
  assert.ok(
    close(g.passwordEntropy({ mode: "pin", pinLength: 6 }), 6 * Math.log2(10)),
  );
  assert.equal(g.strengthOf(g.passwordEntropy()), "excellent");
  assert.equal(g.strengthOf(g.passwordEntropy({ mode: "pin" })), "weak");
  assert.equal(
    g.strengthOf(g.passwordEntropy({ mode: "words", words: 5 })),
    "strong",
  );
  for (const [bits, strength] of [
    [0, "weak"],
    [35.9, "weak"],
    [36, "fair"],
    [59.9, "fair"],
    [60, "strong"],
    [89.9, "strong"],
    [90, "excellent"],
  ]) {
    assert.equal(g.strengthOf(bits), strength, String(bits));
  }
  assert.equal(g.estimateEntropy(""), 0);
  assert.ok(g.estimateEntropy("aaaaaaaa") < g.estimateEntropy("abcdefgh"));
  assert.ok(g.estimateEntropy("abcdefgh") < g.estimateEntropy("abcdEFG1"));
  assert.ok(g.estimateEntropy("abcdEFG1") < g.estimateEntropy("abcdEFG1!"));
  assert.equal(g.strengthOf(g.estimateEntropy("password")), "weak");
  assert.equal(
    g.strengthOf(g.estimateEntropy(g.generatePassword())),
    "excellent",
  );
});

test("presets are applied and recognised", () => {
  let options = g.normalizePasswordOptions({});
  assert.equal(g.matchingPreset(options), "strong");
  for (const name of g.PASSWORD_PRESET_NAMES) {
    options = g.applyPreset(options, name);
    assert.equal(g.matchingPreset(options), name);
  }
  assert.equal(
    g.matchingPreset({ ...options, mode: "chars", length: 17 }),
    null,
  );
  // A character preset brings the letters back.
  const noLetters = g.normalizePasswordOptions({ lower: false, upper: false });
  const strong = g.applyPreset(noLetters, "strong");
  assert.equal(strong.lower, true);
  assert.equal(strong.upper, true);
  // A passphrase preset keeps the chosen separator.
  const dotted = g.normalizePasswordOptions({ separator: "." });
  assert.equal(g.applyPreset(dotted, "phrase").separator, ".");
});

test("the system source is uniform and checks its range", () => {
  const counts = new Array(6).fill(0);
  for (let i = 0; i < 6000; i++) counts[g.secureRandomInt(6)]++;
  for (const count of counts) {
    assert.ok(count > 800 && count < 1200, String(counts));
  }
  assert.equal(g.secureRandomInt(1), 0);
  assert.ok(g.secureRandomInt(2 ** 32) < 2 ** 32);
  for (const bad of [0, -1, 1.5, 2 ** 33, Number.NaN]) {
    assert.throws(() => g.secureRandomInt(bad), RangeError);
  }
});

test("a seeded source repeats itself", () => {
  const take = (seed) => {
    const random = g.seededRandomInt(seed);
    return Array.from({ length: 20 }, () => random(1000));
  };
  assert.deepEqual(take(42), take(42));
  assert.notDeepEqual(take(42), take(43));
  assert.ok(take(1).every((n) => Number.isInteger(n) && n >= 0 && n < 1000));
  assert.equal(
    g.generatePassword({}, g.seededRandomInt(1)),
    g.generatePassword({}, g.seededRandomInt(1)),
  );
});

test("settings are remembered and broken storage falls back", () => {
  const storage = memoryStorage();
  assert.deepEqual(g.loadPasswordOptions(storage), {
    ...g.DEFAULT_PASSWORD_OPTIONS,
  });
  g.savePasswordOptions(
    { ...g.DEFAULT_PASSWORD_OPTIONS, length: 24, symbols: false },
    storage,
  );
  assert.equal(g.loadPasswordOptions(storage).length, 24);
  assert.equal(g.loadPasswordOptions(storage).symbols, false);
  storage.setItem(g.PASSWORD_OPTIONS_KEY, "{broken");
  assert.deepEqual(g.loadPasswordOptions(storage), {
    ...g.DEFAULT_PASSWORD_OPTIONS,
  });
  g.saveNicknameOptions(
    { ...g.DEFAULT_NICKNAME_OPTIONS, style: "words", maxLength: 99 },
    storage,
  );
  assert.deepEqual(g.loadNicknameOptions(storage), {
    ...g.DEFAULT_NICKNAME_OPTIONS,
    style: "words",
    maxLength: 30,
  });
  assert.deepEqual(g.loadNicknameOptions(brokenStorage), {
    ...g.DEFAULT_NICKNAME_OPTIONS,
  });
  assert.doesNotThrow(() =>
    g.saveNicknameOptions(g.DEFAULT_NICKNAME_OPTIONS, brokenStorage),
  );
  assert.equal(
    g.loadSetting("missing", (raw) => raw ?? "none", storage),
    "none",
  );
  g.saveSetting("x", { a: 1 }, storage);
  assert.equal(storage.data.get("x"), '{"a":1}');
  // Without any storage the defaults still work.
  assert.equal(
    g.loadSetting("x", (raw) => raw ?? "none", undefined),
    "none",
  );
});

test("latinize matches the backend", () => {
  const cases = {
    Фёдорова: "fedorova",
    Müller: "mueller",
    Łukasz: "lukasz",
    Yılmaz: "yilmaz",
    Щукин: "shchukin",
    Їжак: "yizhak",
    "Jean-Luc O'Neil": "jeanluconeil",
    Çağrı: "cagri",
    "Søren Ærø": "soerenaeroe",
    Объявление: "obyavlenie",
    "Agnieszka Wiśniewska": "agnieszkawisniewska",
    "José 2": "jose2",
    山田: "",
  };
  for (const [input, output] of Object.entries(cases)) {
    assert.equal(g.latinize(input), output, input);
  }
});

test("nicknames look like real logins with any options", () => {
  const random = g.seededRandomInt(99);
  for (const style of g.NICKNAME_STYLES) {
    for (const digits of g.NICKNAME_DIGITS) {
      for (const separators of [true, false]) {
        for (let i = 0; i < 60; i++) {
          const maxLength = 6 + (i % 25);
          const options = { style, digits, separators, maxLength };
          const person = i % 2 === 0 ? ANNA : undefined;
          const nick = g.generateNickname(options, person, random);
          const where = `${style}/${digits}/${separators}: ${nick}`;
          assert.equal(g.isNickname(nick), true, where);
          assert.ok(nick.length >= 5 && nick.length <= maxLength, where);
          if (!separators) assert.match(nick, /^[a-z0-9]+$/, where);
          if (digits === "never") assert.doesNotMatch(nick, /\d/, where);
        }
      }
    }
  }
});

test("name nicknames come from the person", () => {
  const random = g.seededRandomInt(5);
  for (let i = 0; i < 200; i++) {
    const nick = g.generateNickname(
      { style: "name", digits: "never", maxLength: 30 },
      ANNA,
      random,
    );
    assert.ok(nick.includes("anna") || nick.includes("kozlova"), nick);
  }
  const birthday = /(?:94|1994|1203)$/;
  let fromBirthday = 0;
  for (let i = 0; i < 200; i++) {
    const nick = g.generateNickname(
      { style: "name", digits: "always", maxLength: 30 },
      ANNA,
      random,
    );
    assert.match(nick, /\d$/, nick);
    if (birthday.test(nick)) fromBirthday++;
  }
  assert.ok(fromBirthday > 50, `${fromBirthday} of 200 use the birthday`);
  for (let i = 0; i < 100; i++) {
    const nick = g.generateNickname({ style: "words" }, ANNA, random);
    assert.ok(!nick.includes("anna") && !nick.includes("kozlova"), nick);
  }
  // Without a person, made-up names are used.
  const anyone = g.generateNickname({ style: "name" }, undefined, random);
  assert.equal(g.isNickname(anyone), true, anyone);
});

test("suggestions are distinct", () => {
  const list = g.nicknameSuggestions(8, {}, ANNA, g.seededRandomInt(1));
  assert.equal(list.length, 8);
  assert.equal(new Set(list).size, 8);
  assert.ok(list.every((nick) => g.isNickname(nick)));
  assert.deepEqual(g.nicknameSuggestions(0), []);
});

test("nickname checks and options", () => {
  for (const nick of ["anna", "anna.k94", "silent_fox", "a1"]) {
    assert.equal(g.isNickname(nick), true, nick);
  }
  for (const nick of [
    "",
    "1anna",
    "_anna",
    "anna_",
    "an..na",
    "an._na",
    "Anna",
    "an na",
    "анна",
  ]) {
    assert.equal(g.isNickname(nick), false, nick);
  }
  assert.deepEqual(
    g.normalizeNicknameOptions({
      style: "x",
      digits: "x",
      separators: 1,
      maxLength: 2,
    }),
    { ...g.DEFAULT_NICKNAME_OPTIONS, maxLength: 6 },
  );
  assert.deepEqual(g.normalizeNicknameOptions("junk"), {
    ...g.DEFAULT_NICKNAME_OPTIONS,
  });
});

test("personas feed nicknames and the notes", () => {
  const persona = {
    first_name: "Анна",
    last_name: "Козлова",
    latin_first: "anna",
    latin_last: "kozlova",
    female: true,
    birth_date: "1994-03-12",
    username: "anna.kozlova94",
    city: "Москва",
    country: "Россия",
  };
  assert.deepEqual(g.personaPerson(persona), {
    first: "anna",
    last: "kozlova",
    birthYear: 1994,
    birthMonth: 3,
    birthDay: 12,
  });
  assert.deepEqual(
    g.personaPerson({ ...persona, latin_first: "", birth_date: "" }),
    {
      first: "Анна",
      last: "kozlova",
      birthYear: undefined,
      birthMonth: undefined,
      birthDay: undefined,
    },
  );
  const line = g.personaLine(persona, "Persona");
  assert.equal(line, "Persona: Анна Козлова, 1994-03-12, Москва (Россия)");
  assert.equal(
    g.personaLine({ ...persona, city: "" }, "P"),
    "P: Анна Козлова, 1994-03-12, Россия",
  );
  assert.equal(g.withPersonaLine("", line, "Persona"), line);
  assert.equal(
    g.withPersonaLine("bought 01.02\nproxy de", line, "Persona"),
    `${line}\nbought 01.02\nproxy de`,
  );
  assert.equal(
    g.withPersonaLine(
      "Persona: Old Name, 1990-01-01\nbought 01.02",
      line,
      "Persona",
    ),
    `${line}\nbought 01.02`,
  );
  // The persona's name makes name nicknames.
  const nick = g.generateNickname(
    { style: "name", digits: "never" },
    g.personaPerson(persona),
    g.seededRandomInt(2),
  );
  assert.ok(nick.includes("anna") || nick.includes("kozlova"), nick);
});

test("persona locales follow the interface language until chosen", () => {
  assert.equal(g.normalizePersonaLocale("ru-RU"), "ru");
  assert.equal(g.normalizePersonaLocale("pt_BR"), "pt");
  assert.equal(g.normalizePersonaLocale("ja"), "en");
  assert.equal(g.normalizePersonaLocale("ja", "de"), "de");
  assert.equal(g.normalizePersonaLocale(42), "en");
  const storage = memoryStorage();
  assert.equal(g.loadPersonaLocale("uk-UA", storage), "uk");
  assert.equal(g.loadPersonaLocale("zh", storage), "en");
  g.savePersonaLocale("tr", storage);
  assert.equal(g.loadPersonaLocale("uk", storage), "tr");
  assert.equal(g.loadPersonaLocale("de", brokenStorage), "de");
});
