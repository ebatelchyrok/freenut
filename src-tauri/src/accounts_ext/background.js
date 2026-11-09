// FreeNut Accounts, background: keeps the profile's accounts in sync with the
// app, offers them in the context menu of editable fields, generates
// passwords, and saves the logins typed in this browser back to FreeNut.
const RU = (browser.i18n.getUILanguage() || "").toLowerCase().startsWith("ru");
const L = RU
  ? { root: "FreeNut", form: "Заполнить логин и пароль", login: "Вставить логин", email: "Вставить e-mail", password: "Вставить пароль", phone: "Вставить телефон", totp: "Вставить код 2FA", generate: "Сгенерировать пароль", alias: "Алиас", newAlias: "Новый временный e-mail", mailCode: "Код из последнего письма", mailLink: "Открыть ссылку из письма", key: "2FA", selectors: "FreeNut: селекторы элемента" }
  : { root: "FreeNut", form: "Fill login and password", login: "Insert login", email: "Insert e-mail", password: "Insert password", phone: "Insert phone", totp: "Insert 2FA code", generate: "Generate a password", alias: "Alias", newAlias: "New temporary e-mail", mailCode: "Code from the latest letter", mailLink: "Open the latest letter's link", key: "2FA", selectors: "FreeNut: selectors for this element" };

const Bridge = typeof FREENUT_BRIDGE === "undefined" ? null : FREENUT_BRIDGE;
const Profile = typeof FREENUT_PROFILE === "undefined" ? null : FREENUT_PROFILE;

// Every window title starts with the profile's name, so twenty windows on the
// taskbar stay tellable apart. Pages can't read the window title.
const isFirefox = !!(browser.runtime && typeof globalThis.browser !== "undefined" && typeof browser.tabs.executeScript === "function");
if (isFirefox && Profile && Profile.name && browser.windows && browser.windows.update) {
  const preface = `[${Profile.name}] `;
  const mark = (win) => {
    if (win && win.id !== undefined) browser.windows.update(win.id, { titlePreface: preface }).catch(() => {});
  };
  browser.windows.getAll().then((all) => all.forEach(mark)).catch(() => {});
  browser.windows.onCreated.addListener(mark);
}
const state = {
  accounts: FREENUT_ACCOUNTS,
  aliases: [],
  totpKeys: [],
  capture: (typeof FREENUT_CAPTURE === "undefined" ? "auto" : FREENUT_CAPTURE) || "auto",
  online: false,
  rev: -1,
  created: [],
  pending: [],
  recent: [],
};
// The login typed on the first step of a two-step sign-in, per tab.
const usernames = new Map();

const hostOf = (url) => {
  try {
    return new URL(/^[a-z]+:\/\//i.test(url || "") ? url : `https://${url || ""}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch (e) {
    return "";
  }
};
const sameSite = (a, b) => {
  const x = hostOf(a);
  const y = hostOf(b);
  return !!(x && y && (x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`)));
};
const same = (a, b) => (a || "").toLowerCase() === (b || "").toLowerCase();

// Only this extension's own requests to the bridge skip the profile's proxy;
// everything else, pages included, keeps the profile's settings.
if (Bridge && browser.proxy && browser.proxy.onRequest) {
  browser.proxy.onRequest.addListener(
    (info) => {
      const from = info.originUrl || info.documentUrl || "";
      if (info.url.startsWith(`${Bridge.url}/`) && from.startsWith(location.origin)) return { type: "direct" };
      return undefined;
    },
    { urls: ["http://127.0.0.1/*"] },
  );
}

async function call(path, body) {
  if (!Bridge) throw new Error("offline");
  const response = await fetch(Bridge.url + path, {
    method: body ? "POST" : "GET",
    headers: Object.assign({ Authorization: `Bearer ${Bridge.token}` }, body ? { "Content-Type": "application/json" } : {}),
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    credentials: "omit",
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

const store = browser.storage.local;
function persist() {
  // Pending logins wait here (with their passwords) only until they're
  // saved or dismissed.
  store.set({ pending: state.pending, recent: state.recent }).catch(() => {});
}

function badge() {
  const count = state.pending.length;
  browser.browserAction.setBadgeBackgroundColor({ color: "#f97316" }).catch(() => {});
  browser.browserAction.setBadgeText({ text: count ? String(count) : "" }).catch(() => {});
}
let flashTimer = 0;
function flash(text) {
  browser.browserAction.setBadgeBackgroundColor({ color: "#16a34a" }).catch(() => {});
  browser.browserAction.setBadgeText({ text }).catch(() => {});
  clearTimeout(flashTimer);
  flashTimer = setTimeout(badge, 2500);
}

const accountTitle = (a) => [a.label, a.login || a.email, a.site].filter(Boolean).join(" · ") || "Account";

async function buildMenus() {
  await browser.menus.removeAll();
  browser.menus.create({ id: "fn-root", title: L.root, contexts: ["editable"] });
  browser.menus.create({ id: "fn-generate", parentId: "fn-root", title: L.generate, contexts: ["editable"] });
  if (Bridge) {
    browser.menus.create({ id: "fn-newalias", parentId: "fn-root", title: L.newAlias, contexts: ["editable"] });
    browser.menus.create({ id: "fn-mailcode", parentId: "fn-root", title: L.mailCode, contexts: ["editable"] });
    browser.menus.create({ id: "fn-maillink", parentId: "fn-root", title: L.mailLink, contexts: ["editable"] });
  }
  state.aliases.slice(0, 8).forEach((a, i) => {
    browser.menus.create({ id: `fn-alias-${i}`, parentId: "fn-root", title: `${L.alias}: ${a.label ? `${a.label} · ` : ""}${a.address}`, contexts: ["editable"] });
  });
  state.totpKeys.slice(0, 8).forEach((k, i) => {
    browser.menus.create({ id: `fn-key-${i}`, parentId: "fn-root", title: `${L.key}: ${k.label}`, contexts: ["editable"] });
  });
  if (state.accounts.length > 0) {
    browser.menus.create({ id: "fn-sep", parentId: "fn-root", type: "separator", contexts: ["editable"] });
  }
  state.accounts.forEach((a, i) => {
    let parent = "fn-root";
    if (state.accounts.length > 1) {
      parent = `fn-account-${i}`;
      browser.menus.create({ id: parent, parentId: "fn-root", title: accountTitle(a), contexts: ["editable"] });
    }
    if ((a.login || a.email) && a.password) {
      browser.menus.create({ id: `fn-${i}-form`, parentId: parent, title: L.form, contexts: ["editable"] });
    }
    for (const field of ["login", "email", "password", "phone", "totp"]) {
      if (a[field]) {
        browser.menus.create({ id: `fn-${i}-${field}`, parentId: parent, title: L[field], contexts: ["editable"] });
      }
    }
  });
  browser.menus.create({ id: "fn-selectors", title: L.selectors, contexts: ["all"] });
}

async function refresh() {
  if (!Bridge) return state;
  try {
    const next = await call("/v1/state");
    state.online = true;
    state.capture = next.capture || state.capture;
    state.created = next.created || [];
    if (next.rev !== state.rev) {
      state.rev = next.rev;
      state.accounts = Array.isArray(next.accounts) ? next.accounts : state.accounts;
      state.aliases = Array.isArray(next.aliases) ? next.aliases : state.aliases;
      state.totpKeys = Array.isArray(next.totp_keys) ? next.totp_keys : state.totpKeys;
      buildMenus().catch(() => {});
    }
    // Logins that couldn't be saved while the app was unreachable.
    if (state.capture === "auto") {
      for (const item of state.pending.filter((p) => p.error)) {
        await save(item).catch(() => {});
      }
    }
  } catch (e) {
    state.online = false;
  }
  badge();
  return state;
}

function known(site, login, password) {
  return state.accounts.some(
    (a) => sameSite(a.site, site) && (!login || same(a.login, login) || same(a.email, login)) && a.password === password,
  );
}

async function save(item) {
  const result = await call("/v1/capture", { url: item.url, login: item.login, password: item.password, kind: item.kind });
  state.pending = state.pending.filter((p) => p.key !== item.key);
  if (result.status !== "unchanged") {
    state.recent = [{ id: result.id, site: result.site, login: result.login, status: result.status, at: Date.now() }]
      .concat(state.recent.filter((r) => r.id !== result.id))
      .slice(0, 8);
    flash("✓");
  }
  persist();
  await refresh();
  return result;
}

async function onCapture(message, sender) {
  if (state.capture === "off" || !message.password) return;
  const tabId = sender.tab ? sender.tab.id : -1;
  let login = (message.login || "").trim();
  if (!login) {
    const remembered = usernames.get(tabId);
    if (remembered && Date.now() - remembered.at < 15 * 60 * 1000 && sameSite(remembered.url, message.url)) {
      login = remembered.value;
    }
  }
  if (known(message.url, login, message.password)) return;
  const site = hostOf(message.url);
  const item = { key: `${site}\n${login.toLowerCase()}`, site, url: message.url, login, password: message.password, kind: message.kind || "login", at: Date.now() };
  // A retry after a typo replaces the earlier attempt.
  state.pending = state.pending.filter((p) => p.key !== item.key);
  if (state.capture === "auto" && Bridge) {
    try {
      await save(item);
      return;
    } catch (e) {
      item.error = String((e && e.message) || e);
    }
  }
  state.pending = [item].concat(state.pending).slice(0, 20);
  persist();
  badge();
}

browser.runtime.onMessage.addListener((message, sender) => {
  if (!message || typeof message.type !== "string") return undefined;
  switch (message.type) {
    case "freenut-pick-finished": {
      // Use the sender tab, never a tab id supplied by page content. A session
      // token prevents a late stop from cancelling a newer picking session.
      if (!sender.tab || typeof message.session !== "string") return Promise.resolve(false);
      const tabId = sender.tab.id;
      return browser.webNavigation.getAllFrames({ tabId }).then(frames => Promise.allSettled(
        (frames || []).slice(0, 64).map(f => browser.tabs.sendMessage(tabId,
          { type: "freenut-pick-stop", session: message.session }, { frameId: f.frameId }))
      )).then(() => true).catch(() => false);
    }
    case "freenut-username":
      if (sender.tab && message.value) usernames.set(sender.tab.id, { value: message.value, url: message.url, at: Date.now() });
      return undefined;
    case "freenut-capture":
      return onCapture(message, sender);
    case "freenut-state":
      return refresh().then(() => ({
        accounts: state.accounts,
        aliases: state.aliases,
        totpKeys: state.totpKeys,
        capture: state.capture,
        online: state.online,
        bridge: !!Bridge,
        created: state.created,
        pending: state.pending.map(({ password, ...rest }) => rest),
        recent: state.recent,
      }));
    case "freenut-save": {
      const item = state.pending.find((p) => p.key === message.key);
      return item ? save(item) : Promise.resolve(null);
    }
    case "freenut-dismiss":
      state.pending = state.pending.filter((p) => p.key !== message.key);
      persist();
      badge();
      return Promise.resolve(true);
    case "freenut-forget":
      return call("/v1/forget", { id: message.id }).then(() => {
        state.recent = state.recent.filter((r) => r.id !== message.id);
        persist();
        return refresh();
      });
    case "freenut-status":
      return call("/v1/status", { id: message.id, status: message.status }).then(() => refresh());
    case "freenut-new-alias":
      return call("/v1/alias/new", { kind: message.kind || "temp", service: message.service || "", label: message.label || "" }).then(async (alias) => {
        await refresh();
        return alias;
      });
    case "freenut-mail-code":
      return call("/v1/mail/code");
    default:
      return undefined;
  }
});

browser.menus.onClicked.addListener(async (info, tab) => {
  if (!tab) return;
  const frameId = info.frameId || 0;
  if (info.menuItemId === "fn-selectors") {
    try {
      await browser.tabs.sendMessage(tab.id, { type: "freenut-selectors" }, { frameId });
    } catch (e) {
      console.warn("FreeNut: selector panel is not available on this page", e);
    }
    return;
  }
  let mode = "field";
  let values;
  try {
    const id = String(info.menuItemId);
    if (id === "fn-generate") {
      const password = FreenutPassword.generate(16);
      mode = "newpass";
      values = { text: password };
      if (typeof navigator !== "undefined" && navigator.clipboard) navigator.clipboard.writeText(password).catch(() => {});
    } else if (id === "fn-newalias") {
      const alias = await call("/v1/alias/new", { kind: "temp" });
      values = { text: alias.address };
    } else if (id === "fn-mailcode" || id === "fn-maillink") {
      const mail = await call("/v1/mail/code");
      if (id === "fn-maillink") {
        if (mail.link) await browser.tabs.create({ url: mail.link });
        return;
      }
      if (!mail.code) return;
      mode = "totp";
      values = { text: mail.code };
    } else if (/^fn-alias-\d+$/.test(id)) {
      const alias = state.aliases[Number(id.split("-")[2])];
      if (!alias) return;
      values = { text: alias.address };
    } else if (/^fn-key-\d+$/.test(id)) {
      const key = state.totpKeys[Number(id.split("-")[2])];
      if (!key) return;
      mode = "totp";
      values = { text: await FreenutTotp.code(key.totp) };
    } else {
      const match = /^fn-(\d+)-(form|login|email|password|phone|totp)$/.exec(id);
      if (!match) return;
      const account = state.accounts[Number(match[1])];
      if (!account) return;
      const what = match[2];
      if (what === "form") {
        mode = "login";
        values = { login: account.login, email: account.email, password: account.password };
      } else if (what === "totp") {
        mode = "totp";
        values = { text: await FreenutTotp.code(account.totp) };
      } else {
        values = { text: account[what] };
      }
    }
    await FreenutFill.inject(tab.id, frameId, mode, values);
  } catch (e) {
    console.warn("FreeNut: could not fill", e);
  }
});

browser.tabs.onRemoved.addListener((tabId) => usernames.delete(tabId));

store
  .get(["pending", "recent"])
  .then((saved) => {
    state.pending = Array.isArray(saved.pending) ? saved.pending : [];
    state.recent = Array.isArray(saved.recent) ? saved.recent : [];
  })
  .catch(() => {})
  .finally(() => {
    buildMenus().catch(() => {});
    refresh();
    // Edits made in the app reach this browser within half a minute.
    setInterval(refresh, 20000);
  });
