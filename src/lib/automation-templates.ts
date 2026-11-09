/**
 * Ready-made scenarios for the "New from template" menu. Copy lives in the
 * locale files under `automation.templates.<id>`.
 */
import {
  type ActionType,
  createStep,
  newStepId,
  type Scenario,
  type Step,
} from "@/lib/automation";

function step(type: ActionType, fields: Record<string, unknown> = {}): Step {
  return { ...createStep(type), ...fields };
}

export type TemplateId =
  | "cookieWarmup"
  | "warmup"
  | "deepWarmup"
  | "warmupMail"
  | "warmupSocial"
  | "warmupShop"
  | "warmupNews"
  | "warmupRunet"
  | "search"
  | "searchClick"
  | "login"
  | "signup"
  | "aiTask"
  | "scrape"
  | "ipCheck"
  | "fingerprintCheck"
  | "screenshots"
  | "openUrls";

export const TEMPLATE_IDS: TemplateId[] = [
  "cookieWarmup",
  "warmup",
  "deepWarmup",
  "warmupMail",
  "warmupSocial",
  "warmupShop",
  "warmupNews",
  "warmupRunet",
  "search",
  "searchClick",
  "login",
  "signup",
  "aiTask",
  "scrape",
  "ipCheck",
  "fingerprintCheck",
  "screenshots",
  "openUrls",
];

export function templateScenario(id: TemplateId, name: string): Scenario {
  const base = { id: newStepId(), name, description: "" };
  switch (id) {
    case "cookieWarmup":
      return {
        ...base,
        variables: {
          sites: [
            "https://www.wikipedia.org",
            "https://www.bbc.com",
            "https://www.imdb.com",
            "https://www.booking.com",
            "https://www.theguardian.com",
            "https://www.amazon.com",
            "https://stackoverflow.com",
            "https://www.tripadvisor.com",
            "https://weather.com",
            "https://www.ebay.com",
          ].join("\n"),
          queries: [
            "weather tomorrow",
            "easy dinner recipes",
            "best laptops this year",
            "football results",
            "cheap flights",
            "new movies to watch",
          ].join("\n"),
        },
        steps: [
          step("count_cookies", { save_as: "cookies_before" }),
          step("loop", {
            times: 2,
            steps: [
              step("search_web", {
                engine: "random",
                query: "{{pick_line:queries}}",
                open_result: true,
                min_seconds: 15,
                max_seconds: 40,
                continue_on_error: true,
              }),
              step("wait", { ms: 1500, max_ms: 5000 }),
            ],
          }),
          step("loop", {
            times: 5,
            steps: [
              step("browse_site", {
                url: "{{pick_line:sites}}",
                min_seconds: 15,
                max_seconds: 40,
                clicks: 2,
                accept_cookies: true,
                continue_on_error: true,
              }),
              step("wait", { ms: 1000, max_ms: 4000 }),
            ],
          }),
          step("count_cookies", { save_as: "cookies_after" }),
          step("log", {
            message: "Cookies: {{cookies_before}} → {{cookies_after}}",
          }),
        ],
      };
    case "warmupMail":
      return siteWarmup(base, {
        engine: "random",
        sites: [
          "https://www.wikipedia.org",
          "https://www.youtube.com",
          "https://outlook.live.com",
          "https://www.yahoo.com",
          "https://proton.me",
          "https://www.icloud.com",
          "https://www.gmx.com",
          "https://www.zoho.com",
          "https://weather.com",
          "https://www.bbc.com",
        ],
        queries: [
          "free email account",
          "how to choose an email provider",
          "email security tips",
          "best email app for phone",
          "how to stop spam emails",
        ],
        searches: 2,
        visits: 5,
        clicks: 2,
        minSeconds: 15,
        maxSeconds: 40,
      });
    case "warmupSocial":
      return siteWarmup(base, {
        engine: "random",
        sites: [
          "https://www.youtube.com",
          "https://www.reddit.com",
          "https://www.pinterest.com",
          "https://www.quora.com",
          "https://www.twitch.tv",
          "https://www.tumblr.com",
          "https://www.imdb.com",
          "https://www.deviantart.com",
          "https://medium.com",
        ],
        queries: [
          "funny animal videos",
          "trending music this week",
          "travel photo ideas",
          "best tv series",
          "home workout routine",
        ],
        searches: 2,
        visits: 6,
        clicks: 3,
        minSeconds: 20,
        maxSeconds: 60,
      });
    case "warmupShop":
      return siteWarmup(base, {
        engine: "random",
        sites: [
          "https://www.amazon.com",
          "https://www.ebay.com",
          "https://www.etsy.com",
          "https://www.walmart.com",
          "https://www.bestbuy.com",
          "https://www.target.com",
          "https://www.ikea.com",
          "https://www.aliexpress.com",
        ],
        queries: [
          "wireless headphones review",
          "running shoes sale",
          "best coffee maker",
          "phone case",
          "birthday gift ideas",
          "robot vacuum comparison",
        ],
        searches: 3,
        visits: 5,
        clicks: 4,
        minSeconds: 20,
        maxSeconds: 50,
      });
    case "warmupNews":
      return siteWarmup(base, {
        engine: "random",
        sites: [
          "https://www.bbc.com",
          "https://www.reuters.com",
          "https://www.theguardian.com",
          "https://apnews.com",
          "https://www.npr.org",
          "https://www.aljazeera.com",
          "https://www.nationalgeographic.com",
          "https://www.bloomberg.com",
        ],
        queries: [
          "world news today",
          "stock market today",
          "climate news",
          "technology news",
          "football headlines",
        ],
        searches: 2,
        visits: 5,
        clicks: 2,
        minSeconds: 30,
        maxSeconds: 70,
      });
    case "warmupRunet":
      return siteWarmup(base, {
        engine: "yandex",
        sites: [
          "https://ya.ru",
          "https://dzen.ru",
          "https://www.ozon.ru",
          "https://www.wildberries.ru",
          "https://www.avito.ru",
          "https://www.kinopoisk.ru",
          "https://www.rbc.ru",
          "https://www.gismeteo.ru",
          "https://habr.com",
          "https://www.championat.com",
        ],
        queries: [
          "погода на завтра",
          "рецепт борща",
          "курс доллара сегодня",
          "что посмотреть вечером",
          "купить кроссовки",
          "новости спорта",
        ],
        searches: 3,
        visits: 5,
        clicks: 2,
        minSeconds: 15,
        maxSeconds: 45,
      });
    case "searchClick":
      return {
        ...base,
        variables: {
          query: "freenut antidetect browser",
          domain: "github.com",
        },
        steps: [
          step("search_web", {
            engine: "google",
            query: "{{query}}",
            open_result: true,
            result_contains: "{{domain}}",
            min_seconds: 30,
            max_seconds: 60,
          }),
          step("browse_site", {
            min_seconds: 20,
            max_seconds: 45,
            clicks: 2,
            continue_on_error: true,
          }),
          step("screenshot", { name: "{{domain}}" }),
        ],
      };
    case "aiTask":
      return {
        ...base,
        variables: {
          url: "https://www.wikipedia.org",
          task: "Find the article about the Moon and tell me its distance from the Earth",
        },
        steps: [
          step("navigate", { url: "{{url}}" }),
          step("accept_cookies", {}),
          step("ai_step", {
            instruction: "{{task}}",
            max_actions: 10,
            save_as: "ai_result",
          }),
          step("log", { message: "AI: {{ai_result}}" }),
        ],
      };
    case "warmup":
      return {
        ...base,
        variables: {
          sites: [
            "https://www.wikipedia.org",
            "https://www.youtube.com",
            "https://www.reddit.com",
            "https://news.ycombinator.com",
            "https://www.amazon.com",
            "https://www.bbc.com",
          ].join("\n"),
        },
        steps: [
          step("loop", {
            over: "sites",
            item_variable: "site",
            steps: [
              step("browse_site", {
                url: "{{site}}",
                min_seconds: 10,
                max_seconds: 25,
                clicks: 1,
                accept_cookies: true,
                continue_on_error: true,
              }),
              step("wait", { ms: 1000, max_ms: 3000 }),
            ],
          }),
          step("count_cookies", { save_as: "cookies" }),
          step("log", { message: "Warm-up done, cookies: {{cookies}}" }),
        ],
      };
    case "search":
      return {
        ...base,
        variables: {
          query: [
            "antidetect browser",
            "best running shoes",
            "weather tomorrow",
          ].join("\n"),
          engine: "google",
        },
        steps: [
          step("search_web", {
            engine: "{{engine}}",
            query: "{{query}}",
            open_result: true,
            min_seconds: 15,
            max_seconds: 35,
          }),
          step("screenshot", { name: "result" }),
        ],
      };
    case "login":
      return {
        ...base,
        variables: {
          url: "https://example.com/login",
          login: "",
          password: "",
        },
        steps: [
          step("navigate", { url: "{{url}}" }),
          step("accept_cookies", {}),
          step("wait_for_element", { selector: "input[type=password]" }),
          step("type", {
            selector:
              "input[type=email], input[autocomplete=username], input[name*=login], input[name*=user], input[name*=email]",
            text: "{{account.login|login}}",
            clear: true,
          }),
          step("wait", { ms: 400, max_ms: 1200 }),
          step("type", {
            selector: "input[type=password]",
            text: "{{account.password|password}}",
            clear: true,
          }),
          step("click", {
            selector: "button[type=submit], input[type=submit]",
          }),
          step("wait", { ms: 3000, max_ms: 5000 }),
          step("if", {
            condition: {
              kind: "element_visible",
              selector:
                "input[autocomplete=one-time-code], input[name*=otp], input[name*=totp], input[name*=code][inputmode=numeric]",
              selector_type: "css",
            },
            then: [
              step("type", {
                selector:
                  "input[autocomplete=one-time-code], input[name*=otp], input[name*=totp], input[name*=code][inputmode=numeric]",
                text: "{{totp}}",
                press_enter: true,
              }),
              step("wait", { ms: 3000, max_ms: 5000 }),
            ],
            else: [],
          }),
          step("if", {
            condition: {
              kind: "element_exists",
              selector: "input[type=password]",
              selector_type: "css",
            },
            then: [
              step("screenshot", { name: "login-failed" }),
              step("stop", { message: "Still on the login form", fail: true }),
            ],
            else: [step("screenshot", { name: "logged-in" })],
          }),
        ],
      };
    case "signup": {
      // Fill whatever the form has with one consistent fake person, then
      // keep the account (and its cookies) in the Accounts manager.
      const field = (selector: string, text: string) =>
        step("if", {
          condition: {
            kind: "element_visible",
            selector,
            selector_type: "css",
          },
          then: [
            step("type", { selector, text, clear: true }),
            step("wait", { ms: 300, max_ms: 1100 }),
          ],
          else: [],
        });
      return {
        ...base,
        variables: {
          url: "https://example.com/signup",
          fake_locale: "",
          fake_email_domain: "",
          // "yes": a real throwaway mailbox (mail.tm) gets the letter.
          temp_mail: "yes",
        },
        steps: [
          step("if", {
            condition: {
              kind: "variable_equals",
              variable: "temp_mail",
              value: "yes",
            },
            then: [step("temp_mail", {})],
            else: [],
          }),
          step("navigate", { url: "{{url}}" }),
          step("accept_cookies", {}),
          step("wait_for_element", { selector: "input[type=password]" }),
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
          step("type", {
            selector: "input[type=password]",
            text: "{{fake.password}}",
            clear: true,
          }),
          step("if", {
            condition: {
              kind: "script",
              script:
                "document.querySelectorAll('input[type=password]').length > 1",
            },
            then: [
              step("type", {
                selector: "input[type=password]",
                index: 1,
                text: "{{fake.password}}",
                clear: true,
              }),
            ],
            else: [],
          }),
          step("click", {
            selector: "button[type=submit], input[type=submit]",
          }),
          step("wait", { ms: 4000, max_ms: 7000 }),
          step("if", {
            condition: {
              kind: "variable_equals",
              variable: "temp_mail",
              value: "yes",
            },
            then: [
              step("wait_mail", {
                extract: "any",
                timeout_seconds: 180,
                continue_on_error: true,
              }),
              step("if", {
                condition: {
                  kind: "element_visible",
                  selector:
                    "input[autocomplete=one-time-code], input[name*=code i], input[id*=code i]",
                  selector_type: "css",
                },
                then: [
                  step("if", {
                    condition: {
                      kind: "variable_not_empty",
                      variable: "mail.code",
                    },
                    then: [
                      step("type", {
                        selector:
                          "input[autocomplete=one-time-code], input[name*=code i], input[id*=code i]",
                        text: "{{mail.code}}",
                        clear: true,
                        press_enter: true,
                      }),
                    ],
                    else: [],
                  }),
                ],
                else: [
                  step("if", {
                    condition: {
                      kind: "variable_not_empty",
                      variable: "mail.link",
                    },
                    then: [step("navigate", { url: "{{mail.link}}" })],
                    else: [],
                  }),
                ],
              }),
              step("wait", { ms: 2500, max_ms: 5000 }),
            ],
            else: [],
          }),
          step("screenshot", { name: "signup-{{fake.username}}" }),
          step("save_account", {
            login: "{{fake.email}}",
            password: "{{fake.password}}",
            email: "{{fake.email}}",
            email_password: "{{mail.password}}",
            status: "new",
            tags: "autoreg",
            notes: "{{fake.full_name}}, {{fake.birth_date}}, {{fake.city}}",
            cookies: true,
          }),
        ],
      };
    }
    case "deepWarmup":
      return {
        ...base,
        variables: {
          sites: [
            "https://www.wikipedia.org",
            "https://www.bbc.com",
            "https://www.imdb.com",
            "https://www.booking.com",
            "https://www.ebay.com",
            "https://stackoverflow.com",
            "https://www.nytimes.com",
            "https://www.weather.com",
          ].join("\n"),
        },
        steps: [
          step("count_cookies", { save_as: "cookies_before" }),
          step("loop", {
            over: "sites",
            item_variable: "site",
            steps: [
              step("browse_site", {
                url: "{{site}}",
                min_seconds: 20,
                max_seconds: 50,
                clicks: 3,
                accept_cookies: true,
                continue_on_error: true,
              }),
              step("wait", { ms: 2000, max_ms: 6000 }),
            ],
          }),
          step("count_cookies", { save_as: "cookies_after" }),
          step("log", {
            message:
              "Deep warm-up done: {{cookies_before}} → {{cookies_after}} cookies",
          }),
        ],
      };
    case "ipCheck":
      return {
        ...base,
        variables: { expected_country: "" },
        steps: [
          step("navigate", { url: "https://ipinfo.io/json" }),
          step("wait_for_element", { selector: "body" }),
          step("extract", { selector: "body", save_as: "ip_info" }),
          step("evaluate", {
            script:
              "const info = JSON.parse(document.body.innerText); return `${info.ip} ${info.country} ${info.city || ''} ${info.org || ''}`;",
            save_as: "ip_summary",
            continue_on_error: true,
          }),
          step("log", { message: "IP: {{ip_summary}}" }),
          step("if", {
            condition: {
              kind: "variable_equals",
              variable: "expected_country",
              value: "",
            },
            then: [],
            else: [
              step("evaluate", {
                script:
                  "return JSON.parse(document.body.innerText).country === '{{expected_country}}';",
                save_as: "country_ok",
              }),
              step("if", {
                condition: {
                  kind: "variable_equals",
                  variable: "country_ok",
                  value: "false",
                },
                then: [
                  step("stop", {
                    message: "Proxy country is not {{expected_country}}",
                    fail: true,
                  }),
                ],
                else: [],
              }),
            ],
          }),
        ],
      };
    case "fingerprintCheck":
      return {
        ...base,
        variables: {
          checkers: [
            "https://abrahamjuliot.github.io/creepjs/",
            "https://browserleaks.com/webrtc",
            "https://browserleaks.com/canvas",
            "https://www.browserscan.net/",
          ].join("\n"),
        },
        steps: [
          step("loop", {
            over: "checkers",
            item_variable: "checker",
            steps: [
              step("navigate", { url: "{{checker}}", continue_on_error: true }),
              step("wait", { ms: 8000, max_ms: 10000 }),
              step("screenshot", { name: "{{checker}}", full_page: true }),
            ],
          }),
          step("log", { message: "Screenshots saved for {{checkers}}" }),
        ],
      };
    case "screenshots":
      return {
        ...base,
        variables: {
          urls: ["https://example.com", "https://www.wikipedia.org"].join("\n"),
        },
        steps: [
          step("loop", {
            over: "urls",
            item_variable: "url",
            steps: [
              step("navigate", { url: "{{url}}", continue_on_error: true }),
              step("wait", { ms: 3000, max_ms: 4000 }),
              step("extract", {
                selector: "title",
                save_as: "title",
                continue_on_error: true,
              }),
              step("screenshot", { name: "{{url}}", full_page: true }),
              step("log", { message: "{{url}} — {{title}}" }),
            ],
          }),
        ],
      };
    case "openUrls":
      return {
        ...base,
        variables: {
          urls: ["https://mail.google.com", "https://www.youtube.com"].join(
            "\n",
          ),
        },
        steps: [
          step("loop", {
            over: "urls",
            item_variable: "url",
            steps: [
              step("new_tab", { url: "{{url}}", continue_on_error: true }),
              step("wait", { ms: 800, max_ms: 1500 }),
            ],
          }),
          step("log", { message: "Opened {{urls}}" }),
        ],
      };
    case "scrape":
      return {
        ...base,
        variables: { url: "https://news.ycombinator.com" },
        steps: [
          step("navigate", { url: "{{url}}" }),
          step("extract", { selector: "title", save_as: "page_title" }),
          step("extract", {
            selector: "a",
            attribute: "href",
            save_as: "links",
            all: true,
          }),
          step("evaluate", {
            script: "return document.querySelectorAll('a').length",
            save_as: "link_count",
          }),
          step("log", { message: "{{page_title}}: {{link_count}} links" }),
        ],
      };
  }
}

/**
 * A warm-up for one kind of site: a few searches, then visits from the list,
 * with cookies counted before and after. The lists stay editable variables.
 */
function siteWarmup(
  base: { id: string; name: string; description: string },
  preset: {
    engine: string;
    sites: string[];
    queries: string[];
    searches: number;
    visits: number;
    clicks: number;
    minSeconds: number;
    maxSeconds: number;
  },
): Scenario {
  return {
    ...base,
    variables: {
      sites: preset.sites.join("\n"),
      queries: preset.queries.join("\n"),
    },
    steps: [
      step("count_cookies", { save_as: "cookies_before" }),
      step("loop", {
        times: preset.searches,
        steps: [
          step("search_web", {
            engine: preset.engine,
            query: "{{pick_line:queries}}",
            open_result: true,
            min_seconds: preset.minSeconds,
            max_seconds: preset.maxSeconds,
            continue_on_error: true,
          }),
          step("wait", { ms: 1500, max_ms: 5000 }),
        ],
      }),
      step("loop", {
        times: preset.visits,
        steps: [
          step("browse_site", {
            url: "{{pick_line:sites}}",
            min_seconds: preset.minSeconds,
            max_seconds: preset.maxSeconds,
            clicks: preset.clicks,
            accept_cookies: true,
            continue_on_error: true,
          }),
          step("wait", { ms: 1000, max_ms: 4000 }),
        ],
      }),
      step("count_cookies", { save_as: "cookies_after" }),
      step("log", {
        message: "Cookies: {{cookies_before}} → {{cookies_after}}",
      }),
    ],
  };
}

/** The "From template" menu: one submenu per kind of job. */
export const TEMPLATE_GROUPS: Array<{ id: string; ids: TemplateId[] }> = [
  {
    id: "warmup",
    ids: [
      "cookieWarmup",
      "warmup",
      "deepWarmup",
      "warmupMail",
      "warmupSocial",
      "warmupShop",
      "warmupNews",
      "warmupRunet",
    ],
  },
  { id: "search", ids: ["search", "searchClick"] },
  { id: "accounts", ids: ["login", "signup"] },
  { id: "checks", ids: ["ipCheck", "fingerprintCheck"] },
  { id: "other", ids: ["aiTask", "scrape", "screenshots", "openUrls"] },
];
