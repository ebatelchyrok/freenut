// Builds the code injected into a tab (tabs.executeScript) to fill a form.
// It runs once per click in Firefox's isolated content-script world, so the
// page can't see or call it, and nothing stays in the page afterwards.
const FreenutFill = (() => {
  function pageFill(mode, v) {
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const s = getComputedStyle(el);
      return s.visibility !== "hidden" && s.display !== "none";
    };
    const describe = (i) =>
      [i.name, i.id, i.placeholder, i.getAttribute("aria-label"), i.getAttribute("autocomplete")].join(" ");
    const set = (el, value) => {
      if (!el || value === undefined || value === null || value === "") return false;
      el.focus();
      if (el.isContentEditable) {
        document.execCommand("selectAll", false);
        document.execCommand("insertText", false, value);
        return true;
      }
      el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    };
    const inputs = Array.from(document.querySelectorAll("input")).filter(
      (i) => visible(i) && !i.disabled && !i.readOnly && !/^(hidden|checkbox|radio|submit|button|file|image|reset|range|color)$/i.test(i.type),
    );
    const active = document.activeElement;
    const activeField =
      active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable) ? active : null;
    if (mode === "field") return set(activeField, v.text);
    if (mode === "newpass") {
      // A generated password goes into the new-password field and its
      // confirmation, never into a "current password" field.
      const passes = inputs.filter((i) => i.type === "password" && i.autocomplete !== "current-password");
      const scope = activeField && activeField.form ? passes.filter((i) => i.form === activeField.form) : passes;
      const targets = scope.length > 0 ? scope : activeField ? [activeField] : [];
      let filled = false;
      for (const target of targets.slice(0, 2)) filled = set(target, v.text) || filled;
      return filled;
    }
    if (mode === "totp") {
      const text = String(v.text || "");
      const boxes = inputs.filter((i) => i.maxLength === 1 && /^(text|tel|number|password)$/i.test(i.type));
      if (text.length >= 4 && boxes.length >= text.length) {
        text.split("").forEach((c, k) => set(boxes[k], c));
        return true;
      }
      const otp = inputs.find(
        (i) =>
          i.autocomplete === "one-time-code" ||
          (/otp|totp|2fa|mfa|code|token|pin|verif|одноразов|код/i.test(describe(i)) &&
            !/pass|mail|user|login|search|phone/i.test(i.type + " " + i.name)),
      );
      const target = activeField && activeField.type !== "password" ? activeField : otp || activeField;
      return set(target, text);
    }
    // mode === "login": the username field before the password, then the password.
    const pass = inputs.find((i) => i.type === "password");
    const isUser = (i) =>
      i !== pass &&
      /^(text|email|tel|)$/i.test(i.type) &&
      (i.type === "email" || /user|login|mail|phone|account|ident|name|логин|почт|телефон/i.test(describe(i)));
    const before = (i) => pass && i.compareDocumentPosition(pass) & Node.DOCUMENT_POSITION_FOLLOWING;
    let user = null;
    if (pass) {
      const form = pass.form;
      const same = inputs.filter((i) => (!form || i.form === form) && i !== pass);
      user =
        same.filter((i) => isUser(i) && before(i)).pop() ||
        same.filter((i) => /^(text|email|tel|)$/i.test(i.type) && before(i)).pop() ||
        null;
    } else {
      user = inputs.find(isUser) || null;
    }
    let done = false;
    if (user) done = set(user, v.login || v.email) || done;
    if (pass) done = set(pass, v.password) || done;
    if (!done && activeField) done = set(activeField, v.login || v.email);
    return done;
  }
  // Runs pageFill in a tab: Firefox takes the code as text, Chromium (MV3)
  // takes the function itself.
  const inject = async (tabId, frameId, mode, values) => {
    if (browser.tabs.executeScript) {
      return browser.tabs.executeScript(tabId, { frameId: frameId || 0, code: `(${pageFill.toString()})(${JSON.stringify(mode)}, ${JSON.stringify(values)});` });
    }
    const results = await browser.scripting.executeScript({
      target: { tabId, frameIds: [frameId || 0] },
      func: pageFill,
      args: [mode, values],
    });
    return [results && results[0] ? results[0].result : undefined];
  };
  return {
    code: (mode, values) => `(${pageFill.toString()})(${JSON.stringify(mode)}, ${JSON.stringify(values)});`,
    inject,
  };
})();
