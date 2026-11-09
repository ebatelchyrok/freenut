import assert from "node:assert/strict";
import { test } from "node:test";
import { phraseToScenario, splitClauses } from "./phrase-steps.ts";

const kinds = (steps) => steps.map((s) => s.type);

test("splits clauses on commas only before a new verb", () => {
  assert.deepEqual(
    splitClauses("открой google.com, прими куки и найди «кошки, собаки»"),
    ["открой google.com", "прими куки", 'найди "кошки, собаки"'],
  );
  assert.deepEqual(splitClauses("введи Иванов, Иван в поле имя"), [
    "введи Иванов, Иван в поле имя",
  ]);
  assert.deepEqual(splitClauses("open bbc.com then scroll down; wait 3 s"), [
    "open bbc.com",
    "scroll down",
    "wait 3 s",
  ]);
});

test("a Russian sentence becomes a scenario", () => {
  const r = phraseToScenario(
    "открой wikipedia.org, прими куки, найди «кошки» в гугле и открой первый результат, подожди 5-10 секунд, прокрути вниз 3 раза, сделай скриншот всей страницы",
  );
  assert.deepEqual(r.unknown, []);
  assert.deepEqual(kinds(r.steps), [
    "navigate",
    "accept_cookies",
    "search_web",
    "wait",
    "loop",
    "screenshot",
  ]);
  assert.equal(r.steps[0].url, "https://wikipedia.org");
  assert.equal(r.steps[2].query, "кошки");
  assert.equal(r.steps[2].engine, "google");
  assert.equal(r.steps[2].open_result, true);
  assert.deepEqual([r.steps[3].ms, r.steps[3].max_ms], [5000, 10000]);
  assert.equal(r.steps[4].times, 3);
  assert.equal(r.steps[4].steps[0].type, "scroll");
  assert.equal(r.steps[4].steps[0].pixels, 600);
  assert.equal(r.steps[5].full_page, true);
  assert.ok(r.steps[0].label.startsWith("Открой"));
});

test("typing guesses fields and account placeholders", () => {
  const r = phraseToScenario(
    'введи логин, введи пароль и нажми Enter\nв поле email введи "me@x.com"\ntype hello into #q',
  );
  assert.deepEqual(r.unknown, []);
  const [login, password, email, hello] = r.steps;
  assert.equal(login.text, "{{account.login|login}}");
  assert.match(login.selector, /autocomplete=username/);
  assert.equal(password.text, "{{account.password|password}}");
  assert.equal(password.selector, "input[type=password]");
  assert.equal(password.press_enter, true);
  assert.equal(email.text, "me@x.com");
  assert.match(email.selector, /type=email/);
  assert.equal(hello.selector, "#q");
  assert.equal(hello.text, "hello");
  assert.equal(r.steps.length, 4);
});

test("clicks, keys, hovers and fake data", () => {
  const r = phraseToScenario(
    "нажми на кнопку «Войти»; нажми Tab 2 раза; кликни дважды по #item; наведи на «Меню»; введи случайную почту в поле почта",
  );
  assert.deepEqual(r.unknown, []);
  assert.deepEqual(kinds(r.steps), [
    "click",
    "press_key",
    "click",
    "hover",
    "type",
  ]);
  assert.deepEqual(
    [r.steps[0].selector, r.steps[0].selector_type],
    ["Войти", "text"],
  );
  assert.deepEqual([r.steps[1].key, r.steps[1].times], ["Tab", 2]);
  assert.equal(r.steps[2].double, true);
  assert.equal(r.steps[2].selector, "#item");
  assert.equal(r.steps[3].selector, "Меню");
  assert.equal(r.steps[4].text, "{{fake.email}}");
});

test("waits, scrolls and reading", () => {
  const r = phraseToScenario(
    "подожди 2 минуты. пауза немного. прокрути до конца. прокрути вверх на 300. почитай сайт bbc.com 30-60 секунд и перейди по 3 ссылкам. дождись «Готово»",
  );
  assert.deepEqual(r.unknown, []);
  assert.deepEqual(kinds(r.steps), [
    "wait",
    "wait",
    "scroll",
    "scroll",
    "browse_site",
    "wait_for_element",
  ]);
  assert.equal(r.steps[0].ms, 120000);
  assert.ok(r.steps[0].max_ms > 120000);
  assert.equal(r.steps[2].to, "bottom");
  assert.equal(r.steps[3].pixels, -300);
  assert.equal(r.steps[4].url, "https://bbc.com");
  assert.deepEqual(
    [r.steps[4].min_seconds, r.steps[4].max_seconds, r.steps[4].clicks],
    [30, 60, 3],
  );
  assert.equal(r.steps[5].selector, "Готово");
});

test("loops and conditions", () => {
  const r = phraseToScenario(
    "повтори 3 раза:\n  прокрути вниз\n  подожди 2 секунды\nесли есть «Принять», нажми «Принять», иначе прокрути вниз",
  );
  assert.deepEqual(r.unknown, []);
  assert.deepEqual(kinds(r.steps), ["loop", "if"]);
  assert.equal(r.steps[0].times, 3);
  assert.deepEqual(kinds(r.steps[0].steps), ["scroll", "wait"]);
  assert.deepEqual(r.steps[1].condition, {
    kind: "text_on_page",
    text: "Принять",
  });
  assert.deepEqual(kinds(r.steps[1].then), ["click"]);
  assert.deepEqual(kinds(r.steps[1].else), ["scroll"]);

  const inline = phraseToScenario(
    "открой x.com, если адрес содержит login, войди",
  );
  assert.deepEqual(kinds(inline.steps), ["navigate", "if"]);
  assert.equal(inline.steps[1].condition.kind, "url_contains");
  assert.equal(inline.steps[1].then[0].type, "type");
});

test("macros: sign-up, log-in, warm-up, save account", () => {
  const signup = phraseToScenario("зарегистрируйся на example.com");
  assert.equal(signup.steps[0].type, "navigate");
  assert.ok(signup.steps.some((s) => s.type === "save_account"));
  const login = phraseToScenario("войди в аккаунт");
  assert.equal(login.steps[0].type, "type");
  assert.ok(login.steps.some((s) => s.type === "if"));
  const warm = phraseToScenario("нагуляй куки на 4 сайтах");
  assert.ok(warm.variables.sites.includes("wikipedia"));
  const loop = warm.steps.find((s) => s.type === "loop");
  assert.equal(loop.over, "sites");
  assert.equal(loop.max_iterations, 4);
  const save = phraseToScenario("сохрани аккаунт");
  assert.equal(save.steps[0].type, "save_account");
});

test("data, tabs and misc", () => {
  const r = phraseToScenario(
    [
      "сохрани текст .price в price",
      "запомни city = Москва",
      "напиши в лог готово {{price}}",
      "открой новую вкладку с ya.ru",
      "переключись на первую вкладку",
      "закрой вкладку",
      "обнови страницу",
      "назад",
      "очисти куки",
      "проверь утечки",
      "выбери «Россия» в списке #country",
      "закрой всплывающее окно",
      "стоп",
    ].join("\n"),
  );
  assert.deepEqual(r.unknown, []);
  assert.deepEqual(kinds(r.steps), [
    "extract",
    "set_variable",
    "log",
    "new_tab",
    "switch_tab",
    "close_tab",
    "reload",
    "go_back",
    "clear_cookies",
    "leak_check",
    "select_option",
    "press_key",
    "stop",
  ]);
  assert.deepEqual(
    [r.steps[0].selector, r.steps[0].save_as],
    [".price", "price"],
  );
  assert.deepEqual([r.steps[1].name, r.steps[1].value], ["city", "Москва"]);
  assert.equal(r.steps[2].message, "готово {{price}}");
  assert.equal(r.steps[3].url, "https://ya.ru");
  assert.equal(r.steps[4].index, 0);
  assert.equal(r.steps[10].selector, "#country");
  assert.equal(r.steps[10].value, "Россия");
});

test("English phrases and unknown ones", () => {
  const r = phraseToScenario(
    "go to https://example.com/login, accept cookies, click Sign in, wait 3 seconds, take a screenshot, dance a little",
  );
  assert.deepEqual(kinds(r.steps), [
    "navigate",
    "accept_cookies",
    "click",
    "wait",
    "screenshot",
  ]);
  assert.equal(r.steps[0].url, "https://example.com/login");
  assert.equal(r.steps[2].selector, "Sign in");
  assert.deepEqual(r.unknown, ["dance a little"]);
  const known = phraseToScenario("открой авито");
  assert.equal(known.steps[0].url, "https://www.avito.ru");
});

test("site search, first items, watching and IP", () => {
  const r = phraseToScenario(
    "Зайди на ютуб, найди в поиске «lofi music», включи первое видео, посмотри 2-3 минуты",
  );
  assert.deepEqual(r.unknown, []);
  assert.deepEqual(kinds(r.steps), ["navigate", "type", "click", "wait"]);
  assert.equal(r.steps[1].text, "lofi music");
  assert.equal(r.steps[1].press_enter, true);
  assert.match(r.steps[2].selector, /watch/);
  assert.deepEqual([r.steps[3].ms, r.steps[3].max_ms], [120000, 180000]);
  const web = phraseToScenario("открой bbc.com, найди погода в яндексе");
  assert.equal(web.steps[1].type, "search_web");
  assert.equal(web.steps[1].engine, "yandex");
  const ip = phraseToScenario("проверь ip");
  assert.equal(ip.steps[0].url, "https://ipinfo.io/json");
});

test("a throwaway mailbox and its letter", () => {
  const r = phraseToScenario(
    "создай временную почту, зарегистрируйся на example.com, дождись письма со ссылкой",
  );
  assert.deepEqual(r.unknown, []);
  assert.equal(r.steps[0].type, "temp_mail");
  assert.ok(kinds(r.steps).includes("save_account"));
  const wait = r.steps.find((s) => s.type === "wait_mail");
  assert.equal(wait.extract, "link");
  const signup = phraseToScenario(
    "зарегистрируйся на example.com с временной почтой",
  );
  assert.equal(signup.steps[0].type, "temp_mail");
  const kindsSignup = kinds(signup.steps);
  assert.ok(
    kindsSignup.indexOf("wait_mail") < kindsSignup.indexOf("save_account"),
  );
  const save = signup.steps.find((s) => s.type === "save_account");
  assert.equal(save.email_password, "{{mail.password}}");
  const plain = phraseToScenario("зарегистрируйся на example.com");
  assert.ok(!kinds(plain.steps).includes("temp_mail"));
  const en = phraseToScenario("get a temp mail, then wait for the email code");
  assert.deepEqual(kinds(en.steps).slice(0, 2), ["temp_mail", "wait_mail"]);
  assert.equal(en.steps[1].extract, "any");
});
