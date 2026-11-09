// One code base for Firefox (browser.*, MV2) and Chromium (chrome.*, MV3):
// on Chromium this builds the `browser` object the other files use.
(() => {
  const c = globalThis.chrome;
  // Recent Chromium exposes a `browser` alias too, but its message listener
  // contract may still require sendResponse/return true. Preserve Firefox
  // native promises; wrap Chromium even when that alias exists.
  if (globalThis.browser && globalThis.browser.runtime &&
      (!c || !c.runtime || typeof globalThis.browser.runtime.getBrowserInfo === "function")) return;
  if (!c || !c.runtime) return;
  const wrapListener = (fn) => (message, sender, sendResponse) => {
    let result;
    try {
      result = fn(message, sender);
    } catch (e) {
      sendResponse({ __freenutError: String((e && e.message) || e) });
      return false;
    }
    if (result && typeof result.then === "function") {
      result.then(
        (value) => sendResponse(value === undefined ? null : value),
        (e) => sendResponse({ __freenutError: String((e && e.message) || e) }),
      );
      return true;
    }
    return false;
  };
  const unwrap = (value) => {
    if (value && typeof value === "object" && value.__freenutError) throw new Error(value.__freenutError);
    return value;
  };
  const runtime = {
    id: c.runtime.id,
    getURL: (p) => c.runtime.getURL(p),
    sendMessage: (message) => c.runtime.sendMessage(message).then(unwrap),
    onMessage: {
      addListener: (fn) => c.runtime.onMessage.addListener(wrapListener(fn)),
    },
  };
  const tabs = Object.assign({}, c.tabs, {
    query: (q) => c.tabs.query(q),
    create: (o) => c.tabs.create(o),
    sendMessage: (id, message, options) => c.tabs.sendMessage(id, message, options).then(unwrap),
    onRemoved: c.tabs.onRemoved,
  });
  delete tabs.executeScript;
  globalThis.browser = {
    runtime,
    tabs,
    storage: c.storage,
    i18n: c.i18n,
    menus: c.contextMenus,
    browserAction: c.action,
    windows: c.windows,
    scripting: c.scripting,
    webNavigation: c.webNavigation,
    proxy: undefined,
  };
})();
