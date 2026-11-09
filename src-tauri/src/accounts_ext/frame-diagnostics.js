// On-demand, bounded DOM outline for this document only. Runs in the extension
// content-script world. Never reads current form values, cookies or storage.
(() => {
  if (typeof browser === "undefined" || !browser.runtime || window.__freenutFrameDiagnostics) return;
  window.__freenutFrameDiagnostics = true;
  const MAX_NODES = 1200, MAX_CHARS = 24000, MAX_DEPTH = 32;
  const attrs = ["id", "class", "name", "type", "role", "aria-label", "placeholder", "data-testid", "data-test", "data-qa"];
  const excluded = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "SELECT", "OPTION"]);
  const clip = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
  function capture() {
    const lines = [];
    let count = 0, chars = 0, truncated = false;
    const append = (s) => {
      if (chars + s.length + 1 > MAX_CHARS) { truncated = true; return false; }
      chars += s.length + 1; lines.push(s); return true;
    };
    // Sibling-linked DFS: the stack grows with depth, not document width.
    // Open shadow roots are reported separately; closed roots remain invisible.
    const stack = [{ node: document.documentElement, depth: 0 }];
    while (stack.length && count < MAX_NODES && chars < MAX_CHARS) {
      const { node, depth } = stack.pop();
      if (!node) continue;
      count++;
      if (node.nextSibling) stack.push({ node: node.nextSibling, depth });
      let descend = depth < MAX_DEPTH;
      if (node.nodeType === Node.ELEMENT_NODE) {
        const tag = node.tagName.toLowerCase();
        const sensitive = node.isContentEditable || node.hasAttribute("contenteditable");
        const omit = excluded.has(node.tagName) || sensitive;
        let line = `${"  ".repeat(depth)}<${tag}`;
        for (const attr of attrs) {
          const value = node.getAttribute(attr);
          if (value) line += ` ${attr}=${JSON.stringify(clip(value, 120))}`;
        }
        line += omit ? "> [contents omitted]" : ">";
        if (!append(line)) break;
        if (omit) descend = false;
      } else if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
        if (!append(`${"  ".repeat(depth)}<#shadow-root mode=open>`)) break;
      } else if (node.nodeType === Node.TEXT_NODE) {
        const value = clip(node.nodeValue, 160);
        if (value && !append(`${"  ".repeat(depth)}${value}`)) break;
        descend = false;
      } else descend = false;
      if (descend) {
        if (node.firstChild) stack.push({ node: node.firstChild, depth: depth + 1 });
        if (node.nodeType === Node.ELEMENT_NODE && node.shadowRoot)
          stack.push({ node: node.shadowRoot, depth: depth + 1 });
      } else if (depth >= MAX_DEPTH && (node.firstChild || node.shadowRoot)) truncated = true;
    }
    if (stack.length) truncated = true;
    return { href: location.href, outline: lines.join("\n"), nodes: count, truncated };
  }
  function checkSelector(check) {
    if (!check || !check.selector) return null;
    const selector = String(check.selector);
    if (selector.length > 1024 || !["css", "xpath"].includes(check.type)) return { error: "invalid selector request" };
    try {
      let count, at;
      if (check.type === "xpath") {
        const snap = document.evaluate(selector, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
        count = snap.snapshotLength; at = i => snap.snapshotItem(i);
      } else {
        const nodes = document.querySelectorAll(selector);
        count = nodes.length; at = i => nodes[i];
      }
      let visible = 0;
      const inspected = Math.min(count, 200);
      for (let i = 0; i < inspected; i++) {
        const node = at(i);
        if (!node || node.nodeType !== Node.ELEMENT_NODE) continue;
        const r = node.getBoundingClientRect(), style = getComputedStyle(node);
        if (r.width > 0 && r.height > 0 && style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0) visible++;
      }
      return { count, visible, inspected };
    } catch (e) { return { error: "invalid or unsupported selector" }; }
  }
  browser.runtime.onMessage.addListener((message) => {
    if (!message || message.type !== "freenut-frame-diagnostic") return undefined;
    return Promise.resolve({ ...capture(), selectorCheck: checkSelector(message.check) });
  });
})();
