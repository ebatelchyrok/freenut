// FreeNut selector lab: ranked, verified CSS / XPath selectors for an element.
// Every candidate is checked against the live page: it must find exactly this
// element. Order of preference: stable ids, test attributes, visible text and
// labels, anchors on a stable ancestor, and positions only as a last resort.
// Used by the in-app element picker and by the browser extension.
const FreenutSelectors = (() => {
  const norm = (t) => String(t == null ? "" : t).replace(/\s+/g, " ").trim();
  const cssEsc = (v) => (window.CSS && CSS.escape ? CSS.escape(v) : String(v).replace(/[^a-zA-Z0-9_-]/g, (c) => "\\" + c));
  const cssQuote = (v) => '"' + String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  const xq = (s) => {
    s = String(s);
    if (!s.includes('"')) return '"' + s + '"';
    if (!s.includes("'")) return "'" + s + "'";
    return "concat(" + s.split('"').map((p) => '"' + p + '"').join(", '\"', ") + ")";
  };
  // Machine-made values (react ids, hashes, long digit runs) change between visits.
  const volatile = (v) =>
    !v ||
    v.length > 64 ||
    /\d{4,}/.test(v) ||
    /[0-9a-f]{8,}/i.test(v) ||
    /^:/.test(v) ||
    /^(ember|react|mui|radix|headlessui|rc-|ant-|__)/i.test(v) ||
    /(^|[-_])[a-z]{0,3}[0-9][a-z0-9]{5,}$/i.test(v);
  const stableId = (id) => !!id && !volatile(id);
  const stableClass = (c) => !!c && c.length <= 40 && !volatile(c) && !/^(css|sc|jsx|svelte|astro|_|js)-?[a-z0-9]*$/i.test(c) && !/^[a-z]{1,2}[A-Za-z0-9]{5,}$/.test(c) && !/--[a-z0-9]{4,}$/i.test(c) && !/^(active|open|show|hidden|selected|focus|hover|disabled|loading|is-|has-)/.test(c);
  const ATTRS = [
    ["data-testid", 95], ["data-test-id", 95], ["data-test", 94], ["data-qa", 94], ["data-cy", 94], ["data-automation-id", 93], ["data-id", 80],
    ["name", 86], ["aria-label", 82], ["placeholder", 76], ["title", 72], ["alt", 70], ["value", 60], ["role", 40], ["type", 30],
  ];

  const countCss = (sel) => { try { return document.querySelectorAll(sel); } catch (e) { return []; } };
  const evalXp = (xp) => {
    try {
      const snap = document.evaluate(xp, document, null, 7, null);
      const out = [];
      for (let i = 0; i < snap.snapshotLength && i < 3; i++) out.push(snap.snapshotItem(i));
      return out;
    } catch (e) { return []; }
  };
  const find = (kind, sel) => (kind === "xpath" ? evalXp(sel) : countCss(sel));
  const is = (kind, sel, el) => { const hits = find(kind, sel); return hits.length === 1 && hits[0] === el; };

  const tagOf = (el) => el.tagName.toLowerCase();
  const textOf = (el) => norm(el.innerText || el.textContent || "");
  const ownText = (el) => norm(Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join(" "));
  const isField = (el) => /^(input|textarea|select)$/.test(tagOf(el));

  const labelOf = (el) => {
    if (!isField(el)) return "";
    if (el.labels && el.labels.length) return norm(el.labels[0].innerText);
    const wrap = el.closest && el.closest("label");
    if (wrap) return norm(wrap.innerText);
    const by = el.getAttribute("aria-labelledby");
    if (by) { const n = document.getElementById(by.split(/\s+/)[0]); if (n) return norm(n.innerText); }
    return "";
  };

  // A stable ancestor to hang a path on: id, test attribute, or a form/landmark name.
  const anchorOf = (el) => {
    for (let n = el.parentElement; n && n !== document.documentElement; n = n.parentElement) {
      if (stableId(n.id)) return { node: n, css: "#" + cssEsc(n.id), xp: "//*[@id=" + xq(n.id) + "]", base: 70 };
      for (const [a] of ATTRS.slice(0, 5)) {
        const v = n.getAttribute(a);
        if (v && !volatile(v)) return { node: n, css: "[" + a + "=" + cssQuote(v) + "]", xp: "//*[@" + a + "=" + xq(v) + "]", base: 68 };
      }
      if (n.tagName === "FORM" && n.getAttribute("name") && !volatile(n.getAttribute("name"))) {
        return { node: n, css: "form[name=" + cssQuote(n.getAttribute("name")) + "]", xp: "//form[@name=" + xq(n.getAttribute("name")) + "]", base: 66 };
      }
    }
    return null;
  };

  const siblingIndex = (node, sameTag) => {
    const parent = node.parentElement;
    if (!parent) return 1;
    const peers = Array.prototype.filter.call(parent.children, (c) => (sameTag ? c.tagName === node.tagName : true));
    return peers.indexOf(node) + 1;
  };
  const sameTagCount = (node) => (node.parentElement ? Array.prototype.filter.call(node.parentElement.children, (c) => c.tagName === node.tagName).length : 1);

  const cssPath = (el, root) => {
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && n !== root; n = n.parentElement) {
      let part = tagOf(n);
      if (n !== el && stableId(n.id)) { parts.unshift("#" + cssEsc(n.id)); break; }
      if (sameTagCount(n) > 1) part += ":nth-of-type(" + siblingIndex(n, true) + ")";
      parts.unshift(part);
      if (n === document.body) break;
      if (parts.length > 1 && is("css", parts.join(" > "), el)) break;
    }
    return parts.join(" > ");
  };
  const xpathPath = (el) => {
    const parts = [];
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const t = tagOf(n);
      parts.unshift(sameTagCount(n) > 1 ? t + "[" + siblingIndex(n, true) + "]" : t);
      if (n === document.documentElement) break;
    }
    return "/" + parts.join("/");
  };

  const candidates = (el, options) => {
    const max = (options && options.max) || 8;
    if (!el || el.nodeType !== 1) return [];
    const tag = tagOf(el);
    const out = [];
    const seen = new Set();
    const push = (kind, selector, base, note) => {
      if (!selector) return;
      const key = kind + "\n" + selector;
      if (seen.has(key)) return;
      seen.add(key);
      if (!is(kind, selector, el)) return;
      const indexes = (selector.match(/nth-of-type|\[\d+\]/g) || []).length;
      const score = Math.max(1, Math.round(base - Math.min(18, selector.length / 12) - indexes * 7));
      out.push({ type: kind, selector, score, note: note || "" });
    };

    // --- CSS
    if (stableId(el.id)) push("css", "#" + cssEsc(el.id), 100, "id");
    for (const [a, base] of ATTRS) {
      const v = el.getAttribute(a);
      if (!v || v.length > 80 || volatile(v)) continue;
      const sel = tag + "[" + a + "=" + cssQuote(v) + "]";
      push("css", sel, base, a);
      if (a === "name" || a === "type") continue;
      const type = el.getAttribute("type");
      if (type && a !== "role") push("css", tag + "[type=" + cssQuote(type) + "][" + a + "=" + cssQuote(v) + "]", base - 2, a);
    }
    if (tag === "a") {
      const href = el.getAttribute("href");
      if (href && href.length < 150 && !/^javascript:/i.test(href) && !volatile(href.replace(/[\/._?=&-]/g, ""))) push("css", "a[href=" + cssQuote(href) + "]", 78, "href");
    }
    const classes = Array.from(el.classList).filter(stableClass).slice(0, 3);
    if (classes.length) {
      push("css", tag + "." + classes.map(cssEsc).join("."), 55, "class");
      push("css", "." + classes.map(cssEsc).join("."), 52, "class");
    }
    const anchor = anchorOf(el);
    if (anchor) {
      const rel = cssPath(el, anchor.node);
      if (rel) push("css", anchor.css + " " + rel.split(" > ").join(" > "), anchor.base - 4, "anchor");
      push("css", anchor.css + " " + tag, anchor.base - 8, "anchor");
      const type = el.getAttribute("type");
      if (type) push("css", anchor.css + " " + tag + "[type=" + cssQuote(type) + "]", anchor.base - 6, "anchor");
    }
    push("css", cssPath(el, document.documentElement), 28, "path");

    // --- XPath
    if (stableId(el.id)) { push("xpath", "//" + tag + "[@id=" + xq(el.id) + "]", 98, "id"); }
    for (const [a, base] of ATTRS) {
      const v = el.getAttribute(a);
      if (!v || v.length > 80 || volatile(v)) continue;
      if (a === "type" || a === "role") continue;
      push("xpath", "//" + tag + "[@" + a + "=" + xq(v) + "]", base - 2, a);
    }
    const text = textOf(el);
    const own = ownText(el);
    if (!isField(el) && text && text.length >= 3 && text.length <= 60) {
      push("xpath", "//" + tag + "[normalize-space(.)=" + xq(text) + "]", 90, "text");
      if (own && own !== text) push("xpath", "//" + tag + "[normalize-space(text())=" + xq(own) + "]", 88, "text");
      push("xpath", "//" + tag + "[contains(normalize-space(.)," + xq(text.slice(0, 40)) + ")]", 80, "text");
      push("xpath", "//*[self::a or self::button or @role='button'][normalize-space(.)=" + xq(text) + "]", 84, "text");
    }
    if (tag === "input" && /^(submit|button|reset)$/.test(el.type) && el.value) push("xpath", "//input[@value=" + xq(el.value) + "]", 85, "value");
    const label = labelOf(el);
    if (label) {
      const l = label.slice(0, 50);
      push("xpath", "//label[normalize-space(.)=" + xq(label) + "]//" + tag, 86, "label");
      push("xpath", "//label[contains(normalize-space(.)," + xq(l) + ")]//" + tag, 82, "label");
      push("xpath", "//" + tag + "[@id=//label[contains(normalize-space(.)," + xq(l) + ")]/@for]", 87, "label");
      const type = el.getAttribute("type");
      push("xpath", "//label[contains(normalize-space(.)," + xq(l) + ")]/following::" + tag + (type ? "[@type=" + xq(type) + "]" : "") + "[1]", 72, "label");
    }
    if (isField(el) && el.getAttribute("placeholder")) push("xpath", "//" + tag + "[contains(@placeholder," + xq(el.getAttribute("placeholder").slice(0, 40)) + ")]", 78, "placeholder");
    if (anchor) {
      push("xpath", anchor.xp + "//" + tag, anchor.base - 6, "anchor");
      const type = el.getAttribute("type");
      if (type) push("xpath", anchor.xp + "//" + tag + "[@type=" + xq(type) + "]", anchor.base - 2, "anchor");
      if (text && text.length >= 3 && text.length <= 40 && !isField(el)) push("xpath", anchor.xp + "//" + tag + "[normalize-space(.)=" + xq(text) + "]", anchor.base + 8, "anchor");
    }
    // Next to a visible caption ("Password" -> the input after it).
    if (isField(el) && !label) {
      const prev = el.previousElementSibling;
      const cap = prev ? norm(prev.innerText) : "";
      if (cap && cap.length <= 40) push("xpath", "//*[normalize-space(text())=" + xq(cap) + "]/following::" + tag + "[1]", 60, "caption");
    }
    // Positional fallbacks.
    const type = el.getAttribute("type");
    const same = Array.from(document.querySelectorAll(tag + (type ? "[type=" + cssQuote(type) + "]" : "")));
    const at = same.indexOf(el);
    if (at >= 0 && same.length < 40) push("xpath", "(//" + tag + (type ? "[@type=" + xq(type) + "]" : "") + ")[" + (at + 1) + "]", 36, "position");
    push("xpath", xpathPath(el), 18, "path");

    out.sort((a, b) => b.score - a.score);
    // Keep the best of each kind visible, then the next best overall.
    const picked = [];
    for (const kind of ["css", "xpath"]) { const first = out.find((c) => c.type === kind); if (first) picked.push(first); }
    for (const c of out) { if (picked.length >= max) break; if (!picked.includes(c)) picked.push(c); }
    return picked.sort((a, b) => b.score - a.score);
  };

  // "primary || css=… || xpath=…": what a step stores so it can heal itself.
  const bundle = (list, primary) => {
    const first = primary || list[0];
    if (!first) return { selector: "", type: "css" };
    // Alternatives that fail for different reasons: another kind, another idea.
    const rest = [];
    const notes = new Set([first.note]);
    for (const c of list) {
      if (rest.length >= 3 || c === first) continue;
      if (c.type !== first.type && !rest.some((r) => r.type === c.type)) { rest.push(c); notes.add(c.note); }
    }
    for (const c of list) {
      if (rest.length >= 3 || c === first || rest.includes(c)) continue;
      if (!notes.has(c.note) && c.note !== "position" && c.note !== "path") { rest.push(c); notes.add(c.note); }
    }
    return {
      selector: [first.selector].concat(rest.map((c) => c.type + "=" + c.selector)).join(" || "),
      type: first.type,
    };
  };

  // Derive a verified CSS path for each same-origin ancestor frame. Never use
  // frame src: URLs can contain tokens, and the executor needs a stable element.
  // Verified CSS selector for `frame` inside its own document, or null.
  const frameSelector = (frame) => {
    const doc = frame && frame.ownerDocument;
    if (!doc) return null;
    const uniqueFrame = (s) => { try { const found = doc.querySelectorAll(s); return found.length === 1 && found[0] === frame; } catch (_) { return false; } };
    const tag = frame.tagName.toLowerCase();
    if (tag !== "iframe" && tag !== "frame") return null;
    const options = [];
    if (stableId(frame.id)) options.push("#" + cssEsc(frame.id));
    for (const attr of ["data-testid", "data-test", "data-qa", "name", "title", "aria-label"]) {
      const value = frame.getAttribute(attr);
      if (value && !volatile(value)) options.push(tag + "[" + attr + "=" + cssQuote(value) + "]");
    }
    let selector = options.find(uniqueFrame);
    if (selector) return selector;
    const parts = [];
    for (let node = frame; node && node.nodeType === 1; node = node.parentElement) {
      let part = node.tagName.toLowerCase();
      if (node !== frame && stableId(node.id)) { parts.unshift("#" + cssEsc(node.id)); break; }
      const parent = node.parentElement;
      if (parent) {
        const peers = Array.from(parent.children).filter((x) => x.tagName === node.tagName);
        if (peers.length > 1) part += ":nth-of-type(" + (peers.indexOf(node) + 1) + ")";
      }
      parts.unshift(part);
      if (uniqueFrame(parts.join(" > "))) break;
    }
    selector = parts.join(" > ");
    return uniqueFrame(selector) ? selector : null;
  };

  const frameChain = () => {
    const chain = [];
    let view = window;
    try {
      while (view !== view.top) {
        if (chain.length >= 16) return { ok: false, reason: "depth" };
        const frame = view.frameElement;
        if (!frame || !frame.ownerDocument || frame.contentDocument !== view.document) return { ok: false, reason: "inaccessible" };
        const doc = frame.ownerDocument;
        const uniqueFrame = (s) => { try { const found = doc.querySelectorAll(s); return found.length === 1 && found[0] === frame; } catch (_) { return false; } };
        const tag = frame.tagName.toLowerCase();
        if (tag !== "iframe" && tag !== "frame") return { ok: false, reason: "inaccessible" };
        const options = [];
        if (stableId(frame.id)) options.push("#" + cssEsc(frame.id));
        for (const attr of ["data-testid", "data-test", "data-qa", "name", "title"]) {
          const value = frame.getAttribute(attr);
          if (value && !volatile(value)) options.push(tag + "[" + attr + "=" + cssQuote(value) + "]");
        }
        let selector = options.find(uniqueFrame);
        if (!selector) {
          const parts = [];
          for (let node = frame; node && node.nodeType === 1; node = node.parentElement) {
            let part = node.tagName.toLowerCase();
            if (node !== frame && stableId(node.id)) { parts.unshift("#" + cssEsc(node.id)); break; }
            const parent = node.parentElement;
            if (parent) {
              const peers = Array.from(parent.children).filter((x) => x.tagName === node.tagName);
              if (peers.length > 1) part += ":nth-of-type(" + (peers.indexOf(node) + 1) + ")";
            }
            parts.unshift(part);
            if (uniqueFrame(parts.join(" > "))) break;
          }
          selector = parts.join(" > ");
          if (!uniqueFrame(selector)) return { ok: false, reason: "selector" };
        }
        chain.unshift(selector);
        view = doc.defaultView;
        if (!view) return { ok: false, reason: "inaccessible" };
      }
      return { ok: true, chain };
    } catch (_) {
      return { ok: false, reason: "inaccessible" };
    }
  };

  // Each alternative must include the complete frame path, because FreeNut
  // evaluates fallbacks independently. Preserve their explicit selector types.
  const inFrame = (value, chain) => chain.length ? chain.join(" >>> ") + " >>> " + value : value;
  const frameBundle = (list, chain) => {
    const css = list.find((c) => c.type === "css");
    if (!css) return null; // Steps default to CSS; do not silently return XPath.
    const result = bundle(list, css);
    const parts = result.selector.split(/\s*\|\|\s*/);
    return parts.map((part, index) => {
      if (!index) return inFrame(part, chain);
      const match = /^(css|xpath|text)=([\s\S]*)$/i.exec(part);
      return match ? match[1] + "=" + inFrame(match[2], chain) : inFrame(part, chain);
    }).join(" || ");
  };

  // Cross-origin frames: the parent document cannot be read from here, so ask
  // the FreeNut content script in the parent window (it runs in every frame)
  // which of its iframes we are. Each level answers with its own chain, so
  // mixed same-/cross-origin nesting works. The FreeNut executor switches to
  // the frame's own browsing context for the cross-origin part.
  const PROBE = "freenut-frame-probe";
  const REPLY = "freenut-frame-reply";
  const frameChainAsync = (timeout = 4000) => {
    const sync = frameChain();
    if (sync.ok || window === window.top) return Promise.resolve(sync);
    return new Promise((resolve) => {
      const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
      let timer = null;
      const onReply = (e) => {
        const d = e.data;
        if (e.source !== window.parent || !d || d.freenut !== REPLY || d.nonce !== nonce) return;
        const ok = Array.isArray(d.chain) && d.chain.length && d.chain.every((s) => typeof s === "string" && s);
        done(ok ? { ok: true, chain: d.chain.slice(), crossOrigin: true } : { ok: false, reason: "selector" });
      };
      const done = (value) => { window.removeEventListener("message", onReply); clearTimeout(timer); resolve(value); };
      timer = setTimeout(() => done({ ok: false, reason: sync.reason || "inaccessible" }), timeout);
      window.addEventListener("message", onReply);
      try { window.parent.postMessage({ freenut: PROBE, nonce, timeout }, "*"); } catch (_) { done(sync); }
    });
  };
  if (!window.__freenutFrameProbe) {
    window.__freenutFrameProbe = true;
    window.addEventListener("message", (e) => {
      const d = e.data;
      if (!d || d.freenut !== PROBE || typeof d.nonce !== "string" || !e.source) return;
      let frame = null;
      try { frame = Array.from(document.querySelectorAll("iframe,frame")).find((f) => f.contentWindow === e.source) || null; } catch (_) {}
      if (!frame) return;
      const reply = (chain) => { try { e.source.postMessage({ freenut: REPLY, nonce: d.nonce, chain }, "*"); } catch (_) {} };
      const own = frameSelector(frame);
      if (!own) { reply(null); return; }
      const budget = Math.max(500, (Number(d.timeout) || 4000) - 500);
      frameChainAsync(budget).then((up) => reply(up.ok ? up.chain.concat(own) : null), () => reply(null));
    });
  }

  return { candidates, bundle, evalXp, is, labelOf, textOf, frameChain, frameChainAsync, frameSelector, inFrame, frameBundle };
})();
