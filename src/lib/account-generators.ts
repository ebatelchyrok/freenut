/**
 * Generators for the account editor: passwords (one click, or tuned),
 * realistic nicknames and the notes line that remembers who an account
 * "is". Pure functions: randomness comes from the system CSPRNG unless the
 * caller (a test) passes its own source.
 */
import { BIP39_ENGLISH } from "./bip39-wordlist";

/** An integer in [0, max). */
export type RandomInt = (max: number) => number;

/** Uniform integers from `crypto.getRandomValues`, without modulo bias. */
export const secureRandomInt: RandomInt = (max) => {
  if (!Number.isInteger(max) || max < 1 || max > 2 ** 32) {
    throw new RangeError(`Bad random range: ${max}`);
  }
  const limit = 2 ** 32 - (2 ** 32 % max);
  const buffer = new Uint32Array(1);
  let value: number;
  do {
    crypto.getRandomValues(buffer);
    value = buffer[0];
  } while (value >= limit);
  return value % max;
};

/** A repeatable source (mulberry32) for tests and stable previews. */
export function seededRandomInt(seed: number): RandomInt {
  let state = seed >>> 0;
  return (max) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * max);
  };
}

function pick<T>(items: readonly T[], random: RandomInt): T {
  return items[random(items.length)];
}

function shuffle<T>(items: T[], random: RandomInt): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

type Loose<T> = { [K in keyof T]?: unknown };

function asObject<T>(raw: unknown): Loose<T> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Loose<T>)
    : {};
}

function clampInt(
  value: unknown,
  [min, max]: readonly [number, number],
  fallback: number,
): number {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

// --- Remembered choices ----------------------------------------------------

/** Where the editor keeps its generator settings (localStorage in the app). */
export type SettingsStorage = Pick<Storage, "getItem" | "setItem">;

function browserStorage(): SettingsStorage | undefined {
  // Node 25 has a localStorage of its own and warns when it is touched
  // without --localstorage-file; outside a window there is nothing to keep.
  if (typeof window === "undefined") return undefined;
  try {
    return window.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/** A remembered setting; a missing or broken value gives the defaults. */
export function loadSetting<T>(
  key: string,
  normalize: (raw: unknown) => T,
  storage: SettingsStorage | undefined = browserStorage(),
): T {
  let raw: unknown;
  try {
    const text = storage?.getItem(key);
    raw = text ? JSON.parse(text) : undefined;
  } catch {
    raw = undefined;
  }
  return normalize(raw);
}

export function saveSetting(
  key: string,
  value: unknown,
  storage: SettingsStorage | undefined = browserStorage(),
): void {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    // Storage is full or blocked: the choice just isn't remembered.
  }
}

// --- Passwords -------------------------------------------------------------

export const PASSWORD_MODES = ["chars", "words", "pin"] as const;
export type PasswordMode = (typeof PASSWORD_MODES)[number];

export interface PasswordOptions {
  mode: PasswordMode;
  /** Characters of a "chars" password. */
  length: number;
  lower: boolean;
  upper: boolean;
  digits: boolean;
  symbols: boolean;
  /** The symbols to use: some sites accept only a few. */
  symbolSet: string;
  /** Leave out look-alikes (l I 1 O 0 o |), easier to retype. */
  avoidAmbiguous: boolean;
  /** Words of a passphrase. */
  words: number;
  separator: string;
  capitalize: boolean;
  /** Add a number to a passphrase: many sites want a digit. */
  addNumber: boolean;
  /** Digits of a PIN. */
  pinLength: number;
}

export const DEFAULT_SYMBOLS = "!@#$%^&*-_=+?";

export const PASSWORD_LIMITS = {
  length: [6, 128],
  words: [3, 12],
  pinLength: [4, 12],
} as const;

export const DEFAULT_PASSWORD_OPTIONS: Readonly<PasswordOptions> = {
  mode: "chars",
  length: 16,
  lower: true,
  upper: true,
  digits: true,
  symbols: true,
  symbolSet: DEFAULT_SYMBOLS,
  avoidAmbiguous: true,
  words: 4,
  separator: "-",
  capitalize: true,
  addNumber: true,
  pinLength: 6,
};

export const PASSWORD_PRESET_NAMES = [
  "strong",
  "noSymbols",
  "long",
  "phrase",
  "pin",
] as const;
export type PasswordPreset = (typeof PASSWORD_PRESET_NAMES)[number];

/** One-click setups of the generator panel. */
export const PASSWORD_PRESETS: Readonly<
  Record<PasswordPreset, Partial<PasswordOptions>>
> = {
  strong: { mode: "chars", length: 16, digits: true, symbols: true },
  noSymbols: { mode: "chars", length: 16, digits: true, symbols: false },
  long: { mode: "chars", length: 32, digits: true, symbols: true },
  phrase: { mode: "words", words: 5, addNumber: true },
  pin: { mode: "pin", pinLength: 6 },
};

/** The preset `options` match, to highlight it; null when tuned by hand. */
export function matchingPreset(
  options: PasswordOptions,
): PasswordPreset | null {
  for (const name of PASSWORD_PRESET_NAMES) {
    const preset = PASSWORD_PRESETS[name];
    const keys = Object.keys(preset) as Array<keyof PasswordOptions>;
    if (keys.every((key) => options[key] === preset[key])) return name;
  }
  return null;
}

/** The settings with a preset applied; a chars preset keeps letters on. */
export function applyPreset(
  options: PasswordOptions,
  name: PasswordPreset,
): PasswordOptions {
  const preset = PASSWORD_PRESETS[name];
  const letters = preset.mode === "chars" ? { lower: true, upper: true } : {};
  return normalizePasswordOptions({ ...options, ...letters, ...preset });
}

const LOWER = "abcdefghijklmnopqrstuvwxyz";
const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGITS = "0123456789";
const LOOK_ALIKES = "Il1O0o|";

function isSymbol(char: string): boolean {
  const code = char.charCodeAt(0);
  return (
    char.length === 1 && code > 32 && code < 127 && !/[a-z0-9]/i.test(char)
  );
}

/** Printable ASCII symbols of `text`, each once, in the order typed. */
export function cleanSymbols(text: string): string {
  let out = "";
  for (const char of text) {
    if (isSymbol(char) && !out.includes(char)) out += char;
  }
  return out;
}

function cleanSeparator(text: string): string {
  return [...text]
    .filter((char) => !/[\p{L}\p{N}]/u.test(char))
    .slice(0, 3)
    .join("");
}

function characterClasses(options: PasswordOptions): string[][] {
  const keep = (set: string) =>
    [...set].filter(
      (char) => !(options.avoidAmbiguous && LOOK_ALIKES.includes(char)),
    );
  const classes: string[][] = [];
  if (options.lower) classes.push(keep(LOWER));
  if (options.upper) classes.push(keep(UPPER));
  if (options.digits) classes.push(keep(DIGITS));
  if (options.symbols) classes.push(keep(options.symbolSet));
  return classes.filter((set) => set.length > 0);
}

/**
 * Settings from storage or the panel, made safe: a known mode, numbers in
 * range, symbols that are symbols and at least one character class.
 */
export function normalizePasswordOptions(raw: unknown): PasswordOptions {
  const input = asObject<PasswordOptions>(raw);
  const d = DEFAULT_PASSWORD_OPTIONS;
  const options: PasswordOptions = {
    mode: oneOf(input.mode, PASSWORD_MODES, d.mode),
    length: clampInt(input.length, PASSWORD_LIMITS.length, d.length),
    lower: flag(input.lower, d.lower),
    upper: flag(input.upper, d.upper),
    digits: flag(input.digits, d.digits),
    symbols: flag(input.symbols, d.symbols),
    symbolSet:
      typeof input.symbolSet === "string"
        ? cleanSymbols(input.symbolSet)
        : d.symbolSet,
    avoidAmbiguous: flag(input.avoidAmbiguous, d.avoidAmbiguous),
    words: clampInt(input.words, PASSWORD_LIMITS.words, d.words),
    separator:
      typeof input.separator === "string"
        ? cleanSeparator(input.separator)
        : d.separator,
    capitalize: flag(input.capitalize, d.capitalize),
    addNumber: flag(input.addNumber, d.addNumber),
    pinLength: clampInt(
      input.pinLength,
      PASSWORD_LIMITS.pinLength,
      d.pinLength,
    ),
  };
  if (characterClasses(options).length === 0) options.lower = true;
  return options;
}

/** All the same digit or a straight run (1234, 9876): the first guesses. */
export function isTrivialPin(pin: string): boolean {
  const digits = [...pin].map(Number);
  const steps = digits.slice(1).map((digit, i) => digit - digits[i]);
  if (steps.length === 0) return false;
  return [0, 1, -1].some((step) => steps.every((s) => s === step));
}

function generatePin(length: number, random: RandomInt): string {
  let pin = "";
  for (let attempt = 0; attempt < 20; attempt++) {
    pin = Array.from({ length }, () => String(random(10))).join("");
    if (!isTrivialPin(pin)) break;
  }
  return pin;
}

function generatePassphrase(options: PasswordOptions, random: RandomInt) {
  const words = Array.from({ length: options.words }, () => {
    const word = pick(BIP39_ENGLISH, random);
    return options.capitalize
      ? `${word.charAt(0).toUpperCase()}${word.slice(1)}`
      : word;
  });
  if (options.addNumber) words.push(String(10 + random(90)));
  return words.join(options.separator);
}

/**
 * A password by `options` (a length alone keeps the old call working).
 * Character passwords hold every chosen class and never start with a
 * symbol, which some sign-up forms refuse.
 */
export function generatePassword(
  options: number | Partial<PasswordOptions> = {},
  random: RandomInt = secureRandomInt,
): string {
  const o = normalizePasswordOptions({
    ...DEFAULT_PASSWORD_OPTIONS,
    ...(typeof options === "number" ? { length: options } : options),
  });
  if (o.mode === "pin") return generatePin(o.pinLength, random);
  if (o.mode === "words") return generatePassphrase(o, random);
  const classes = characterClasses(o);
  const pool = classes.flat();
  const chars = classes.slice(0, o.length).map((set) => pick(set, random));
  while (chars.length < o.length) chars.push(pick(pool, random));
  shuffle(chars, random);
  if (isSymbol(chars[0])) {
    const letter = chars.findIndex((char) => !isSymbol(char));
    if (letter > 0) [chars[0], chars[letter]] = [chars[letter], chars[0]];
  }
  return chars.join("");
}

/** Bits of guessing a password made with `options` takes. */
export function passwordEntropy(options: Partial<PasswordOptions> = {}) {
  const o = normalizePasswordOptions({
    ...DEFAULT_PASSWORD_OPTIONS,
    ...options,
  });
  if (o.mode === "pin") return o.pinLength * Math.log2(10);
  if (o.mode === "words") {
    const number = o.addNumber ? Math.log2(90) : 0;
    return o.words * Math.log2(BIP39_ENGLISH.length) + number;
  }
  return o.length * Math.log2(characterClasses(o).flat().length);
}

/** A rough strength of any password: a typed or an imported one. */
export function estimateEntropy(password: string): number {
  const chars = [...password];
  if (chars.length === 0) return 0;
  let pool = 0;
  if (/[a-z]/.test(password)) pool += 26;
  if (/[A-Z]/.test(password)) pool += 26;
  if (/[0-9]/.test(password)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(password)) pool += 33;
  const unique = new Set(chars).size;
  return (unique + (chars.length - unique) / 4) * Math.log2(pool);
}

export type PasswordStrength = "weak" | "fair" | "strong" | "excellent";

export function strengthOf(bits: number): PasswordStrength {
  if (bits < 36) return "weak";
  if (bits < 60) return "fair";
  if (bits < 90) return "strong";
  return "excellent";
}

export const PASSWORD_OPTIONS_KEY = "freenut.accounts.passwordOptions";

export function loadPasswordOptions(storage?: SettingsStorage) {
  return loadSetting(PASSWORD_OPTIONS_KEY, normalizePasswordOptions, storage);
}

export function savePasswordOptions(
  options: PasswordOptions,
  storage?: SettingsStorage,
): void {
  saveSetting(PASSWORD_OPTIONS_KEY, normalizePasswordOptions(options), storage);
}

// --- Nicknames -------------------------------------------------------------

export const NICKNAME_STYLES = ["mixed", "name", "words"] as const;
/** From the persona's name, from words (nothing personal), or both. */
export type NicknameStyle = (typeof NICKNAME_STYLES)[number];

export const NICKNAME_DIGITS = ["sometimes", "always", "never"] as const;
export type NicknameDigits = (typeof NICKNAME_DIGITS)[number];

export interface NicknameOptions {
  style: NicknameStyle;
  /** Allow "." and "_" between the parts; some sites refuse them. */
  separators: boolean;
  digits: NicknameDigits;
  maxLength: number;
}

export const NICKNAME_LENGTH = [6, 30] as const;
const MIN_NICKNAME = 5;

export const DEFAULT_NICKNAME_OPTIONS: Readonly<NicknameOptions> = {
  style: "mixed",
  separators: true,
  digits: "sometimes",
  maxLength: 20,
};

export function normalizeNicknameOptions(raw: unknown): NicknameOptions {
  const input = asObject<NicknameOptions>(raw);
  const d = DEFAULT_NICKNAME_OPTIONS;
  return {
    style: oneOf(input.style, NICKNAME_STYLES, d.style),
    separators: flag(input.separators, d.separators),
    digits: oneOf(input.digits, NICKNAME_DIGITS, d.digits),
    maxLength: clampInt(input.maxLength, NICKNAME_LENGTH, d.maxLength),
  };
}

/** A person to build nicknames from; names in any script are latinized. */
export interface NicknamePerson {
  first: string;
  last: string;
  birthYear?: number;
  birthMonth?: number;
  birthDay?: number;
}

const LATIN_SPEC = `
а a б b в v г g ґ g д d е e ё e є ye ж zh з z и i і i ї yi й y к k л l
м m н n о o п p р r с s т t у u ф f х kh ц ts ч ch ш sh щ shch ъ - ь -
ы y э e ю yu я ya ä ae æ ae ö oe ø oe ü ue ß ss à a á a â a ã a å a ą a
ç c ć c č c è e é e ê e ë e ę e ì i í i î i ï i ı i ł l ñ n ń n ò o ó o
ô o õ o ś s š s ş s ù u ú u û u ý y ÿ y ź z ż z ž z ğ g
`;

function parseLatinSpec(spec: string): Map<string, string> {
  const tokens = spec.trim().split(/\s+/);
  const map = new Map<string, string>();
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    map.set(tokens[i], tokens[i + 1] === "-" ? "" : tokens[i + 1]);
  }
  return map;
}

const LATIN = parseLatinSpec(LATIN_SPEC);

/** Lowercase latin letters and digits of `text`, as the backend makes them. */
export function latinize(text: string): string {
  let out = "";
  for (const char of text.toLowerCase()) {
    out += /[a-z0-9]/.test(char) ? char : (LATIN.get(char) ?? "");
  }
  return out;
}

const FALLBACK_FIRST = [
  "alex",
  "anna",
  "max",
  "kate",
  "daniel",
  "maria",
  "nick",
  "sofia",
  "ivan",
  "emma",
  "leo",
  "olivia",
  "mark",
  "eva",
  "denis",
  "lisa",
  "artem",
  "nina",
  "victor",
  "julia",
  "roman",
  "alina",
  "oscar",
  "mila",
  "peter",
  "diana",
  "sam",
  "vera",
  "igor",
  "lena",
];

const FALLBACK_LAST = [
  "smith",
  "miller",
  "novak",
  "walker",
  "fischer",
  "martin",
  "young",
  "garcia",
  "weber",
  "taylor",
  "schmidt",
  "brown",
  "rossi",
  "kim",
  "lee",
  "silva",
  "moreau",
  "jensen",
  "berg",
  "hart",
];

const ADJECTIVES = [
  "silent",
  "lucky",
  "brave",
  "quiet",
  "sunny",
  "wild",
  "cosmic",
  "frozen",
  "golden",
  "rapid",
  "lazy",
  "happy",
  "clever",
  "crazy",
  "dark",
  "bright",
  "swift",
  "mellow",
  "fuzzy",
  "stormy",
  "velvet",
  "lunar",
  "neon",
  "rusty",
  "salty",
  "sleepy",
  "urban",
  "misty",
  "noble",
  "retro",
  "royal",
  "solar",
  "spicy",
  "tiny",
  "witty",
  "icy",
  "bold",
  "calm",
  "cool",
  "epic",
  "gentle",
  "hidden",
  "jolly",
  "little",
  "magic",
  "mighty",
  "odd",
  "proud",
  "red",
  "blue",
  "green",
  "grey",
  "silver",
  "polar",
  "wise",
  "free",
  "lost",
  "late",
  "night",
  "sweet",
];

const NOUNS = [
  "fox",
  "wolf",
  "panda",
  "tiger",
  "raven",
  "otter",
  "falcon",
  "koala",
  "lynx",
  "bear",
  "owl",
  "shark",
  "dragon",
  "phoenix",
  "comet",
  "pixel",
  "river",
  "storm",
  "maple",
  "cedar",
  "pine",
  "ocean",
  "rocket",
  "ninja",
  "pilot",
  "rider",
  "hunter",
  "ghost",
  "coder",
  "gamer",
  "dreamer",
  "wizard",
  "knight",
  "viking",
  "nomad",
  "drifter",
  "jaguar",
  "badger",
  "beaver",
  "bison",
  "cobra",
  "coyote",
  "eagle",
  "hawk",
  "moose",
  "puma",
  "rabbit",
  "walrus",
  "zebra",
  "cactus",
  "mango",
  "pepper",
  "muffin",
  "cookie",
  "waffle",
  "noodle",
  "pickle",
  "sparrow",
  "robin",
  "tulip",
  "lotus",
  "echo",
  "nova",
  "orbit",
  "atlas",
  "blaze",
  "frost",
  "shadow",
  "spark",
  "thunder",
  "breeze",
  "meadow",
  "harbor",
  "canyon",
  "summit",
  "berry",
  "cherry",
  "melon",
  "peach",
  "bunny",
];

const PREFIXES = ["the", "its", "real", "just", "im"];
const JOINERS = [".", "_", ""];

interface Pieces {
  first: string;
  last: string;
  adjective: string;
  noun: string;
  otherNoun: string;
  prefix: string;
}

interface Pattern {
  kind: NicknameStyle;
  parts: (p: Pieces) => string[];
  /** Too plain without a number ("anna" alone). */
  needsDigits?: boolean;
}

const PATTERNS: readonly Pattern[] = [
  { kind: "name", parts: (p) => [p.first, p.last] },
  { kind: "name", parts: (p) => [p.first.charAt(0), p.last] },
  {
    kind: "name",
    parts: (p) => [p.first, p.last.charAt(0)],
    needsDigits: true,
  },
  { kind: "name", parts: (p) => [p.last, p.first] },
  { kind: "name", parts: (p) => [p.first], needsDigits: true },
  { kind: "name", parts: (p) => [`${p.first}${p.last}`] },
  { kind: "mixed", parts: (p) => [p.first, p.noun] },
  { kind: "mixed", parts: (p) => [p.adjective, p.first] },
  { kind: "mixed", parts: (p) => [`${p.prefix}${p.first}`] },
  { kind: "words", parts: (p) => [p.adjective, p.noun] },
  { kind: "words", parts: (p) => [`${p.adjective}${p.noun}`] },
  { kind: "words", parts: (p) => [p.noun, p.otherNoun] },
  { kind: "words", parts: (p) => [p.noun], needsDigits: true },
  { kind: "words", parts: (p) => [`${p.prefix}${p.adjective}${p.noun}`] },
];

/** A login most sites accept: a letter first, single "." or "_" inside. */
export function isNickname(text: string): boolean {
  return /^[a-z][a-z0-9]*(?:[._][a-z0-9]+)*$/.test(text);
}

function tidyNickname(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9._]/g, "")
    .replace(/[._]{2,}/g, (run) => run.charAt(0))
    .replace(/^[^a-z]+/, "")
    .replace(/[._]+$/, "");
}

function completePerson(
  person: NicknamePerson | undefined,
  random: RandomInt,
): Required<NicknamePerson> {
  const year = person?.birthYear ?? 0;
  const month = person?.birthMonth ?? 0;
  const day = person?.birthDay ?? 0;
  return {
    first: latinize(person?.first ?? "") || pick(FALLBACK_FIRST, random),
    last: latinize(person?.last ?? "") || pick(FALLBACK_LAST, random),
    birthYear: year > 1900 && year < 2100 ? year : 1980 + random(25),
    birthMonth: month >= 1 && month <= 12 ? month : 1 + random(12),
    birthDay: day >= 1 && day <= 31 ? day : 1 + random(28),
  };
}

function digitTail(person: Required<NicknamePerson>, random: RandomInt) {
  const pad = (n: number) => String(n).padStart(2, "0");
  switch (random(5)) {
    case 0:
      return pad(person.birthYear % 100);
    case 1:
      return String(person.birthYear);
    case 2:
      return `${pad(person.birthDay)}${pad(person.birthMonth)}`;
    case 3:
      return String(100 + random(900));
    default:
      return String(1 + random(99));
  }
}

/**
 * A nickname like people pick: "anna.kozlova94", "silent_fox",
 * "itsanna". With a person the name patterns use their name and birthday.
 */
export function generateNickname(
  options: Partial<NicknameOptions> = {},
  person?: NicknamePerson,
  random: RandomInt = secureRandomInt,
): string {
  const o = normalizeNicknameOptions({
    ...DEFAULT_NICKNAME_OPTIONS,
    ...options,
  });
  const who = completePerson(person, random);
  const patterns = PATTERNS.filter(
    (p) =>
      (o.style === "mixed" || p.kind === o.style) &&
      !(p.needsDigits && o.digits === "never"),
  );
  for (let attempt = 0; attempt < 50; attempt++) {
    const pattern = pick(patterns, random);
    const noun = pick(NOUNS, random);
    const otherNoun = pick(
      NOUNS.filter((n) => n !== noun),
      random,
    );
    const pieces: Pieces = {
      first: who.first,
      last: who.last,
      adjective: pick(ADJECTIVES, random),
      noun,
      otherNoun,
      prefix: pick(PREFIXES, random),
    };
    const joiner = o.separators ? pick(JOINERS, random) : "";
    const withDigits =
      pattern.needsDigits ||
      o.digits === "always" ||
      (o.digits === "sometimes" && random(2) === 0);
    const base = pattern
      .parts(pieces)
      .filter((part) => part !== "")
      .join(joiner);
    const glue = o.separators && random(5) === 0 ? "_" : "";
    const tail = withDigits ? `${glue}${digitTail(who, random)}` : "";
    const nick = tidyNickname(`${base}${tail}`);
    const fits = nick.length >= MIN_NICKNAME && nick.length <= o.maxLength;
    if (fits && isNickname(nick)) return nick;
  }
  const words = tidyNickname(
    `${pick(ADJECTIVES, random)}${pick(NOUNS, random)}`,
  );
  return words.slice(0, o.maxLength);
}

/** `count` different nicknames (fewer only if the options allow fewer). */
export function nicknameSuggestions(
  count: number,
  options: Partial<NicknameOptions> = {},
  person?: NicknamePerson,
  random: RandomInt = secureRandomInt,
): string[] {
  const out = new Set<string>();
  for (let attempt = 0; out.size < count && attempt < count * 10; attempt++) {
    out.add(generateNickname(options, person, random));
  }
  return [...out];
}

export const NICKNAME_OPTIONS_KEY = "freenut.accounts.nicknameOptions";

export function loadNicknameOptions(storage?: SettingsStorage) {
  return loadSetting(NICKNAME_OPTIONS_KEY, normalizeNicknameOptions, storage);
}

export function saveNicknameOptions(
  options: NicknameOptions,
  storage?: SettingsStorage,
): void {
  saveSetting(NICKNAME_OPTIONS_KEY, normalizeNicknameOptions(options), storage);
}

// --- Personas --------------------------------------------------------------

/** A made-up person from the backend (`accounts_persona`). */
export interface Persona {
  first_name: string;
  last_name: string;
  latin_first: string;
  latin_last: string;
  female: boolean;
  /** YYYY-MM-DD */
  birth_date: string;
  username: string;
  city: string;
  country: string;
}

export const PERSONA_LOCALES = [
  "en",
  "ru",
  "uk",
  "de",
  "fr",
  "es",
  "pt",
  "it",
  "pl",
  "tr",
] as const;
export type PersonaLocale = (typeof PERSONA_LOCALES)[number];

/** The persona locale for `raw` ("ru-RU" is "ru"), else `fallback`. */
export function normalizePersonaLocale(
  raw: unknown,
  fallback: PersonaLocale = "en",
): PersonaLocale {
  const code =
    typeof raw === "string" ? raw.toLowerCase().split(/[-_]/)[0] : "";
  return oneOf(code, PERSONA_LOCALES, fallback);
}

export const PERSONA_LOCALE_KEY = "freenut.accounts.personaLocale";

/** The remembered persona locale, else the one of the interface language. */
export function loadPersonaLocale(
  uiLanguage: string,
  storage?: SettingsStorage,
): PersonaLocale {
  const fallback = normalizePersonaLocale(uiLanguage);
  return loadSetting(
    PERSONA_LOCALE_KEY,
    (raw) => normalizePersonaLocale(raw, fallback),
    storage,
  );
}

export function savePersonaLocale(
  locale: PersonaLocale,
  storage?: SettingsStorage,
): void {
  saveSetting(PERSONA_LOCALE_KEY, locale, storage);
}

export function personaPerson(persona: Persona): NicknamePerson {
  const [year, month, day] = persona.birth_date
    .split("-")
    .map((part) => Number.parseInt(part, 10));
  const valid = (n: number | undefined) =>
    n !== undefined && Number.isFinite(n) ? n : undefined;
  return {
    first: persona.latin_first || persona.first_name,
    last: persona.latin_last || persona.last_name,
    birthYear: valid(year),
    birthMonth: valid(month),
    birthDay: valid(day),
  };
}

/** "Persona: Анна Козлова, 1994-03-12, Москва (Россия)" */
export function personaLine(persona: Persona, label: string): string {
  const name = `${persona.first_name} ${persona.last_name}`.trim();
  const place =
    persona.city && persona.country
      ? `${persona.city} (${persona.country})`
      : persona.city || persona.country;
  const parts = [name, persona.birth_date, place].filter(Boolean);
  return `${label}: ${parts.join(", ")}`;
}

/** Notes with the persona line first, replacing an older one. */
export function withPersonaLine(
  notes: string,
  line: string,
  label: string,
): string {
  const prefix = `${label}:`;
  const rest = notes
    .split("\n")
    .filter((l) => !l.startsWith(prefix))
    .join("\n")
    .trim();
  return rest ? `${line}\n${rest}` : line;
}
