/**
 * The local Cookie Robot: warms profiles up like a person (searches, reads
 * sites, accepts cookie banners) by building an ordinary automation
 * scenario from a few choices. Free and on this computer — the cloud
 * Cookie Bot of upstream FreeNut is not used.
 *
 * Self-contained (type imports only) so `node --test` can load it.
 */
import type { RunRequest, Scenario, Step } from "@/lib/automation";

export type RobotRegion =
  | "world"
  | "us"
  | "uk"
  | "de"
  | "fr"
  | "es"
  | "it"
  | "pl"
  | "ru"
  | "br"
  | "in";

export type RobotEngine =
  | "google"
  | "bing"
  | "yandex"
  | "duckduckgo"
  | "random";

export type RobotIntensity = "light" | "normal" | "deep" | "custom";

export const ROBOT_REGIONS: RobotRegion[] = [
  "world",
  "us",
  "uk",
  "de",
  "fr",
  "es",
  "it",
  "pl",
  "ru",
  "br",
  "in",
];

const EN_QUERIES = [
  "weather tomorrow",
  "best laptops this year",
  "easy dinner recipes",
  "football results",
  "cheap flights",
  "new movies to watch",
  "news today",
  "best running shoes",
  "home workout plan",
  "coffee machine reviews",
  "travel ideas for the weekend",
  "smartphone comparison",
  "how to learn python",
  "stock market today",
  "healthy breakfast ideas",
];

/** Popular sites with cookie banners and many internal links. */
export const REGION_PRESETS: Record<
  RobotRegion,
  { sites: string[]; queries: string[]; engine: RobotEngine }
> = {
  world: {
    engine: "google",
    sites: [
      "https://www.wikipedia.org",
      "https://www.youtube.com",
      "https://www.reddit.com",
      "https://www.amazon.com",
      "https://www.imdb.com",
      "https://www.bbc.com",
      "https://edition.cnn.com",
      "https://www.theguardian.com",
      "https://weather.com",
      "https://www.booking.com",
      "https://www.tripadvisor.com",
      "https://www.ebay.com",
      "https://stackoverflow.com",
      "https://medium.com",
      "https://www.pinterest.com",
      "https://www.espn.com",
      "https://www.nationalgeographic.com",
      "https://www.allrecipes.com",
    ],
    queries: EN_QUERIES,
  },
  us: {
    engine: "google",
    sites: [
      "https://www.nytimes.com",
      "https://edition.cnn.com",
      "https://www.foxnews.com",
      "https://www.washingtonpost.com",
      "https://www.usatoday.com",
      "https://www.espn.com",
      "https://weather.com",
      "https://www.walmart.com",
      "https://www.target.com",
      "https://www.bestbuy.com",
      "https://www.homedepot.com",
      "https://www.yelp.com",
      "https://www.zillow.com",
      "https://www.nbcnews.com",
      "https://www.forbes.com",
      "https://www.allrecipes.com",
    ],
    queries: EN_QUERIES,
  },
  uk: {
    engine: "google",
    sites: [
      "https://www.bbc.co.uk",
      "https://www.theguardian.com/uk",
      "https://www.dailymail.co.uk",
      "https://www.telegraph.co.uk",
      "https://www.independent.co.uk",
      "https://www.sky.com",
      "https://www.argos.co.uk",
      "https://www.tesco.com",
      "https://www.rightmove.co.uk",
      "https://www.autotrader.co.uk",
      "https://www.gumtree.com",
      "https://www.ebay.co.uk",
      "https://www.amazon.co.uk",
      "https://www.johnlewis.com",
      "https://www.bbcgoodfood.com",
    ],
    queries: [
      "weather tomorrow london",
      "premier league results",
      "cheap train tickets",
      "best tv deals",
      "easy dinner recipes",
      "news today uk",
      "holiday ideas",
      "best broadband deals",
      "running shoes",
      "films on tonight",
    ],
  },
  de: {
    engine: "google",
    sites: [
      "https://www.spiegel.de",
      "https://www.bild.de",
      "https://www.zeit.de",
      "https://www.faz.net",
      "https://www.welt.de",
      "https://www.sueddeutsche.de",
      "https://www.tagesschau.de",
      "https://www.chip.de",
      "https://www.t-online.de",
      "https://web.de",
      "https://www.otto.de",
      "https://www.amazon.de",
      "https://www.ebay.de",
      "https://www.idealo.de",
      "https://www.kicker.de",
      "https://www.chefkoch.de",
    ],
    queries: [
      "wetter morgen",
      "nachrichten heute",
      "beste kopfhörer",
      "rezepte abendessen",
      "bundesliga ergebnisse",
      "günstige flüge",
      "fernseher test",
      "urlaub ideen",
      "laptop kaufen",
      "fahrrad kaufen",
    ],
  },
  fr: {
    engine: "google",
    sites: [
      "https://www.lemonde.fr",
      "https://www.lefigaro.fr",
      "https://www.leparisien.fr",
      "https://www.20minutes.fr",
      "https://www.francetvinfo.fr",
      "https://www.ouest-france.fr",
      "https://www.leboncoin.fr",
      "https://www.cdiscount.com",
      "https://www.fnac.com",
      "https://www.amazon.fr",
      "https://www.marmiton.org",
      "https://www.allocine.fr",
      "https://www.doctissimo.fr",
      "https://meteofrance.com",
    ],
    queries: [
      "météo demain",
      "actualités du jour",
      "recette facile",
      "meilleur smartphone",
      "résultats football",
      "vols pas cher",
      "idées vacances",
      "film à voir",
      "aspirateur robot avis",
      "location voiture",
    ],
  },
  es: {
    engine: "google",
    sites: [
      "https://elpais.com",
      "https://www.elmundo.es",
      "https://www.marca.com",
      "https://as.com",
      "https://www.abc.es",
      "https://www.lavanguardia.com",
      "https://www.20minutos.es",
      "https://www.idealista.com",
      "https://www.milanuncios.com",
      "https://www.elcorteingles.es",
      "https://www.amazon.es",
      "https://www.rtve.es",
      "https://www.eltiempo.es",
    ],
    queries: [
      "tiempo mañana",
      "noticias hoy",
      "recetas fáciles",
      "mejor móvil calidad precio",
      "resultados fútbol",
      "vuelos baratos",
      "películas de estreno",
      "zapatillas running",
      "viajes baratos",
      "portátil barato",
    ],
  },
  it: {
    engine: "google",
    sites: [
      "https://www.repubblica.it",
      "https://www.corriere.it",
      "https://www.gazzetta.it",
      "https://www.ilsole24ore.com",
      "https://www.lastampa.it",
      "https://www.ansa.it",
      "https://www.subito.it",
      "https://www.amazon.it",
      "https://www.ebay.it",
      "https://www.ilmeteo.it",
      "https://www.giallozafferano.it",
      "https://www.virgilio.it",
    ],
    queries: [
      "meteo domani",
      "notizie oggi",
      "ricette facili",
      "miglior smartphone",
      "risultati serie a",
      "voli economici",
      "film da vedere",
      "offerte tv",
      "vacanze estate",
      "scarpe running",
    ],
  },
  pl: {
    engine: "google",
    sites: [
      "https://www.onet.pl",
      "https://www.wp.pl",
      "https://www.interia.pl",
      "https://allegro.pl",
      "https://www.olx.pl",
      "https://www.gazeta.pl",
      "https://tvn24.pl",
      "https://www.money.pl",
      "https://www.otomoto.pl",
      "https://www.ceneo.pl",
    ],
    queries: [
      "pogoda jutro",
      "wiadomości dnia",
      "przepisy na obiad",
      "najlepszy smartfon",
      "wyniki meczów",
      "tanie loty",
      "filmy nowości",
      "laptop do pracy",
    ],
  },
  ru: {
    engine: "yandex",
    sites: [
      "https://ya.ru",
      "https://mail.ru",
      "https://ria.ru",
      "https://www.rbc.ru",
      "https://lenta.ru",
      "https://www.kp.ru",
      "https://www.gazeta.ru",
      "https://www.avito.ru",
      "https://www.ozon.ru",
      "https://www.wildberries.ru",
      "https://dzen.ru",
      "https://pikabu.ru",
      "https://habr.com",
      "https://www.kinopoisk.ru",
      "https://www.gismeteo.ru",
      "https://www.sports.ru",
      "https://www.drom.ru",
    ],
    queries: [
      "погода на завтра",
      "новости сегодня",
      "рецепт борща",
      "лучшие смартфоны",
      "курс доллара",
      "результаты футбола",
      "дешевые авиабилеты",
      "фильмы новинки",
      "как выбрать ноутбук",
      "куда поехать отдыхать",
      "рецепты на ужин",
      "кроссовки для бега",
    ],
  },
  br: {
    engine: "google",
    sites: [
      "https://www.globo.com",
      "https://www.uol.com.br",
      "https://www.folha.uol.com.br",
      "https://www.mercadolivre.com.br",
      "https://www.americanas.com.br",
      "https://www.terra.com.br",
      "https://www.estadao.com.br",
      "https://www.olx.com.br",
      "https://www.tudogostoso.com.br",
    ],
    queries: [
      "previsão do tempo amanhã",
      "notícias de hoje",
      "receitas fáceis",
      "melhor celular custo benefício",
      "resultados futebol",
      "passagens baratas",
      "filmes lançamentos",
      "tênis de corrida",
    ],
  },
  in: {
    engine: "google",
    sites: [
      "https://timesofindia.indiatimes.com",
      "https://www.ndtv.com",
      "https://www.hindustantimes.com",
      "https://www.flipkart.com",
      "https://www.amazon.in",
      "https://indianexpress.com",
      "https://www.cricbuzz.com",
      "https://www.moneycontrol.com",
      "https://www.zomato.com",
    ],
    queries: [
      "weather tomorrow",
      "cricket score",
      "latest news india",
      "best phone under 20000",
      "easy recipes",
      "train ticket booking",
      "new bollywood movies",
      "gold rate today",
    ],
  },
};

export interface RobotSettings {
  region: RobotRegion;
  sites: string;
  queries: string;
  /** Visited last on every run (the site the profile is warmed up for). */
  targetSite: string;
  intensity: RobotIntensity;
  searches: number;
  visits: number;
  minSeconds: number;
  maxSeconds: number;
  clicks: number;
  engine: RobotEngine;
  acceptCookies: boolean;
  headless: boolean;
  closeBrowser: boolean;
  concurrency: number;
}

export const INTENSITY_PRESETS: Record<
  Exclude<RobotIntensity, "custom">,
  Pick<
    RobotSettings,
    "searches" | "visits" | "minSeconds" | "maxSeconds" | "clicks"
  >
> = {
  light: { searches: 1, visits: 3, minSeconds: 10, maxSeconds: 25, clicks: 1 },
  normal: { searches: 2, visits: 6, minSeconds: 15, maxSeconds: 40, clicks: 2 },
  deep: { searches: 3, visits: 10, minSeconds: 25, maxSeconds: 60, clicks: 3 },
};

export function defaultRobotSettings(
  region: RobotRegion = "world",
): RobotSettings {
  const preset = REGION_PRESETS[region];
  return {
    region,
    sites: preset.sites.join("\n"),
    queries: preset.queries.join("\n"),
    targetSite: "",
    intensity: "normal",
    ...INTENSITY_PRESETS.normal,
    engine: preset.engine,
    acceptCookies: true,
    headless: false,
    closeBrowser: true,
    concurrency: 2,
  };
}

/** Settings read back from storage, with anything missing or broken fixed. */
export function normalizeRobotSettings(raw: unknown): RobotSettings {
  const base = defaultRobotSettings();
  if (!raw || typeof raw !== "object") return base;
  const value = raw as Partial<RobotSettings>;
  const num = (v: unknown, fallback: number, lo: number, hi: number) =>
    typeof v === "number" && Number.isFinite(v)
      ? Math.min(hi, Math.max(lo, Math.round(v)))
      : fallback;
  const region = ROBOT_REGIONS.includes(value.region as RobotRegion)
    ? (value.region as RobotRegion)
    : base.region;
  const engines: RobotEngine[] = [
    "google",
    "bing",
    "yandex",
    "duckduckgo",
    "random",
  ];
  const intensities: RobotIntensity[] = ["light", "normal", "deep", "custom"];
  const minSeconds = num(value.minSeconds, base.minSeconds, 3, 600);
  return {
    region,
    sites: typeof value.sites === "string" ? value.sites : base.sites,
    queries: typeof value.queries === "string" ? value.queries : base.queries,
    targetSite: typeof value.targetSite === "string" ? value.targetSite : "",
    intensity: intensities.includes(value.intensity as RobotIntensity)
      ? (value.intensity as RobotIntensity)
      : base.intensity,
    searches: num(value.searches, base.searches, 0, 20),
    visits: num(value.visits, base.visits, 0, 50),
    minSeconds,
    maxSeconds: Math.max(
      minSeconds,
      num(value.maxSeconds, base.maxSeconds, 3, 900),
    ),
    clicks: num(value.clicks, base.clicks, 0, 10),
    engine: engines.includes(value.engine as RobotEngine)
      ? (value.engine as RobotEngine)
      : base.engine,
    acceptCookies: value.acceptCookies !== false,
    headless: value.headless === true,
    closeBrowser: value.closeBrowser !== false,
    concurrency: num(value.concurrency, base.concurrency, 1, 20),
  };
}

export function lines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
}

/** "bbc.com" → "https://bbc.com"; keeps full addresses as they are. */
export function normalizeSite(site: string): string {
  const s = site.trim();
  if (!s) return "";
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`;
}

/** Rough minutes one profile spends on a run. */
export function estimateMinutes(settings: RobotSettings): number {
  const avg = (settings.minSeconds + settings.maxSeconds) / 2;
  const searches = settings.queries.trim() ? settings.searches : 0;
  const perSearch = 12 + avg;
  const perVisit = 6 + avg * (1 + settings.clicks);
  const target = settings.targetSite.trim() ? perVisit : 0;
  const seconds =
    searches * perSearch + settings.visits * perVisit + target + 10;
  return Math.max(1, Math.round(seconds / 60));
}

export const ROBOT_SCENARIO_ID = "cookie-robot";

function uid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function step(type: Step["type"], fields: Record<string, unknown> = {}): Step {
  return { id: uid(), type, enabled: true, ...fields };
}

export interface RobotLabels {
  name: string;
  cookiesBefore: string;
  search: string;
  visit: string;
  target: string;
  cookiesAfter: string;
  pause: string;
}

/** The scenario a run of the robot executes. */
export function buildRobotScenario(
  settings: RobotSettings,
  labels: RobotLabels,
  id = ROBOT_SCENARIO_ID,
): Scenario {
  const sites = lines(settings.sites).map(normalizeSite).filter(Boolean);
  const queries = lines(settings.queries);
  const target = normalizeSite(settings.targetSite);
  const timing = {
    min_seconds: settings.minSeconds,
    max_seconds: Math.max(settings.minSeconds, settings.maxSeconds),
  };
  const steps: Step[] = [
    step("count_cookies", {
      label: labels.cookiesBefore,
      save_as: "cookies_before",
      continue_on_error: true,
    }),
  ];
  if (settings.searches > 0 && queries.length > 0) {
    steps.push(
      step("loop", {
        times: settings.searches,
        steps: [
          step("search_web", {
            label: labels.search,
            engine: settings.engine,
            query: "{{pick_line:queries}}",
            open_result: true,
            ...timing,
            continue_on_error: true,
          }),
          step("wait", { label: labels.pause, ms: 1500, max_ms: 5000 }),
        ],
      }),
    );
  }
  if (settings.visits > 0 && sites.length > 0) {
    steps.push(
      step("loop", {
        times: settings.visits,
        steps: [
          step("browse_site", {
            label: labels.visit,
            url: "{{pick_line:sites}}",
            ...timing,
            clicks: settings.clicks,
            accept_cookies: settings.acceptCookies,
            continue_on_error: true,
          }),
          step("wait", { label: labels.pause, ms: 1000, max_ms: 4000 }),
        ],
      }),
    );
  }
  if (target) {
    steps.push(
      step("browse_site", {
        label: labels.target,
        url: "{{target_site}}",
        ...timing,
        clicks: settings.clicks,
        accept_cookies: settings.acceptCookies,
        continue_on_error: true,
      }),
    );
  }
  steps.push(
    step("count_cookies", {
      label: labels.cookiesAfter,
      save_as: "cookies_after",
      continue_on_error: true,
    }),
    step("log", { message: "Cookies: {{cookies_before}} → {{cookies_after}}" }),
  );
  return {
    id,
    name: labels.name,
    description: "",
    variables: {
      sites: sites.join("\n"),
      queries: queries.join("\n"),
      target_site: target,
    },
    steps,
  };
}

export function buildRobotRequest(
  settings: RobotSettings,
  labels: RobotLabels,
  profileIds: string[],
): RunRequest {
  return {
    scenario: buildRobotScenario(settings, labels),
    profile_ids: profileIds,
    concurrency: settings.concurrency,
    headless: settings.headless,
    close_browser: settings.closeBrowser,
    stagger_ms: 4000,
  };
}

/** Cookies a profile gained in a finished run, from its variables. */
export function cookieGain(
  variables: Record<string, string> | undefined,
): { before: number; after: number } | null {
  const before = Number.parseInt(variables?.cookies_before ?? "", 10);
  const after = Number.parseInt(variables?.cookies_after ?? "", 10);
  if (!Number.isFinite(before) || !Number.isFinite(after)) return null;
  return { before, after };
}
