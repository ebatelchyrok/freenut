// Notices sign-in and sign-up forms being sent and tells the FreeNut
// extension the login and password, so the app can keep them in Accounts.
// Runs in Firefox's isolated content-script world: it only listens, never
// changes the page, and the page can't see or call it.
(() => {
  if (typeof browser === "undefined" || !browser.runtime || window.__freenutCapture) return;
  window.__freenutCapture = true;

  const SKIP = /^(hidden|checkbox|radio|submit|button|file|image|reset|range|color|search|date|time|number)$/i;
  const SUBMIT_WORDS =
    /log\s*in|sign\s*(in|up)|register|create|continue|next|submit|join|enter|confirm|save|войти|вход|далее|продолж|регистр|создать|подтверд|сохран|отправ|iniciar|entrar|registr|connexion|anmelden|weiter|giriş|devam/i;

  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none";
  };
  const describe = (i) =>
    [i.name, i.id, i.placeholder, i.getAttribute("aria-label"), i.getAttribute("autocomplete")].join(" ");
  const isUserLike = (i) =>
    i.type === "email" ||
    i.autocomplete === "username" ||
    i.autocomplete === "email" ||
    /user|login|mail|phone|account|ident|name|логин|почт|телефон|имя/i.test(describe(i));

  function fields(scope) {
    return Array.from(scope.querySelectorAll("input")).filter(
      (i) => !i.disabled && !SKIP.test(i.type) && (i.type === "password" || visible(i)),
    );
  }

  function snapshot(scope) {
    const root = scope && scope.querySelectorAll ? scope : document;
    let inputs = fields(root);
    let passes = inputs.filter((i) => i.type === "password" && i.value);
    if (passes.length === 0 && root !== document) {
      inputs = fields(document);
      passes = inputs.filter((i) => i.type === "password" && i.value);
    }
    if (passes.length === 0) {
      // A first step that asks only for the login (Google, Microsoft...).
      const user = inputs.find((i) => i.type !== "password" && i.value && i.value.trim() && isUserLike(i));
      return user ? { step: "username", value: user.value.trim() } : null;
    }
    const first = passes[0];
    let kind = "login";
    let password = first.value;
    const fresh = passes.filter((i) => i.autocomplete === "new-password");
    if (passes.length >= 3) {
      kind = "change";
      password = passes[1].value;
    } else if (passes.length === 2) {
      if (passes[0].value === passes[1].value) kind = "signup";
      else {
        kind = "change";
        password = passes[1].value;
      }
    } else if (fresh.length > 0) {
      kind = "signup";
    }
    const before = (i) => i.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING;
    const form = first.form;
    const candidates = inputs.filter(
      (i) => i.type !== "password" && i.value && i.value.trim() && (!form || i.form === form) && before(i),
    );
    const user = candidates.filter(isUserLike).pop() || candidates.filter((i) => /^(text|email|tel|)$/i.test(i.type)).pop();
    return { step: "password", login: user ? user.value.trim() : "", password, kind };
  }

  let last = "";
  let lastAt = 0;
  function report(scope) {
    let snap;
    try {
      snap = snapshot(scope);
    } catch (e) {
      return;
    }
    if (!snap) return;
    const key = JSON.stringify(snap);
    if (key === last && Date.now() - lastAt < 4000) return;
    last = key;
    lastAt = Date.now();
    const message =
      snap.step === "username"
        ? { type: "freenut-username", url: location.href, value: snap.value }
        : { type: "freenut-capture", url: location.href, login: snap.login, password: snap.password, kind: snap.kind };
    browser.runtime.sendMessage(message).catch(() => {});
  }

  window.addEventListener("submit", (e) => report(e.target), true);
  window.addEventListener(
    "click",
    (e) => {
      const target = e.target && e.target.closest ? e.target.closest("button, input[type=submit], input[type=button], [role=button], a") : null;
      if (!target) return;
      const text = [target.textContent, target.value, target.getAttribute("aria-label"), target.id, target.name].join(" ");
      if (target.type !== "submit" && !SUBMIT_WORDS.test(text)) return;
      const form = target.form || target.closest("form");
      // Read the fields before the page's own handler clears them.
      report(form || document);
    },
    true,
  );
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement)) return;
      report(e.target.form || document);
    },
    true,
  );
})();
