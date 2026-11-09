/**
 * Offline scenario builder: turns plain phrases (Russian or English) into
 * scenario steps without any AI model or key. One action per line or per
 * clause: "открой google.com, прими куки, найди «кошки» и открой результат,
 * подожди 5-10 секунд, сделай скриншот".
 *
 * Runtime-free (type imports only) so node can test it directly.
 */
import type { Condition, SelectorType, Step } from "./automation";

export interface PhraseResult {
  name: string;
  steps: Step[];
  variables: Record<string, string>;
  /** Phrases nothing matched (shown to the person, not turned into steps). */
  unknown: string[];
}

type Target = {
  selector: string;
  selector_type: SelectorType;
};

interface Ctx {
  variables: Record<string, string>;
  unknown: string[];
  /** Steps of the list being built (to amend the previous step). */
  out: Step[];
}

let counter = 0;
function newId(): string {
  const random = globalThis.crypto?.randomUUID?.();
  counter += 1;
  return random ?? `p${Date.now().toString(36)}${counter}`;
}

function make(type: Step["type"], fields: Record<string, unknown> = {}): Step {
  const step: Step = { id: newId(), type, enabled: true };
  if (type === "if") {
    step.then = [];
    step.else = [];
  }
  if (type === "loop") step.steps = [];
  return { ...step, ...fields };
}

// --- Text helpers ----------------------------------------------------------

/** «ёлки», “smart”, „German“ → "plain" quotes. */
function normalizeQuotes(text: string): string {
  return text.replace(/[«»“”„‟″]/g, '"').replace(/[‘’‚‛]/g, "'");
}

function quoted(text: string): string[] {
  return Array.from(text.matchAll(/"([^"]*)"|`([^`]*)`/g), (m) =>
    (m[1] ?? m[2] ?? "").trim(),
  );
}

function unquote(text: string): string {
  const t = text.trim();
  const m = t.match(/^"([^"]*)"$|^`([^`]*)`$/);
  return m ? (m[1] ?? m[2] ?? "").trim() : t;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const TEMP_MAIL =
  /(временн\S*\s+(почт\S*|ящик\S*|e-?mail\S*)|одноразов\S*\s+(почт\S*|ящик\S*)|temp(orary)?\s*-?\s*(e-?)?mail(box)?|throwaway\s+(e-?mail|mailbox))/i;

/**
 * Wait for the confirmation letter, then type its code into a code field
 * or open its link (whichever the page and the letter offer).
 */
function confirmMail(extract: "any" | "link", text: string): Step[] {
  const codeField =
    "input[autocomplete=one-time-code], input[name*=code i], input[id*=code i]";
  return [
    make("wait_mail", {
      ...(text ? { label: text } : {}),
      extract,
      timeout_seconds: 180,
      save_as: "mail_value",
    }),
    make("if", {
      condition: {
        kind: "element_visible",
        selector: codeField,
        selector_type: "css",
      },
      then: [
        make("if", {
          condition: { kind: "variable_not_empty", variable: "mail.code" },
          then: [
            make("type", {
              selector: codeField,
              selector_type: "css",
              text: "{{mail.code}}",
              clear: true,
              press_enter: true,
            }),
          ],
          else: [],
        }),
      ],
      else: [
        make("if", {
          condition: { kind: "variable_not_empty", variable: "mail.link" },
          then: [make("navigate", { url: "{{mail.link}}" })],
          else: [],
        }),
      ],
    }),
    make("wait", { ms: 2500, max_ms: 5000 }),
  ];
}

function label(clause: string): string {
  const t = clause.replace(/\s+/g, " ").trim();
  return capitalize(t.length > 70 ? `${t.slice(0, 67)}…` : t);
}

const KNOWN_SITES: Array<[RegExp, string]> = [
  [/^(гугл\S*|google)$/i, "https://www.google.com"],
  [/^(яндекс\S*|yandex)$/i, "https://ya.ru"],
  [/^(ютуб\S*|youtube)$/i, "https://www.youtube.com"],
  [/^(википеди\S*|wikipedia|вики)$/i, "https://www.wikipedia.org"],
  [/^(амазон\S*|amazon)$/i, "https://www.amazon.com"],
  [/^(фейсбук\S*|facebook|фб)$/i, "https://www.facebook.com"],
  [/^(инстаграм\S*|instagram|инсту|инста)$/i, "https://www.instagram.com"],
  [/^(твиттер\S*|twitter|икс)$/i, "https://x.com"],
  [/^(тикток\S*|tiktok)$/i, "https://www.tiktok.com"],
  [/^(вк|вконтакте|vk)$/i, "https://vk.com"],
  [/^(реддит\S*|reddit)$/i, "https://www.reddit.com"],
  [/^(озон\S*|ozon)$/i, "https://www.ozon.ru"],
  [/^(вайлдберриз\S*|wildberries|вб)$/i, "https://www.wildberries.ru"],
  [/^(авито|avito)$/i, "https://www.avito.ru"],
  [/^(бинг\S*|bing)$/i, "https://www.bing.com"],
  [/^(телеграм\S*|telegram)$/i, "https://web.telegram.org"],
];

/** A URL or a domain in the text ("google.com", "https://x.com/a"). */
function findUrl(text: string): string | null {
  const full = text.match(/\bhttps?:\/\/[^\s"<>]+/i);
  if (full) return full[0].replace(/[.,;)]+$/, "");
  const domain = text.match(
    /(?:^|[\s"(])((?:[a-z0-9-]+\.)+(?:[a-z]{2,24}|рф)(?::\d+)?(?:\/[^\s"<>]*)?)/i,
  );
  if (domain?.[1] && !/^\d+(\.\d+)+$/.test(domain[1])) {
    return `https://${domain[1].replace(/[.,;)]+$/, "")}`;
  }
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  for (const word of words) {
    for (const [re, url] of KNOWN_SITES) if (re.test(word)) return url;
  }
  return null;
}

function looksLikeCss(text: string): boolean {
  const t = text.trim();
  return (
    /^[#.[]/.test(t) ||
    /^[a-z][a-z0-9-]*[#.[:]/i.test(t) ||
    /^(input|button|a|select|textarea|form|div|span|img|li|ul|label)(\s|$|[>+~])/i.test(
      t,
    ) ||
    /\[[^\]]+=[^\]]*\]/.test(t)
  );
}

const SEARCH_FIELD =
  "input[type=search], input[name=q], textarea[name=q], input[name=text], input[name*=search i], input[name=search_query]";

const FIELD_SELECTORS: Array<[RegExp, string]> = [
  [
    /^(e-?mail|почт|имейл|емейл|мейл|электронн)/i,
    "input[type=email], input[autocomplete=email], input[name*=mail i]",
  ],
  [/^(парол|password|pass\b)/i, "input[type=password]"],
  [
    /^(логин|login|username|user ?name|имя пользовател|ник)/i,
    "input[autocomplete=username], input[name*=login i], input[name*=user i], input[type=email]",
  ],
  [/^(поиск|search|строк[ау] поиска)/i, SEARCH_FIELD],
  [
    /^(телефон|номер телефона|phone|tel\b|мобильн)/i,
    "input[type=tel], input[autocomplete=tel], input[name*=phone i]",
  ],
  [
    /^(фамили|last ?name|surname)/i,
    "input[autocomplete=family-name], input[name*=last i], input[name*=surname i]",
  ],
  [
    /^(имя|first ?name|name\b)/i,
    "input[autocomplete=given-name], input[name*=first i], input[name*=name i]",
  ],
  [
    /^(код|code|otp|2fa|2фа|totp)/i,
    "input[autocomplete=one-time-code], input[name*=otp i], input[name*=code i]",
  ],
];

const FILLER =
  /^(?:на|по|в|во|у|the|on|at|in|into|кнопк[уеаи]|ссылк[уеаи]|элемент[уе]?|поле|поля|пункт[уе]?|иконк[уеи]|значок|чекбокс|галочк[уеи]|вкладк[уеи]|текст|надпись|button|link|field|element|item|checkbox|icon|text)\s+/i;

function stripFiller(text: string): string {
  let t = text.trim();
  for (let i = 0; i < 4; i++) {
    const next = t.replace(FILLER, "");
    if (next === t) break;
    t = next.trim();
  }
  return t;
}

/** "первое видео", "first product": the first visible link of that kind. */
const FIRST_OF: Array<[RegExp, string]> = [
  [
    /(видео|ролик|video)/i,
    "a#video-title, a[href*='watch'], a[href*='/video'], a[href*='/shorts/']",
  ],
  [
    /(товар|product|item|лот|объявлени)/i,
    "a[href*='/product'], a[href*='/products/'], a[href*='/p/'], a[href*='/item'], a[href*='/dp/'], a[href*='/catalog/']",
  ],
  [
    /(стать|новост|пост|article|post|news)/i,
    "article a[href], main h2 a[href], main h3 a[href]",
  ],
  [
    /(ссылк|link|результат|result)/i,
    "main a[href], #content a[href], a[href] h3",
  ],
];

/** What to click or type into: a quoted text, a CSS selector or a field word. */
function parseTarget(raw: string): Target | null {
  const t = stripFiller(raw).replace(/[.,;!]+$/, "");
  if (!t) return null;
  const first = t.match(/^(перв\S*|1-?\S{0,2}|first|the first|a)\s+(.+)$/i);
  if (first?.[2] && !/"/.test(t)) {
    for (const [re, selector] of FIRST_OF) {
      if (re.test(first[2])) return { selector, selector_type: "css" };
    }
  }
  const inner = unquote(t);
  if (!inner) return null;
  if (/^\(?\/\//.test(inner))
    return { selector: inner, selector_type: "xpath" };
  if (looksLikeCss(inner)) return { selector: inner, selector_type: "css" };
  const isQuoted = inner !== t;
  if (!isQuoted) {
    for (const [re, selector] of FIELD_SELECTORS) {
      if (re.test(inner)) return { selector, selector_type: "css" };
    }
  }
  return { selector: inner, selector_type: "text" };
}

/** "мой логин" → {{account.login|login}}, "случайную почту" → {{fake.email}}. */
function valueFor(raw: string): string {
  const t = raw.trim();
  const inner = unquote(t);
  if (inner !== t || inner.includes("{{")) return inner;
  const lower = inner.toLowerCase();
  const fake = /(случайн|фейков|выдуман|рандомн|fake|random)/.test(lower);
  if (fake) {
    if (/(почт|e-?mail|имейл|мейл)/.test(lower)) return "{{fake.email}}";
    if (/(фамили|last|surname)/.test(lower)) return "{{fake.last_name}}";
    if (/(полное имя|фио|full name)/.test(lower)) return "{{fake.full_name}}";
    if (/(имя|name)/.test(lower)) return "{{fake.first_name}}";
    if (/(парол|password)/.test(lower)) return "{{fake.password}}";
    if (/(ник|логин|username|login)/.test(lower)) return "{{fake.username}}";
    if (/(дат|birth)/.test(lower)) return "{{fake.birth_date}}";
    if (/(город|city)/.test(lower)) return "{{fake.city}}";
    if (/(телефон|phone|номер)/.test(lower)) return "{{random_digits:10}}";
    if (/(числ|number)/.test(lower)) return "{{random_int:1:100}}";
  }
  if (
    /^(мой |свой |the |my |your )?(логин|login|username)( аккаунта| от аккаунта| account)?$/.test(
      lower,
    )
  )
    return "{{account.login|login}}";
  if (
    /^(мой |свой |the |my |your )?(парол\S*|password)( аккаунта| от аккаунта| account)?$/.test(
      lower,
    )
  )
    return "{{account.password|password}}";
  if (
    /^(мою |свою |my |your |the )?(почт\S*|e-?mail)( аккаунта| account)?$/.test(
      lower,
    )
  )
    return "{{account.email|email}}";
  if (
    /^(мой |свой |my |your |the )?(телефон|phone)( аккаунта| account)?$/.test(
      lower,
    )
  )
    return "{{account.phone|phone}}";
  if (
    /(2fa|2фа|totp|одноразов|код подтвержден|код из приложени|one-time|otp)/.test(
      lower,
    )
  )
    return "{{totp}}";
  return inner;
}

/** Which field a value belongs to when the phrase names none ("введи пароль"). */
function fieldForValue(value: string): Target | null {
  const pick = (re: RegExp) => {
    const hit = FIELD_SELECTORS.find(([r]) => r.test(re.source));
    return hit
      ? { selector: hit[1], selector_type: "css" as SelectorType }
      : null;
  };
  if (/\{\{(account\.login|fake\.username)/.test(value)) return pick(/логин/);
  if (/\{\{(account\.password|fake\.password)/.test(value))
    return pick(/пароль/);
  if (/\{\{(account\.email|fake\.email)/.test(value)) return pick(/почта/);
  if (/\{\{(account\.phone)/.test(value)) return pick(/телефон/);
  if (/\{\{fake\.first_name/.test(value)) return pick(/имя/);
  if (/\{\{fake\.last_name/.test(value)) return pick(/фамилия/);
  if (/\{\{totp/.test(value)) return pick(/код/);
  return null;
}

interface Duration {
  min: number;
  max: number;
}

const UNIT_MS: Array<[RegExp, number]> = [
  [/^(мс|ms|миллисек\S*|msec)$/i, 1],
  [/^(с|сек\S*|s|sec\S*|second\S*)$/i, 1000],
  [/^(м|мин\S*|min\S*|minute\S*)$/i, 60_000],
  [/^(ч|час\S*|h|hours?|hr)$/i, 3_600_000],
];

function unitMs(unit: string | undefined, value: number): number {
  if (!unit) return value >= 100 ? 1 : 1000;
  for (const [re, ms] of UNIT_MS) if (re.test(unit)) return ms;
  return 1000;
}

/** "5-10 секунд", "2 мин", "полминуты", "пару секунд" → milliseconds. */
function parseDuration(text: string): Duration | null {
  const lower = text.toLowerCase().replace(",", ".");
  const range = lower.match(
    /(\d+(?:\.\d+)?)\s*(?:-|–|—|до|to|\.\.)\s*(\d+(?:\.\d+)?)\s*([a-zа-яё]+)?/i,
  );
  if (range) {
    const unit = unitMs(range[3], Number(range[2]));
    const a = Math.round(Number(range[1]) * unit);
    const b = Math.round(Number(range[2]) * unit);
    return { min: Math.min(a, b), max: Math.max(a, b) };
  }
  const single = lower.match(/(\d+(?:\.\d+)?)\s*([a-zа-яё]+)?/i);
  if (single) {
    const value = Number(single[1]);
    const ms = Math.round(value * unitMs(single[2], value));
    return { min: ms, max: ms };
  }
  if (/(полминуты|half a minute)/.test(lower))
    return { min: 30_000, max: 30_000 };
  if (/(пару минут|couple of minutes)/.test(lower))
    return { min: 120_000, max: 120_000 };
  if (/(минуту|minute)/.test(lower)) return { min: 60_000, max: 60_000 };
  if (/(пару секунд|couple of seconds)/.test(lower))
    return { min: 2000, max: 2000 };
  if (/(несколько секунд|few seconds)/.test(lower))
    return { min: 3000, max: 7000 };
  if (/(секунду|a second)/.test(lower)) return { min: 1000, max: 1000 };
  if (/(немного|чуть-чуть|чуть|a bit|a little|a moment|момент)/.test(lower))
    return { min: 1000, max: 3000 };
  return null;
}

/** A fixed pause gets a little spread, so runs don't look like a metronome. */
function waitStep(duration: Duration): Step {
  const max =
    duration.max > duration.min ? duration.max : Math.round(duration.min * 1.3);
  return make("wait", { ms: duration.min, max_ms: max });
}

const KEYS: Array<[RegExp, string]> = [
  [/^(enter|ввод|энтер|return)$/i, "Enter"],
  [/^(tab|таб|табуляци\S*)$/i, "Tab"],
  [/^(esc|escape|эскейп|эскейк|эск)$/i, "Escape"],
  [/^(пробел|space|spacebar)$/i, "Space"],
  [/^(backspace|бэкспейс|забой)$/i, "Backspace"],
  [/^(delete|del|делит)$/i, "Delete"],
  [/^(page ?down|пейдж ?даун)$/i, "PageDown"],
  [/^(page ?up|пейдж ?ап)$/i, "PageUp"],
  [/^(home|хоум)$/i, "Home"],
  [/^(end|энд)$/i, "End"],
  [/^(стрелк\S* вниз|вниз|arrow ?down|down)$/i, "ArrowDown"],
  [/^(стрелк\S* вверх|вверх|arrow ?up|up)$/i, "ArrowUp"],
  [/^(стрелк\S* влево|влево|arrow ?left|left)$/i, "ArrowLeft"],
  [/^(стрелк\S* вправо|вправо|arrow ?right|right)$/i, "ArrowRight"],
  [/^f([1-9]|1[0-2])$/i, ""],
];

function keyName(raw: string): string | null {
  const t = raw
    .trim()
    .replace(/^(клавиш[уи]|кнопк[уи]|key)\s+/i, "")
    .replace(/[.,;!]+$/, "")
    .trim();
  const combo = t.match(
    /^(ctrl|control|контрол|cmd|command|mod|alt|shift)\s*\+\s*(\S+)$/i,
  );
  if (combo?.[1] && combo[2]) {
    const mod = /^(ctrl|control|контрол|cmd|command|mod)$/i.test(combo[1])
      ? "Mod"
      : capitalize(combo[1].toLowerCase());
    return `${mod}+${combo[2].length === 1 ? combo[2].toUpperCase() : capitalize(combo[2])}`;
  }
  for (const [re, key] of KEYS) {
    if (re.test(t)) return key || t.toUpperCase();
  }
  return null;
}

// --- Clause splitting ------------------------------------------------------

const VERB =
  /^(?:пожалуйста\s+|please\s+|сначала\s+|first\s+|потом\s+|затем\s+|then\s+)?(?:открой|открыть|откройте|перейди|перейти|зайди|зайти|иди|загрузи|нажми|нажать|нажмите|кликни|кликнуть|клик|щёлкни|щелкни|тапни|наведи|введи|ввести|введите|напиши|впиши|набери|вбей|заполни|выбери|подожди|подождать|подождите|жди|ждать|дождись|пауза|прокрути|прокрутить|пролистай|листай|скролл|скролльни|сделай|скриншот|скрин|найди|найти|поищи|загугли|погугли|ищи|почитай|полистай|читай|изучи|погуляй|побудь|нагуляй|прогрей|прими|принять|согласись|закрой|очисти|удали|сотри|посчитай|проверь|обнови|перезагрузи|вернись|назад|вперёд|вперед|сохрани|запомни|извлеки|скопируй|запиши|установи|отправь|войди|залогинься|авторизуйся|зарегистрируйся|зарегай|зарегистрируй|регистрация|повтори|стоп|остановись|выполни|переключись|прикрепи|выйди|если|иначе|включи|запусти|посмотри|смотри|понаблюдай|узнай|создай|заведи|получи|подтверди|open|go|visit|navigate|load|click|double-click|press|tap|hover|type|enter|write|fill|select|choose|pick|wait|pause|sleep|scroll|take|screenshot|search|google|find|look|browse|read|warm|accept|close|clear|delete|count|check|reload|refresh|back|forward|save|extract|get|copy|log|set|send|login|log|sign|signup|register|repeat|stop|run|switch|upload|attach|then|if|else|otherwise|play|watch|view|create|confirm|verify)(?:\s|$|[.,:;!])/i;

/** Commands whose text may contain commas and "и". */
const TEXT_VERB =
  /^(?:введи|ввести|введите|напиши|впиши|набери|вбей|вставь|заполни|найди|найти|поищи|загугли|погугли|ищи|запиши|запомни|установи|задай|лог|type|enter|write|input|fill|search|google|find|look\s+up|log|print|set|let)(?:\s|$)/i;

/** Split a line into clauses, keeping quoted text whole. */
export function splitClauses(line: string): string[] {
  const quotes: string[] = [];
  const masked = normalizeQuotes(line).replace(/"[^"]*"|`[^`]*`/g, (m) => {
    quotes.push(m);
    return `\u0001${quotes.length - 1}\u0001`;
  });
  const restore = (s: string) =>
    s.replace(/\u0001(\d+)\u0001/g, (_, i) => quotes[Number(i)] ?? "");
  const strong = masked
    .split(
      /\s*(?:;|→|->|\.\s+(?=\S)|\s+(?:а\s+)?(?:затем|потом|после этого|после чего|and then|after that|afterwards|then)\s+)\s*/i,
    )
    .map((s) => s.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const piece of strong) {
    // Weak separators (",", "и", "and") only split before a new verb.
    const parts = piece.split(/\s*,\s*|\s+(?:и|and|а также|also)\s+/i);
    let current = "";
    for (const part of parts) {
      if (!part.trim()) continue;
      // A part without a verb continues free text ("введи Иванов, Иван");
      // after other commands it's a phrase of its own.
      const continues =
        !current ||
        (TEXT_VERB.test(restore(current)) && !/\u0001\d+\u0001/.test(current));
      if (current && (VERB.test(restore(part).trim()) || !continues)) {
        out.push(current);
        current = part.trim();
      } else {
        const joiner = current ? (/^\s/.test(part) ? "" : ", ") : "";
        current = current ? `${current}${joiner}${part.trim()}` : part.trim();
      }
    }
    if (current) out.push(current);
  }
  const clauses = out
    .map((s) =>
      restore(s)
        .replace(/[.!]+$/, "")
        .trim(),
    )
    .filter((s) => s.length > 0);
  // "если есть X, нажми X, иначе ..." → one clause for the condition.
  const merged: string[] = [];
  for (let i = 0; i < clauses.length; i++) {
    const clause = clauses[i] ?? "";
    const next = clauses[i + 1];
    if (
      /^(если|if)\s/i.test(clause) &&
      !/(,\s*то\s|\sто\s|\sthen\s)/i.test(clause) &&
      next !== undefined
    ) {
      let joined = `${clause}, то ${next}`;
      i += 1;
      const after = clauses[i + 1];
      if (after && /^(иначе|а иначе|else|otherwise)\s/i.test(after)) {
        joined += ` иначе ${after.replace(/^(иначе|а иначе|else|otherwise)\s+/i, "")}`;
        i += 1;
      }
      merged.push(joined);
    } else {
      merged.push(clause);
    }
  }
  return merged;
}

// --- Rules -----------------------------------------------------------------

type Rule = (clause: string, ctx: Ctx) => Step[] | null | undefined;

const END = "(?=$|[\\s,.;:!?])";
const SEARCH_ENGINE_WORDS: Array<[RegExp, string]> = [
  [
    new RegExp(
      `(?:^|\\s)(?:в\\s+|на\\s+|in\\s+|on\\s+)?(?:гугл\\S*|google)${END}`,
      "i",
    ),
    "google",
  ],
  [
    new RegExp(
      `(?:^|\\s)(?:в\\s+|на\\s+|in\\s+|on\\s+)?(?:яндекс\\S*|yandex)${END}`,
      "i",
    ),
    "yandex",
  ],
  [
    new RegExp(
      `(?:^|\\s)(?:в\\s+|на\\s+|in\\s+|on\\s+)?(?:бинг\\S*|bing)${END}`,
      "i",
    ),
    "bing",
  ],
  [
    new RegExp(
      `(?:^|\\s)(?:в\\s+|на\\s+|in\\s+|on\\s+)?(?:duckduckgo|дакдак\\S*|ddg)${END}`,
      "i",
    ),
    "duckduckgo",
  ],
];

const START_SITES = [
  "https://www.wikipedia.org",
  "https://www.bbc.com",
  "https://www.imdb.com",
  "https://www.booking.com",
  "https://www.theguardian.com",
  "https://stackoverflow.com",
  "https://www.reddit.com",
  "https://www.nytimes.com",
];

function stripVerb(clause: string, verb: RegExp): string {
  return clause.replace(verb, "").trim();
}

const rules: Rule[] = [
  // Tabs
  (c) => {
    if (!/(нов(ую|ой) вкладк|new tab)/i.test(c)) return null;
    if (/(закрой|close)/i.test(c)) return null;
    const url = findUrl(c.replace(/(нов(ую|ой) вкладк\S*|new tab)/gi, " "));
    return [make("new_tab", url ? { url } : {})];
  },
  (c) =>
    /^(закрой|закрыть|close)\s+(эту |текущую |the |this )?(вкладк|tab)/i.test(c)
      ? [make("close_tab")]
      : null,
  (c) => {
    const m = c.match(
      /^(переключись|перейди|switch|go)\s+(на|to)\s+(?:(\d+)[-\s]*(?:ю|ую|й|th|st|nd|rd)?\s+)?(первую|последнюю|предыдущую|first|last)?\s*(вкладк\S*|tab)\s*(\d+)?/i,
    );
    if (!m) return null;
    const word = (m[4] ?? "").toLowerCase();
    const n = m[3] ?? m[6];
    const index = /^(последн|last)/.test(word)
      ? -1
      : /^(перв|first)/.test(word)
        ? 0
        : n
          ? Math.max(0, Number(n) - 1)
          : 0;
    return [make("switch_tab", { index })];
  },
  // Simple browser commands
  (c) =>
    /^(обнови|перезагрузи|refresh|reload)(\s+(страницу|page|the page))?$/i.test(
      c,
    )
      ? [make("reload")]
      : null,
  (c) =>
    /^(назад|вернись( назад)?|go back|back|верни(сь)? на предыдущую страницу)$/i.test(
      c,
    )
      ? [make("go_back")]
      : null,
  (c) =>
    /^(вперёд|вперед|go forward|forward)$/i.test(c)
      ? [make("go_forward")]
      : null,
  (c) =>
    /^(прими|принять|прими все|согласись с|закрой|accept|close)\s+(все\s+|all\s+|the\s+)?(баннер\S*\s+)?(куки|cookies?|кукисы|cookie banner|печеньки)/i.test(
      c,
    )
      ? [make("accept_cookies")]
      : null,
  (c) =>
    /^(очисти|удали|сотри|почисти|clear|delete)\s+(все\s+|all\s+)?(куки|cookies?|кукисы)/i.test(
      c,
    )
      ? [make("clear_cookies")]
      : null,
  (c) => {
    if (!/^(посчитай|сосчитай|count)\s+(куки|cookies?)/i.test(c)) return null;
    const domain = findUrl(
      c.replace(/^(посчитай|сосчитай|count)\s+(куки|cookies?)/i, ""),
    );
    return [
      make("count_cookies", {
        save_as: "cookies",
        ...(domain ? { domain: new URL(domain).hostname } : {}),
      }),
    ];
  },
  (c) =>
    /^(проверь|проверка|check|run)\s+(на\s+)?(утечк\S*|отпечат\S*|webrtc|antidetect|антидетект|leaks?|fingerprint|leak check)/i.test(
      c,
    )
      ? [make("leak_check", { save_as: "leak_report" })]
      : null,
  // Warm-up
  (c, ctx) => {
    if (!/^(нагуляй|прогрей|нагулять|прогреть|warm ?up|нагул)/i.test(c))
      return null;
    const n = c.match(/(\d+)/);
    ctx.variables.sites = START_SITES.join("\n");
    return [
      make("count_cookies", { save_as: "cookies_before", label: "Cookies до" }),
      make("loop", {
        label: label(c),
        over: "sites",
        ...(n ? { max_iterations: Number(n[1]) } : {}),
        steps: [
          make("navigate", { url: "{{item}}", continue_on_error: true }),
          make("browse_site", {
            min_seconds: 20,
            max_seconds: 60,
            clicks: 1,
            accept_cookies: true,
            continue_on_error: true,
          }),
          make("wait", { ms: 1000, max_ms: 4000 }),
        ],
      }),
      make("count_cookies", { save_as: "cookies_after" }),
      make("log", {
        message: "Cookies: {{cookies_before}} → {{cookies_after}}",
      }),
    ];
  },
  // Accounts
  // A real throwaway mailbox, then the letter with the code / link.
  (c) =>
    !/^(зарегистрируйся|зарегистрируй|зарегай|регистрация|sign ?up|register)/i.test(
      c,
    ) && TEMP_MAIL.test(c)
      ? [make("temp_mail", { label: label(c) })]
      : null,
  (c) => {
    const waitLetter =
      /^(дождись|жди|подожди|ждать|wait\s+for|get|получи)\s+(\S+\s+)?(письм\S*|почт\S*|e-?mail\S*|letter|mail|код\S*\s+(из|с|в)\s+(почт\S*|письм\S*))/i;
    const confirm =
      /^(подтверди|подтвердить|confirm|verify)\s+(\S+\s+)?(почт\S*|e-?mail|регистрац\S*|аккаунт\S*|account|sign ?up)/i;
    if (!waitLetter.test(c) && !confirm.test(c)) return null;
    return confirmMail(/(ссылк|link)/i.test(c) ? "link" : "any", label(c));
  },
  (c) => {
    if (
      !/^(войди|залогинься|авторизуйся|зайди в аккаунт|log ?in|sign ?in)/i.test(
        c,
      )
    )
      return null;
    const url = findUrl(
      c.replace(/^(войди|залогинься|авторизуйся|log ?in|sign ?in)/i, ""),
    );
    const otp =
      "input[autocomplete=one-time-code], input[name*=otp i], input[name*=totp i], input[name*=code i][inputmode=numeric]";
    return [
      ...(url ? [make("navigate", { url }), make("accept_cookies")] : []),
      make("type", {
        label: label(c),
        selector:
          "input[type=email], input[autocomplete=username], input[name*=login i], input[name*=user i], input[name*=email i]",
        selector_type: "css",
        text: "{{account.login|login}}",
        clear: true,
        human: true,
      }),
      make("wait", { ms: 400, max_ms: 1200 }),
      make("type", {
        selector: "input[type=password]",
        selector_type: "css",
        text: "{{account.password|password}}",
        clear: true,
        human: true,
      }),
      make("click", {
        selector: "button[type=submit], input[type=submit]",
        selector_type: "css",
      }),
      make("wait", { ms: 3000, max_ms: 5000 }),
      make("if", {
        condition: {
          kind: "element_visible",
          selector: otp,
          selector_type: "css",
        },
        then: [
          make("type", {
            selector: otp,
            selector_type: "css",
            text: "{{totp}}",
            press_enter: true,
          }),
        ],
        else: [],
      }),
    ];
  },
  (c) => {
    if (
      !/^(зарегистрируйся|зарегистрируй|зарегай|регистрация|sign ?up|register)/i.test(
        c,
      )
    )
      return null;
    const url = findUrl(
      c.replace(
        /^(зарегистрируйся|зарегистрируй\S*|зарегай\S*|регистрация|sign ?up|register)/i,
        "",
      ),
    );
    const field = (selector: string, text: string) =>
      make("if", {
        condition: { kind: "element_visible", selector, selector_type: "css" },
        then: [
          make("type", { selector, selector_type: "css", text, clear: true }),
          make("wait", { ms: 300, max_ms: 1100 }),
        ],
        else: [],
      });
    // "...с временной почтой и подтверди" → a real mailbox and its letter.
    const realMail = TEMP_MAIL.test(c) || /(подтверд|confirm|verif)/i.test(c);
    return [
      ...(realMail ? [make("temp_mail", {})] : []),
      ...(url ? [make("navigate", { url }), make("accept_cookies")] : []),
      make("wait_for_element", {
        label: label(c),
        selector: "input[type=password]",
        selector_type: "css",
      }),
      field(
        "input[autocomplete=given-name], input[name*=first i]",
        "{{fake.first_name}}",
      ),
      field(
        "input[autocomplete=family-name], input[name*=last i]",
        "{{fake.last_name}}",
      ),
      field(
        "input[type=email], input[autocomplete=email], input[name*=email i]",
        "{{fake.email}}",
      ),
      field(
        "input[autocomplete=username], input[name*=user i], input[name*=nick i]",
        "{{fake.username}}",
      ),
      make("type", {
        selector: "input[type=password]",
        selector_type: "css",
        text: "{{fake.password}}",
        clear: true,
      }),
      make("click", {
        selector: "button[type=submit], input[type=submit]",
        selector_type: "css",
      }),
      make("wait", { ms: 4000, max_ms: 7000 }),
      ...(realMail ? confirmMail("any", "") : []),
      make("save_account", {
        login: "{{fake.email}}",
        password: "{{fake.password}}",
        email: "{{fake.email}}",
        ...(realMail ? { email_password: "{{mail.password}}" } : {}),
        status: "new",
        tags: "autoreg",
        notes: "{{fake.full_name}}, {{fake.birth_date}}",
        cookies: true,
      }),
    ];
  },
  (c) => {
    if (
      !/^(сохрани|запомни|save)\s+(этот\s+|новый\s+|the\s+|this\s+)?(аккаунт|account)/i.test(
        c,
      )
    )
      return null;
    const tags = quoted(c)[0];
    return [
      make("save_account", {
        login: "{{fake.email}}",
        password: "{{fake.password}}",
        status: "new",
        tags: tags || "autoreg",
        cookies: true,
      }),
    ];
  },
  // Searching
  (c, ctx) => {
    const verb =
      /^(найди|найти|поищи|загугли|погугли|ищи|search(\s+for)?|google|look\s+up|find)\s+/i;
    if (!verb.test(c)) return null;
    if (/(на странице|on the page|элемент|кнопк|element|button)/i.test(c))
      return null;
    let rest = stripVerb(c, verb);
    let engine: string | null = null;
    for (const [re, id] of SEARCH_ENGINE_WORDS) {
      if (re.test(rest)) {
        engine = id;
        rest = rest.replace(re, " ").trim();
        break;
      }
    }
    // "найди в поиске X" / "на сайте": the open site's own search box.
    let onSite =
      /(в поиске|в строке поиска|поиском|на сайте|по сайту|on the site|on this site|site search)/i.test(
        rest,
      );
    rest = rest
      .replace(
        /(в поиске|в строке поиска|поиском|на сайте|по сайту|on the site|on this site|site search|в поисковике|in search)/gi,
        " ",
      )
      .trim();
    const q = quoted(rest)[0];
    const query = (q ?? rest).replace(/^(запрос|query|for)\s+/i, "").trim();
    if (!query) return null;
    if (!engine && !onSite) {
      // Right after opening a site (not a search engine), search on it.
      const last = ctx.out[ctx.out.length - 1];
      const opened = typeof last?.url === "string" ? last.url : "";
      onSite =
        (last?.type === "navigate" || last?.type === "new_tab") &&
        !!opened &&
        !/(google\.|ya\.ru|yandex\.|bing\.com|duckduckgo\.com)/i.test(opened);
    }
    if (onSite && !engine) {
      return [
        make("type", {
          selector: SEARCH_FIELD,
          selector_type: "css",
          text: query,
          clear: true,
          human: true,
          press_enter: true,
        }),
      ];
    }
    return [
      make("search_web", {
        engine: engine ?? "google",
        query,
        open_result: false,
      }),
    ];
  },
  (c, ctx) => {
    const m = c.match(
      /^(открой|кликни|нажми|перейди\s+по|open|click)\s+(на\s+)?(первый\s+|1-?й\s+|the\s+first\s+|a\s+)?(результат|ссылку из выдачи|result)(\s+(с сайта|с|from|на)\s+(\S+))?/i,
    );
    if (!m) return null;
    const last = ctx.out[ctx.out.length - 1];
    if (last?.type !== "search_web") return null;
    last.open_result = true;
    if (m[7]) last.result_contains = m[7].replace(/^https?:\/\//, "");
    return [];
  },
  // Reading a site
  (c) => {
    const verb =
      /^(почитай|полистай|читай|изучи|погуляй(\s+по)?|побудь(\s+на)?|посиди(\s+на)?|browse|read)\s+/i;
    if (!verb.test(`${c} `)) return null;
    const rest = stripVerb(`${c} `, verb);
    const url = findUrl(rest);
    const clicks = rest.match(
      /(\d+)\s*(ссылк\S*|переход\S*|клик\S*|links?|clicks?)/i,
    );
    const dd = parseDuration(
      rest
        .replace(/\bhttps?:\/\/\S+|(?:[a-z0-9-]+\.)+[a-z]{2,24}\S*/gi, " ")
        .replace(clicks?.[0] ?? "\u0000", " "),
    );
    const fields: Record<string, unknown> = { accept_cookies: true };
    if (url) fields.url = url;
    if (dd) {
      const spread = dd.max > dd.min;
      fields.min_seconds = Math.max(
        1,
        Math.round((spread ? dd.min : dd.min * 0.8) / 1000),
      );
      fields.max_seconds = Math.max(
        fields.min_seconds as number,
        Math.round((spread ? dd.max : dd.min * 1.2) / 1000),
      );
    }
    fields.clicks = clicks ? Number(clicks[1]) : 2;
    return [make("browse_site", fields)];
  },
  // "перейди по 3 ссылкам" after reading a site; "перейди по ссылке X"
  (c, ctx) => {
    const m = c.match(
      /^(?:перейди|пройди|кликни|follow|click)\s+(?:по\s+)?(\d+)\s+(?:ссылк\S*|links?)/i,
    );
    if (!m?.[1]) return null;
    const last = ctx.out[ctx.out.length - 1];
    if (last?.type === "browse_site") {
      last.clicks = Number(m[1]);
      return [];
    }
    return [
      make("browse_site", { clicks: Number(m[1]), accept_cookies: true }),
    ];
  },
  (c) => {
    const m = c.match(/^(?:перейди|пройди|go)\s+(?:по|through|via)\s+(.+)$/i);
    if (!m?.[1]) return null;
    const target = parseTarget(m[1]);
    return target ? [make("click", target)] : null;
  },
  (c) =>
    /^(закрой|close|убери)\s+(всплывающее окно|окно|попап\S*|поп-?ап\S*|pop-?up|модалк\S*|модальное окно|баннер|dialog|диалог|рекламу)/i.test(
      c,
    )
      ? [make("press_key", { key: "Escape", continue_on_error: true })]
      : null,
  // Opening a page
  (c) => {
    const verb =
      /^(открой|открыть|откройте|перейди|перейти|зайди|зайти|иди|загрузи|open|go|visit|navigate|load)(\s+(на|в|во|to|on))?(\s+(сайт|страницу|site|page|адрес|url))?\s*/i;
    if (!verb.test(c)) return null;
    const rest = stripVerb(c, verb);
    const placeholder = rest.match(/\{\{[^}]+\}\}/);
    const url = placeholder ? placeholder[0] : findUrl(rest);
    if (url) return [make("navigate", { url })];
    // "открой «Настройки»": a menu or a tab on the page.
    const q = quoted(rest)[0];
    return q ? [make("click", { selector: q, selector_type: "text" })] : null;
  },
  // Watching a video / staying on the page = a pause with idle mouse moves
  (c) => {
    if (
      !/^(посмотри|смотри|понаблюдай|watch|view|stay|останься)(?=$|[\s,.:!])/i.test(
        c,
      )
    )
      return null;
    const d = parseDuration(c);
    if (!d) return null;
    return [waitStep(d)];
  },
  (c) => {
    if (
      !/^(проверь|узнай|покажи|check|show|get)\s+(мой\s+|my\s+|the\s+)?(ip|айпи|прокси|proxy)/i.test(
        c,
      )
    )
      return null;
    return [
      make("navigate", { url: "https://ipinfo.io/json" }),
      make("evaluate", {
        script:
          "const info = JSON.parse(document.body.innerText); return `${info.ip} ${info.country} ${info.city || ''} ${info.org || ''}`;",
        save_as: "ip_summary",
        continue_on_error: true,
      }),
      make("log", { message: "IP: {{ip_summary}}" }),
    ];
  },
  // Waiting
  (c) => {
    const m = c.match(
      /^(дождись|подожди пока появится|жди появления|wait\s+for|wait\s+until)\s+(?:(адрес|url|урл|ссылк\S*)\s+(?:содержит\s+|contains\s+|с\s+)?(.+)|(.+))$/i,
    );
    if (!m) return null;
    if (m[3]) return [make("wait_for_url", { contains: unquote(m[3]) })];
    const rest = (m[4] ?? "").replace(
      /^(появления|загрузки|элемента|кнопки|текста|the)\s+/i,
      "",
    );
    if (/^(загрузк\S*|страниц\S*|page|load)/i.test(rest)) {
      return [make("wait", { ms: 2000, max_ms: 4000 })];
    }
    const target = parseTarget(rest);
    return target
      ? [make("wait_for_element", { ...target, state: "visible" })]
      : null;
  },
  (c) => {
    if (
      !/^(подожди|подождать|подождите|жди|ждать|пауза|ожидай|wait|pause|sleep|delay)(?=$|[\s,.:!])/i.test(
        c,
      )
    )
      return null;
    const d = parseDuration(c) ?? { min: 2000, max: 5000 };
    return [waitStep(d)];
  },
  // Scrolling
  (c) => {
    if (
      !/^(прокрути|прокрутить|пролистай|листай|скролл\S*|scroll|промотай|мотай)/i.test(
        c,
      )
    )
      return null;
    const rest = c.replace(/^\S+\s*(страницу\s+|page\s+)?/i, "");
    if (
      /(до конца|в конец|до низа|до самого низа|к концу|to the bottom|to bottom|bottom|end)/i.test(
        rest,
      )
    )
      return [make("scroll", { to: "bottom" })];
    if (/(наверх|в начало|к началу|до верха|to the top|to top|top)/i.test(rest))
      return [make("scroll", { to: "top" })];
    const toTarget = rest.match(/^(до|к|to)\s+(.+)$/i);
    if (toTarget?.[2]) {
      const target = parseTarget(toTarget[2]);
      if (target) return [make("scroll", target)];
    }
    const up = /(вверх|up\b)/i.test(rest);
    const px = rest.match(/(\d+)\s*(px|пикс\S*|пиксел\S*)?/i);
    const screens = rest.match(/(\d+)\s*(экран\S*|screens?)/i);
    let pixels = px ? Number(px[1]) : 600;
    if (screens) pixels = Number(screens[1]) * 800;
    return [make("scroll", { pixels: up ? -pixels : pixels })];
  },
  // Screenshots
  (c) => {
    if (!/(скриншот|скрин|снимок|screenshot|screen shot)/i.test(c)) return null;
    const name = quoted(c)[0];
    const full =
      /(всей страницы|целиком|полностью|full ?page|whole page|entire page)/i.test(
        c,
      );
    return [
      make("screenshot", {
        ...(name ? { name } : {}),
        ...(full ? { full_page: true } : {}),
      }),
    ];
  },
  // Keys (before clicks: "нажми Enter")
  (c) => {
    const m = c.match(
      /^(нажми|нажать|press|hit|жми)\s+(.+?)(?:\s+(\d+)\s*(?:раз\S*|times|x))?$/i,
    );
    if (!m?.[2]) return null;
    const key = keyName(m[2]);
    if (!key) return null;
    return [
      make("press_key", { key, ...(m[3] ? { times: Number(m[3]) } : {}) }),
    ];
  },
  // Log lines (before typing: "напиши в лог ...")
  (c) => {
    const m = c.match(
      /^(?:запиши в (?:лог|журнал)|напиши в (?:лог|журнал)|лог|log|print)\s*:?\s+(.+)$/i,
    );
    if (!m?.[1]) return null;
    return [make("log", { message: unquote(m[1]) })];
  },
  // Typing
  (c) => {
    const typeVerb =
      /^(введи|ввести|введите|напиши|впиши|набери|вбей|вставь|type|enter|write|input)\s+/i;
    const fieldFirst = c.match(
      /^(?:в|во|into|in)\s+(?:поле\s+|field\s+)?(.+?)\s+(?:введи|напиши|впиши|набери|вбей|type|enter|write)\s+(.+)$/i,
    );
    const fill = c.match(
      /^(?:заполни|fill(?:\s+in)?)\s+(?:поле\s+|field\s+)?(.+?)\s+(?:текстом|значением|словом|with|=)\s+(.+)$/i,
    );
    let value: string | null = null;
    let where: string | null = null;
    if (fieldFirst) {
      where = fieldFirst[1] ?? null;
      value = fieldFirst[2] ?? null;
    } else if (fill) {
      where = fill[1] ?? null;
      value = fill[2] ?? null;
    } else if (typeVerb.test(c)) {
      const rest = stripVerb(c, typeVerb);
      const q = rest.match(
        /^("[^"]*"|`[^`]*`)\s*(?:(?:в|во|into|in|to)\s+(.+))?$/i,
      );
      if (q) {
        value = q[1] ?? null;
        where = q[2] ?? null;
      } else {
        const split = rest.match(
          /^(.+?)\s+(?:в|во|into|in)\s+(?:поле\s+|field\s+)?(.+)$/i,
        );
        if (split) {
          value = split[1] ?? null;
          where = split[2] ?? null;
        } else {
          value = rest;
        }
      }
    } else {
      return null;
    }
    if (!value) return null;
    let enter = false;
    const withEnter = value.match(
      /^(.*?)\s+(?:и\s+|and\s+)?(?:нажми|press)\s+(enter|ввод|энтер)$/i,
    );
    if (withEnter?.[1]) {
      value = withEnter[1];
      enter = true;
    }
    const text = valueFor(value);
    const target = where ? parseTarget(where) : fieldForValue(text);
    return [
      make("type", {
        selector: target?.selector ?? "",
        selector_type: target?.selector_type ?? "css",
        text,
        clear: true,
        human: true,
        ...(enter ? { press_enter: true } : {}),
      }),
    ];
  },
  // Choosing in a list
  (c) => {
    const m = c.match(
      /^(?:выбери|select|choose|pick)\s+("[^"]*"|\S+)\s*(?:(?:в|из|in|from)\s+(?:списке|списка|выпадающем списке|list|dropdown|the list)?\s*(.+))?$/i,
    );
    if (!m?.[1]) return null;
    const target = m[2] ? parseTarget(m[2]) : null;
    return [
      make("select_option", {
        selector:
          target && target.selector_type !== "text"
            ? target.selector
            : "select",
        selector_type: "css",
        value: unquote(m[1]),
      }),
    ];
  },
  // Hover
  (c) => {
    const m = c.match(
      /^(?:наведи(?:\s+(?:курсор|мышь|мышку))?(?:\s+на)?|hover(?:\s+over)?|move (?:the )?mouse (?:to|over))\s+(.+)$/i,
    );
    if (!m?.[1]) return null;
    const target = parseTarget(m[1]);
    return target ? [make("hover", target)] : null;
  },
  // Clicks
  (c) => {
    const m = c.match(
      /^(?:нажми|нажать|нажмите|кликни|кликнуть|клик|щёлкни|щелкни|тапни|жми|включи|запусти|открой|click|double-click|tap|press|play)\s+(.+)$/i,
    );
    if (!m?.[1]) return null;
    let rest = m[1];
    const fields: Record<string, unknown> = {};
    if (/^double-click/i.test(c) || /(дважды|двойн\S*|double)/i.test(rest)) {
      fields.double = true;
      rest = rest.replace(
        /(дважды|двойн\S*\s+(клик\S*\s+)?|double\s+(click\s+)?)/i,
        " ",
      );
    }
    if (/(правой кнопк\S*( мыши)?|right[- ]click|right button)/i.test(rest)) {
      fields.button = "right";
      rest = rest.replace(
        /(правой кнопк\S*( мыши)?|right[- ]click|right button)/i,
        " ",
      );
    }
    const target = parseTarget(rest.trim());
    return target ? [make("click", { ...target, ...fields })] : null;
  },
  // Variables and data
  (c) => {
    const m = c.match(
      /^(?:сохрани|запомни|извлеки|скопируй|возьми|extract|save|get|copy|grab)\s+(текст|ссылку|адрес ссылки|href|значение|html|text|link|value)?\s*(.+?)\s+(?:в|как|as|into|to)\s+(?:переменную\s+|variable\s+)?\{?\{?([\p{L}\w.-]+)\}?\}?$/iu,
    );
    if (!m?.[2] || !m[3]) return null;
    const what = (m[1] ?? "").toLowerCase();
    const attribute = /(ссылк|href|link)/.test(what)
      ? "href"
      : /(значени|value)/.test(what)
        ? "value"
        : /html/.test(what)
          ? "html"
          : "text";
    const target = parseTarget(m[2]);
    if (!target) return null;
    return [make("extract", { ...target, attribute, save_as: m[3] })];
  },
  (c) => {
    const m = c.match(
      /^(?:установи|задай|запомни|set|let)\s+(?:переменную\s+|variable\s+)?([\p{L}\w.-]+)\s*(?:=|в|to|равн\S*)\s*(.+)$/iu,
    );
    if (!m?.[1] || !m[2]) return null;
    return [make("set_variable", { name: m[1], value: valueFor(m[2]) })];
  },
  (c) => {
    const m = c.match(
      /^(?:отправь|сделай|send|make)\s+(get|post|put|delete)?\s*(?:запрос|request)\s+(?:на\s+|to\s+)?(\S+)/i,
    );
    if (!m?.[2]) return null;
    const url = findUrl(m[2]) ?? m[2];
    return [
      make("http_request", {
        url,
        method: (m[1] ?? "GET").toUpperCase(),
        save_as: "response",
      }),
    ];
  },
  (c) => {
    const m = c.match(
      /^(?:выполни|запусти|run|execute)\s+(?:js|javascript|скрипт|код|script|code)\s*:?\s+(.+)$/i,
    );
    if (!m?.[1]) return null;
    return [make("evaluate", { script: unquote(m[1]) })];
  },
  (c) => {
    const m = c.match(
      /^(?:загрузи|прикрепи|приложи|upload|attach)\s+(?:файл\s+|file\s+)?("[^"]+"|\S+)\s+(?:в|к|into|to)\s+(.+)$/i,
    );
    if (!m?.[1] || !m[2] || !/[\\/]|\.\w{2,5}"?$/.test(m[1])) return null;
    const target = parseTarget(m[2]);
    return [
      make("upload_file", {
        selector:
          target && target.selector_type !== "text"
            ? target.selector
            : "input[type=file]",
        selector_type: "css",
        files: unquote(m[1]),
      }),
    ];
  },
  (c) => {
    const m = c.match(
      /^(стоп|остановись|закончи|заверши|stop|finish|quit)(?=$|[\s,.:!])\s*(.*)$/i,
    );
    if (!m) return null;
    return [make("stop", m[2] ? { message: unquote(m[2]) } : {})];
  },
];

// --- Conditions, loops and lines -------------------------------------------

function parseCondition(text: string): Condition | null {
  const t = text
    .replace(/^(на странице\s+|on the page\s+|there is\s+|there's\s+)/i, "")
    .replace(
      /^(есть|видно|виден|видна|появил\S*|появится|exists?|is visible|visible|shows?)\s+/i,
      "",
    )
    .replace(/\s+(есть|видно|виден|видна|exists?|is visible|появил\S*)$/i, "")
    .trim();
  const url = t.match(
    /^(адрес|url|урл|ссылка)\s+(?:содержит|contains|с)\s+(.+)$/i,
  );
  if (url?.[2]) return { kind: "url_contains", value: unquote(url[2]) };
  const target = parseTarget(t);
  if (!target) return null;
  if (target.selector_type === "text")
    return { kind: "text_on_page", text: target.selector };
  return {
    kind: "element_visible",
    selector: target.selector,
    selector_type: target.selector_type,
  };
}

function parseIf(line: string, ctx: Ctx): Step | null {
  const m = normalizeQuotes(line).match(
    /^(?:если|if)\s+(.+?)(?:\s*,\s*(?:то\s+)?|\s+то\s+|\s+then\s+)(.+?)(?:\s*,?\s*(?:иначе|а иначе|else|otherwise)\s+(.+))?$/i,
  );
  if (!m?.[1] || !m[2]) return null;
  let condText = m[1];
  let negate = false;
  if (/^(нет|не видно|нету|no|not)\s+/i.test(condText)) {
    negate = true;
    condText = condText.replace(/^(нет|не видно|нету|no|not)\s+/i, "");
  }
  const condition = parseCondition(condText);
  if (!condition) return null;
  const then = parseClauses(m[2], ctx);
  const otherwise = m[3] ? parseClauses(m[3], ctx) : [];
  return make("if", {
    label: label(line),
    condition,
    ...(negate ? { negate: true } : {}),
    then,
    else: otherwise,
  });
}

const REPEAT =
  /^(?:повтори(?:ть)?|repeat|сделай|do)\s+(\d+|дважды|трижды|twice|thrice)\s*(?:раз\S*|times|x)?\s*:?\s*(.*)$/i;

function repeatCount(word: string): number {
  if (/^(дважды|twice)$/i.test(word)) return 2;
  if (/^(трижды|thrice)$/i.test(word)) return 3;
  return Math.max(1, Number(word) || 1);
}

function parseClause(raw: string, ctx: Ctx): void {
  let clause = raw
    .trim()
    .replace(
      /^(?:пожалуйста|please|сначала|first|потом|затем|then|и|а|and|ну)\s+/i,
      "",
    )
    .replace(/[.!;,]+$/, "")
    .trim();
  if (!clause) return;
  if (/^(если|if)\s/i.test(clause)) {
    const step = parseIf(clause, ctx);
    if (step) {
      ctx.out.push(step);
      return;
    }
  }
  // "прокрути вниз 3 раза" → a loop around the step.
  let times = 1;
  const suffix = clause.match(
    /\s+(\d+)\s*(?:раз\S*|times|x)$|\s+(дважды|трижды|twice|thrice)$/i,
  );
  const isKey = /^(нажми|press|hit|жми)\s+/i.test(clause) && suffix?.[1];
  const isDoubleClick =
    /^(кликни|клик|щёлкни|щелкни|click)(?=$|\s)/i.test(clause) &&
    /дважды/i.test(suffix?.[2] ?? "");
  if (suffix && !isKey && !isDoubleClick) {
    times = suffix[1] ? Number(suffix[1]) : repeatCount(suffix[2] ?? "");
    clause = clause.slice(0, suffix.index).trim();
  }
  const before = ctx.out.length;
  for (const rule of rules) {
    const steps = rule(clause, ctx);
    if (!steps) continue;
    if (steps.length > 0 && !steps[0]?.label) {
      const first = steps[0];
      if (first) first.label = label(clause);
    }
    const added = [...ctx.out.splice(before), ...steps];
    if (times > 1 && added.length > 0) {
      ctx.out.push(make("loop", { label: label(raw), times, steps: added }));
    } else {
      ctx.out.push(...added);
    }
    // "введи ... , нажми Enter" → one typing step that presses Enter.
    const n = ctx.out.length;
    const last = ctx.out[n - 1];
    const prev = ctx.out[n - 2];
    if (
      last?.type === "press_key" &&
      last.key === "Enter" &&
      !last.times &&
      prev?.type === "type" &&
      !prev.press_enter
    ) {
      prev.press_enter = true;
      ctx.out.pop();
    }
    return;
  }
  ctx.unknown.push(raw.trim());
}

function parseClauses(text: string, ctx: Ctx): Step[] {
  const saved = ctx.out;
  ctx.out = [];
  for (const clause of splitClauses(text)) parseClause(clause, ctx);
  const steps = ctx.out;
  ctx.out = saved;
  return steps;
}

interface Line {
  indent: number;
  text: string;
  /** Started with "-", "*", "•" or "1." */
  bullet: boolean;
}

function parseLines(lines: Line[], ctx: Ctx): Step[] {
  const saved = ctx.out;
  ctx.out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const text = normalizeQuotes(line.text);
    const repeat = text.match(REPEAT);
    if (
      repeat &&
      (repeat[2] === "" || /:/.test(text) || /^(повтори|repeat)/i.test(text))
    ) {
      const times = repeatCount(repeat[1] ?? "1");
      let bodySteps: Step[] = [];
      if (repeat[2]?.trim()) {
        bodySteps = parseClauses(repeat[2], ctx);
      } else {
        const body: Line[] = [];
        while (i + 1 < lines.length) {
          const next = lines[i + 1];
          if (
            !next ||
            (next.indent <= line.indent && !(next.bullet && !line.bullet))
          )
            break;
          body.push(next);
          i += 1;
        }
        bodySteps = parseLines(body, ctx);
      }
      ctx.out.push(
        make("loop", {
          label: label(text.replace(/:\s*$/, "")),
          times,
          steps: bodySteps,
        }),
      );
      continue;
    }
    if (/^(если|if)\s+/i.test(text)) {
      const step = parseIf(text, ctx);
      if (step) {
        ctx.out.push(step);
        continue;
      }
    }
    for (const clause of splitClauses(text)) parseClause(clause, ctx);
  }
  const steps = ctx.out;
  ctx.out = saved;
  return steps;
}

/** Turn a plain description into scenario steps. */
export function phraseToScenario(text: string): PhraseResult {
  const ctx: Ctx = { variables: {}, unknown: [], out: [] };
  const lines: Line[] = text
    .split(/\r?\n/)
    .map((raw) => ({
      indent: (raw.match(/^\s*/)?.[0] ?? "").replace(/\t/g, "  ").length,
      text: raw.trim().replace(/^([-*•]|\d+[.)])\s+/, ""),
      bullet: /^\s*([-*•]|\d+[.)])\s+/.test(raw),
    }))
    .filter((l) => l.text.length > 0);
  const steps = parseLines(lines, ctx);
  const first = lines[0]?.text ?? "";
  return {
    name: first ? label(first).slice(0, 48) : "Scenario",
    steps,
    variables: ctx.variables,
    unknown: ctx.unknown,
  };
}

/** How many steps (with nested ones) a list has. */
export function phraseStepCount(steps: Step[]): number {
  return steps.reduce(
    (n, s) =>
      n +
      1 +
      phraseStepCount([
        ...(s.then ?? []),
        ...(s.else ?? []),
        ...(s.steps ?? []),
      ]),
    0,
  );
}
