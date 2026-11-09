// The selector helper: right-click an element (FreeNut → "Selectors for this
// element") or press "Pick element" in the popup, and get ranked, verified
// CSS / XPath selectors for it, plus one string with fallbacks for a FreeNut
// scenario step. Only runs when asked; never touches the page's own data.
(() => {
  if (typeof browser === "undefined" || !browser.runtime || window.__freenutPick) return;
  window.__freenutPick = true;
  const RU = (navigator.language || "").toLowerCase().startsWith("ru");
  const T = RU
    ? { title: "Селекторы элемента", copy: "Копировать", copied: "Скопировано", bundle: "Копировать для шага FreeNut (с запасными)", close: "Закрыть", none: "Не удалось подобрать надёжный селектор", hint: "Кликните элемент на странице или в любом iframe. Esc — отмена.", matches: "совпадений", frameOk: "Селектор включает путь к iframe.", frameCross: "iframe с другого домена: путь получен от родительской страницы, FreeNut сам переключится в контекст кадра.", frameBad: "Не удалось однозначно определить путь к этому iframe. Локальные селекторы ниже работают только внутри кадра.", localCopy: "Локально", noCss: "Нет проверенного CSS-селектора для шага." }
    : { title: "Element selectors", copy: "Copy", copied: "Copied", bundle: "Copy for a FreeNut step (with fallbacks)", close: "Close", none: "Couldn't build a reliable selector", hint: "Click an element on the page or in any iframe. Esc cancels.", matches: "matches", frameOk: "The selector includes the iframe path.", frameCross: "Cross-origin iframe: the path came from the parent page; FreeNut switches into the frame context automatically.", frameBad: "Couldn't build an unambiguous path to this iframe. The selectors below work only inside the frame.", localCopy: "Local", noCss: "No verified CSS selector for a step." };

  let lastTarget = null;
  document.addEventListener("contextmenu", (e) => { if (e.isTrusted) lastTarget = e.target; }, true);

  let host = null;
  const closePanel = () => { if (host) host.remove(); host = null; clearMark(); };
  let marked = [];
  const clearMark = () => { for (const [el, old] of marked) el.style.outline = old; marked = []; };
  const mark = (selector, type) => {
    clearMark();
    try {
      const hits = type === "xpath" ? FreenutSelectors.evalXp(selector) : document.querySelectorAll(selector);
      for (const el of Array.from(hits).slice(0, 5)) { marked.push([el, el.style.outline]); el.style.outline = "2px solid #f97316"; }
    } catch (e) {}
  };

  const copy = async (text, button) => {
    try { await navigator.clipboard.writeText(text); } catch (e) {
      const area = document.createElement("textarea"); area.value = text; document.body.append(area); area.select(); document.execCommand("copy"); area.remove();
    }
    const old = button.textContent; button.textContent = T.copied; setTimeout(() => (button.textContent = old), 1200);
  };

  let showSeq = 0;
  const show = async (el) => {
    closePanel();
    const seq = ++showSeq;
    const list = FreenutSelectors.candidates(el, { max: 8 });
    const frame = await FreenutSelectors.frameChainAsync();
    if (seq !== showSeq) return;
    closePanel();
    const chain = frame.ok ? frame.chain : [];
    host = document.createElement("div");
    host.setAttribute("data-freenut-selector-panel", "");
    host.style.cssText = "all:initial;position:fixed;right:12px;bottom:12px;z-index:2147483647";
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = ".p{font:12px/1.4 system-ui,sans-serif;background:#18181b;color:#fafafa;border:1px solid #3f3f46;border-radius:10px;width:420px;max-width:calc(100vw - 24px);box-sizing:border-box;max-height:60vh;overflow:auto;padding:10px;box-shadow:0 8px 30px rgba(0,0,0,.4)}.h{display:flex;align-items:center;gap:8px;font-weight:600;margin-bottom:6px}.h span{flex:1}.r{display:flex;align-items:center;gap:6px;padding:3px 0;border-top:1px solid #27272a}.k{flex:none;font-size:10px;padding:1px 5px;border-radius:4px;background:#f97316;color:#fff;text-transform:uppercase}.k.x{background:#2563eb}.s{flex:1;min-width:0;font:11px ui-monospace,Consolas,monospace;word-break:break-all;cursor:pointer}.n{flex:none;color:#a1a1aa;font-size:10px}button{border:1px solid #3f3f46;background:#27272a;color:#fafafa;border-radius:6px;padding:2px 8px;font:inherit;cursor:pointer}button:hover{border-color:#f97316}.b{width:100%;margin-top:8px;padding:5px;background:#f97316;border-color:#f97316}";
    const panel = document.createElement("div"); panel.className = "p";
    const head = document.createElement("div"); head.className = "h";
    const title = document.createElement("span"); title.textContent = `${T.title} · <${el.tagName.toLowerCase()}>`;
    const x = document.createElement("button"); x.textContent = "✕"; x.title = T.close; x.addEventListener("click", closePanel);
    head.append(title, x); panel.append(head);
    if (!frame.ok || chain.length) {
      const notice = document.createElement("div"); notice.textContent = frame.ok ? (frame.crossOrigin ? T.frameCross : T.frameOk) : T.frameBad;
      notice.style.cssText = "color:#fbbf24;margin:6px 0;white-space:normal"; panel.append(notice);
      if (frame.ok && chain.length) {
        const path = document.createElement("div"); path.textContent = chain.join(" >>> ");
        path.style.cssText = "color:#a1a1aa;font:11px/1.4 ui-monospace,Consolas,monospace;overflow-wrap:anywhere;margin-bottom:6px";
        panel.append(path);
      }
    }
    if (!list.length) { const none = document.createElement("div"); none.textContent = T.none; panel.append(none); }
    for (const c of list) {
      const row = document.createElement("div"); row.className = "r";
      const kind = document.createElement("span"); kind.className = c.type === "xpath" ? "k x" : "k"; kind.textContent = c.type;
      const sel = document.createElement("span"); sel.className = "s"; sel.textContent = c.selector; sel.title = `${c.note} · ${c.score}`;
      sel.addEventListener("mouseenter", () => mark(c.selector, c.type)); sel.addEventListener("mouseleave", clearMark);
      const score = document.createElement("span"); score.className = "n"; score.textContent = c.score;
      const b = document.createElement("button"); b.textContent = frame.ok ? T.copy : T.localCopy; b.addEventListener("click", () => copy(FreenutSelectors.inFrame(c.selector, chain), b));
      row.append(kind, sel, score, b); panel.append(row);
    }
    if (list.length) {
      const bundle = frame.ok ? FreenutSelectors.frameBundle(list, chain) : null;
      if (bundle) {
        const b = document.createElement("button"); b.className = "b"; b.textContent = T.bundle; b.addEventListener("click", () => copy(bundle, b));
        panel.append(b);
      } else if (frame.ok) {
        const notice = document.createElement("div"); notice.textContent = T.noCss; panel.append(notice);
      }
    }
    root.append(style, panel);
    // When permitted, show the panel outside the iframe so it is not clipped.
    let parent = document.documentElement;
    try { if (frame.ok && chain.length && window.top.document.documentElement) parent = window.top.document.documentElement; } catch (_) {}
    parent.append(host);
  };

  // Hover-and-click mode, started from the popup.
  let picking = null;
  const stopPicking = () => {
    if (!picking) return;
    clearTimeout(picking.timer);
    for (const [type, fn] of picking.handlers) document.removeEventListener(type, fn, true);
    picking.box.remove(); picking = null;
  };
  const startPicking = (session) => {
    stopPicking(); closePanel();
    const box = document.createElement("div");
    box.setAttribute("data-freenut-picker", "");
    box.style.cssText = "position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #f97316;background:rgba(249,115,22,.15);border-radius:3px";
    const banner = document.createElement("div");
    banner.textContent = T.hint;
    banner.style.cssText = "position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#f97316;color:#fff;font:600 13px system-ui,sans-serif;padding:6px 16px;border-radius:999px;pointer-events:none";
    box.append(banner);
    document.documentElement.append(box);
    const move = (e) => {
      const el = e.target; if (!el || el.nodeType !== 1 || el === box) return;
      const r = el.getBoundingClientRect();
      Object.assign(box.style, { left: r.left - 2 + "px", top: r.top - 2 + "px", width: r.width + 4 + "px", height: r.height + 4 + "px" });
    };
    const swallow = (e) => { if (e.isTrusted) { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); } };
    const finish = () => {
      stopPicking();
      Promise.resolve(browser.runtime.sendMessage({ type: "freenut-pick-finished", session })).catch(() => {});
    };
    const click = (e) => { if (!e.isTrusted) return; swallow(e); const el = e.target; finish(); if (el && el.nodeType === 1) show(el); };
    const key = (e) => { if (e.isTrusted && e.key === "Escape") { swallow(e); finish(); } };
    const handlers = [["mousemove", move], ["click", click], ["keydown", key]].concat(["mousedown", "mouseup", "pointerdown", "pointerup", "auxclick", "dblclick"].map((t) => [t, swallow]));
    for (const [type, fn] of handlers) document.addEventListener(type, fn, true);
    picking = { handlers, box, session, timer: setTimeout(stopPicking, 60000) };
  };

  browser.runtime.onMessage.addListener((message) => {
    if (!message || typeof message.type !== "string") return undefined;
    if (message.type === "freenut-selectors") { if (lastTarget && lastTarget.nodeType === 1) show(lastTarget); return Promise.resolve(true); }
    if (message.type === "freenut-pick-start" && typeof message.session === "string") { startPicking(message.session); return Promise.resolve(true); }
    if (message.type === "freenut-pick-stop") { if (picking && picking.session === message.session) stopPicking(); return Promise.resolve(true); }
    return undefined;
  });
})();
