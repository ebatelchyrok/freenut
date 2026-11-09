const RU = (navigator.language || "").toLowerCase().startsWith("ru");
const T = RU
  ? {
      login: "Логин", email: "E-mail", password: "Пароль", phone: "Телефон", totp: "2FA", copy: "Копировать", copied: "Скопировано",
      fill: "Заполнить вход", fillTotp: "Вставить 2FA", here: "для этого сайта", search: "Поиск", failed: "Не удалось заполнить эту страницу", show: "Показать",
      empty: "К этому профилю пока не привязаны аккаунты. Войдите на сайт — FreeNut сохранит логин сам, или добавьте аккаунты в FreeNut → Аккаунты.",
      emptyOff: "К этому профилю не привязаны аккаунты. Добавьте их в FreeNut → Аккаунты.",
      pending: "Сохранить в FreeNut?", save: "Сохранить", dismiss: "Не нужно", noLogin: "без логина",
      recent: "Сохранено в FreeNut", created: "новый аккаунт", updated: "пароль обновлён", undo: "Отменить",
      offline: "FreeNut не отвечает — входы сохранятся, когда приложение будет доступно.",
      status: "Статус", statuses: { "": "—", new: "Новый", active: "Активен", warming: "Прогрев", check: "Проверка", banned: "Бан" },
      generator: "Генератор паролей", generate: "Новый", insert: "Вставить на страницу", symbols: "Символы",
      aliases: "Почтовые алиасы", newAlias: "Новый временный e-mail", mailCode: "Код из последнего письма", noCode: "Новых кодов нет", keys: "Ключи 2FA профиля", pick: "Выбрать элемент → селекторы", insertShort: "Вставить", openLink: "Открыть ссылку",
    }
  : {
      login: "Login", email: "E-mail", password: "Password", phone: "Phone", totp: "2FA", copy: "Copy", copied: "Copied",
      fill: "Fill sign-in", fillTotp: "Insert 2FA", here: "for this site", search: "Search", failed: "Couldn't fill this page", show: "Show",
      empty: "No accounts are linked to this profile yet. Sign in to a site and FreeNut keeps the login, or add accounts in FreeNut → Accounts.",
      emptyOff: "No accounts are linked to this profile. Add them in FreeNut → Accounts.",
      pending: "Save to FreeNut?", save: "Save", dismiss: "Not now", noLogin: "no login",
      recent: "Saved to FreeNut", created: "new account", updated: "password updated", undo: "Undo",
      offline: "FreeNut isn't answering — logins are kept until the app is reachable.",
      status: "Status", statuses: { "": "—", new: "New", active: "Active", warming: "Warming up", check: "Check", banned: "Banned" },
      generator: "Password generator", generate: "New", insert: "Insert into the page", symbols: "Symbols",
      aliases: "Mail aliases", newAlias: "New temporary e-mail", mailCode: "Code from the latest letter", noCode: "No new codes", keys: "Profile 2FA keys", pick: "Pick an element → selectors", insertShort: "Insert", openLink: "Open link",
    };

const list = document.getElementById("list");
const search = document.getElementById("search");
search.placeholder = T.search;
let tab = null;
let data = { accounts: FREENUT_ACCOUNTS, aliases: [], totpKeys: [], pending: [], recent: [], created: [], online: false, bridge: false, capture: typeof FREENUT_CAPTURE === "undefined" ? "off" : FREENUT_CAPTURE };
const codeCells = [];

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch (e) {
    return "";
  }
};
const siteHost = (site) => hostOf(/^[a-z]+:\/\//i.test(site || "") ? site : `https://${site || ""}`);
const matches = (account, host) => {
  const site = siteHost(account.site);
  return !!(host && site && (host === site || host.endsWith(`.${site}`) || site.endsWith(`.${host}`)));
};

const el = (tag, props = {}, children = []) => {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const child of children) node.append(child);
  return node;
};

const copyButton = (getText) => {
  const button = el("button", { textContent: T.copy });
  button.addEventListener("click", async () => {
    await navigator.clipboard.writeText(await getText());
    button.textContent = T.copied;
    setTimeout(() => (button.textContent = T.copy), 1200);
  });
  return button;
};

const send = (message) => browser.runtime.sendMessage(message);

const fill = async (mode, values, button) => {
  if (!tab) return;
  try {
    const [done] = await FreenutFill.inject(tab.id, 0, mode, values);
    if (done) window.close();
    else button.textContent = T.failed;
  } catch (e) {
    button.textContent = T.failed;
  }
};

function section(title) {
  return el("div", { className: "section", textContent: title });
}

function renderPending() {
  if (!data.pending.length) return;
  list.append(section(T.pending));
  for (const item of data.pending) {
    const save = el("button", { className: "primary", textContent: T.save });
    const dismiss = el("button", { textContent: T.dismiss });
    save.addEventListener("click", async () => {
      save.disabled = true;
      try {
        await send({ type: "freenut-save", key: item.key });
      } catch (e) {
        save.textContent = String(e.message || e);
      }
      await load();
    });
    dismiss.addEventListener("click", async () => {
      await send({ type: "freenut-dismiss", key: item.key });
      await load();
    });
    list.append(
      el("div", { className: "card pending" }, [
        el("div", { className: "head" }, [el("b", { textContent: item.site })]),
        el("div", { className: "site", textContent: item.login || T.noLogin }),
        item.error ? el("div", { className: "note warn", textContent: item.error }) : el("span"),
        el("div", { className: "actions" }, [save, dismiss]),
      ]),
    );
  }
}

function renderRecent() {
  if (!data.recent.length) return;
  list.append(section(T.recent));
  for (const item of data.recent.slice(0, 4)) {
    const row = el("div", { className: "recent" }, [
      el("span", { className: "ok", textContent: "✓" }),
      el("span", { className: "v", textContent: [item.site, item.login].filter(Boolean).join(" · "), title: item.login || "" }),
      el("span", { className: "t", textContent: item.status === "created" ? T.created : T.updated }),
    ]);
    if (item.status === "created" && data.created.includes(item.id)) {
      const undo = el("button", { textContent: T.undo });
      undo.addEventListener("click", async () => {
        undo.disabled = true;
        await send({ type: "freenut-forget", id: item.id }).catch(() => {});
        await load();
      });
      row.append(undo);
    }
    list.append(row);
  }
}

function statusSelect(account) {
  const select = el("select", { title: T.status });
  const known = Object.keys(T.statuses);
  const options = known.includes(account.status || "") ? known : known.concat([account.status]);
  for (const value of options) {
    select.append(el("option", { value, textContent: T.statuses[value] || value, selected: (account.status || "") === value }));
  }
  select.disabled = !data.online || !account.id;
  select.addEventListener("change", async () => {
    select.disabled = true;
    await send({ type: "freenut-status", id: account.id, status: select.value }).catch(() => {});
    await load();
  });
  return select;
}

function renderAccounts() {
  const host = tab ? hostOf(tab.url) : "";
  const query = search.value.trim().toLowerCase();
  const accounts = data.accounts
    .map((a) => ({ a, match: matches(a, host) }))
    .filter(({ a }) => !query || [a.label, a.site, a.login, a.email, a.phone].join(" ").toLowerCase().includes(query))
    .sort((x, y) => Number(y.match) - Number(x.match));
  search.hidden = data.accounts.length < 5;
  if (accounts.length === 0) {
    if (!data.pending.length && !data.recent.length) {
      list.append(el("div", { className: "empty", textContent: data.capture === "off" ? T.emptyOff : T.empty }));
    }
    return;
  }
  for (const { a, match } of accounts) {
    const card = el("div", { className: match ? "card match" : "card" });
    const head = el("div", { className: "head" }, [el("b", { textContent: a.label || a.login || a.email || a.site })]);
    if (match) head.append(el("span", { className: "badge", textContent: T.here }));
    if (data.bridge && a.id) head.append(statusSelect(a));
    card.append(head);
    if (a.site) card.append(el("div", { className: "site", textContent: a.site }));
    for (const field of ["login", "email", "phone"]) {
      if (!a[field] || (field === "email" && a.email === a.login)) continue;
      card.append(
        el("div", { className: "row" }, [
          el("span", { className: "k", textContent: T[field] }),
          el("span", { className: "v", textContent: a[field], title: a[field] }),
          copyButton(() => a[field]),
        ]),
      );
    }
    if (a.password) {
      const value = el("span", { className: "v", textContent: "••••••••" });
      const show = el("button", { textContent: T.show });
      show.addEventListener("click", () => {
        value.textContent = value.textContent === a.password ? "••••••••" : a.password;
      });
      card.append(el("div", { className: "row" }, [el("span", { className: "k", textContent: T.password }), value, show, copyButton(() => a.password)]));
    }
    if (a.totp) {
      const value = el("span", { className: "v code", textContent: "······" });
      const left = el("span", { className: "t" });
      codeCells.push({ key: a.totp, value, left });
      card.append(el("div", { className: "row" }, [el("span", { className: "k", textContent: T.totp }), value, left, copyButton(() => FreenutTotp.code(a.totp))]));
    }
    if (a.notes) card.append(el("div", { className: "note", textContent: a.notes }));
    const actions = el("div", { className: "actions" });
    if ((a.login || a.email) && a.password) {
      const button = el("button", { className: "primary", textContent: T.fill });
      button.addEventListener("click", () => fill("login", { login: a.login, email: a.email, password: a.password }, button));
      actions.append(button);
    }
    if (a.totp) {
      const button = el("button", { textContent: T.fillTotp });
      button.addEventListener("click", async () => fill("totp", { text: await FreenutTotp.code(a.totp) }, button));
      actions.append(button);
    }
    if (actions.childElementCount) card.append(actions);
    list.append(card);
  }
}

function renderMail() {
  if (!data.bridge) return;
  const box = el("div", { className: "card" });
  box.append(el("div", { className: "head" }, [el("b", { textContent: T.aliases })]));
  for (const alias of (data.aliases || []).slice(0, 12)) {
    const insert = el("button", { textContent: T.insertShort });
    insert.addEventListener("click", () => fill("field", { text: alias.address }, insert));
    box.append(
      el("div", { className: "row" }, [
        el("span", { className: "v", textContent: alias.address, title: [alias.label, alias.address].filter(Boolean).join(" · ") }),
        insert,
        copyButton(() => alias.address),
      ]),
    );
  }
  const actions = el("div", { className: "actions" });
  const create = el("button", { textContent: T.newAlias });
  create.disabled = !data.online;
  create.addEventListener("click", async () => {
    create.disabled = true;
    try {
      const alias = await send({ type: "freenut-new-alias", kind: "temp" });
      await navigator.clipboard.writeText(alias.address).catch(() => {});
      await load();
    } catch (e) {
      create.textContent = String((e && e.message) || e).slice(0, 60);
    }
  });
  const code = el("button", { textContent: T.mailCode });
  code.disabled = !data.online;
  code.addEventListener("click", async () => {
    code.disabled = true;
    try {
      const mail = await send({ type: "freenut-mail-code" });
      if (mail && mail.code) {
        code.textContent = mail.code;
        await navigator.clipboard.writeText(mail.code).catch(() => {});
        fill("totp", { text: mail.code }, code);
      } else if (mail && mail.link) {
        code.textContent = T.openLink;
        await browser.tabs.create({ url: mail.link });
      } else {
        code.textContent = T.noCode;
      }
    } catch (e) {
      code.textContent = String((e && e.message) || e).slice(0, 60);
    }
    setTimeout(() => { code.disabled = !data.online; }, 1500);
  });
  actions.append(create, code);
  box.append(actions);
  list.append(box);
}

function renderKeys() {
  const keys = data.totpKeys || [];
  if (!keys.length) return;
  list.append(section(T.keys));
  for (const k of keys) {
    const value = el("span", { className: "v code", textContent: "······" });
    const left = el("span", { className: "t" });
    codeCells.push({ key: k.totp, value, left });
    const insert = el("button", { textContent: T.insertShort });
    insert.addEventListener("click", async () => fill("totp", { text: await FreenutTotp.code(k.totp) }, insert));
    list.append(
      el("div", { className: "card" }, [
        el("div", { className: "row" }, [el("span", { className: "k", textContent: k.label, title: k.label }), value, left, insert, copyButton(() => FreenutTotp.code(k.totp))]),
      ]),
    );
  }
}

function renderPick() {
  const button = el("button", { className: "primary", textContent: T.pick });
  const status = el("div", { className: "note", role: "status" });
  let armed = false;
  button.addEventListener("click", async () => {
    if (!tab) return;
    if (armed) { window.close(); return; }
    try {
      button.disabled = true;
      const session = crypto.randomUUID();
      const frames = await browser.webNavigation.getAllFrames({ tabId: tab.id });
      if (!Array.isArray(frames) || !frames.length) throw new Error("No frames");
      const results = await Promise.allSettled(frames.slice(0, 64).map(f =>
        browser.tabs.sendMessage(tab.id, { type: "freenut-pick-start", session }, { frameId: f.frameId })));
      const active = results.filter(r => r.status === "fulfilled" && r.value === true).length;
      if (!active) throw new Error("No accessible frames");
      if (active < frames.length) {
        status.textContent = RU ? `Выбор доступен в ${active} из ${frames.length} кадров. Недоступные кадры пропущены; режим отключится через минуту.` : `Picking available in ${active} of ${frames.length} frames. Inaccessible frames skipped; mode expires after one minute.`;
        button.textContent = RU ? "Закрыть и выбрать" : "Close and pick";
        button.disabled = false; armed = true;
      } else window.close();
    } catch (e) {
      button.textContent = T.failed;
      button.disabled = false;
    }
  });
  list.append(el("div", { className: "actions" }, [button, status]));
}

// An explicitly requested, editable preview; it is not sent to any AI service.
function renderFrameReport() {
  const details = el("details", { className: "card frame-report" });
  details.append(el("summary", { textContent: RU ? "Диагностика кадров для ИИ" : "Frame diagnostics for AI" }));
  details.append(el("p", { className: "note", textContent: RU
    ? "Собрать DOM доступных кадров, включая cross-origin. Значения форм не собираются, но текст может содержать личные данные. Проверьте перед копированием. Консоль и ошибку сценария возьмите из отчёта запуска."
    : "Collect a DOM outline from accessible frames, including cross-origin. Form values are omitted, but text can contain private data. Review before copying. For console and run errors, use the run report." }));
  const runLabel = el("label", { className: "note", textContent: RU ? "Необязательно: вставьте отчёт запуска с ошибкой и консолью" : "Optional: paste the run report with error and console" });
  const runText = el("textarea", { className: "frame-run", spellcheck: false });
  runText.setAttribute("aria-label", RU ? "Отчёт запуска" : "Run report");
  runText.placeholder = RU ? "Отчёт из кнопки «Скопировать для ИИ»" : "Report from the run’s Copy for AI button";
  const selectorLabel = el("label", { className: "note", textContent: RU ? "Необязательно: проверить селектор в каждом доступном кадре" : "Optional: check a selector in each accessible frame" });
  const selectorRow = el("div", { className: "frame-selector" });
  const selectorType = el("select", { title: RU ? "Тип селектора" : "Selector type" });
  for (const type of ["css", "xpath"]) selectorType.append(el("option", { value: type, textContent: type.toUpperCase() }));
  const selector = el("input", { type: "text", maxLength: 1024, placeholder: "#example" });
  selector.setAttribute("aria-label", RU ? "Селектор для проверки" : "Selector to check");
  selectorRow.append(selectorType, selector);
  const collect = el("button", { textContent: RU ? "Собрать кадры" : "Collect frames" });
  const status = el("div", { className: "note", role: "status" });
  const preview = el("textarea", { className: "frame-preview", hidden: true, spellcheck: false });
  preview.setAttribute("aria-label", RU ? "Проверка отчёта о кадрах" : "Review frame report");
  const reviewLabel = el("label", { className: "frame-review", hidden: true });
  const reviewed = el("input", { type: "checkbox" });
  reviewLabel.append(reviewed, document.createTextNode(RU ? " Я проверил(а) данные" : " I reviewed the data"));
  const copy = el("button", { textContent: RU ? "Скопировать для ИИ" : "Copy for AI", hidden: true, disabled: true });
  let frameText = null;
  const revokeReview = () => { reviewed.checked = false; copy.disabled = true; };
  reviewed.addEventListener("change", () => { copy.disabled = !reviewed.checked; });
  preview.addEventListener("input", revokeReview);
  const stale = () => { revokeReview(); if (frameText !== null) status.textContent = RU ? "Селектор изменён — соберите кадры снова." : "Selector changed — collect frames again."; frameText = null; preview.hidden = true; reviewLabel.hidden = true; copy.hidden = true; };
  selector.addEventListener("input", stale); selectorType.addEventListener("change", stale);
  runText.addEventListener("input", () => {
    revokeReview();
    if (frameText !== null) preview.value = FreenutFrameReport.combine(frameText, runText.value);
  });
  collect.addEventListener("click", async () => {
    collect.disabled = true; selector.disabled = true; selectorType.disabled = true; reviewed.checked = false; copy.disabled = true;
    preview.hidden = true; reviewLabel.hidden = true; copy.hidden = true;
    status.textContent = RU ? "Сбор…" : "Collecting…";
    try {
      if (!tab || typeof tab.id !== "number") throw new Error("No active tab");
      const text = selector.value.trim();
      const report = await FreenutFrameReport.collect(tab.id, text ? { selector: text, type: selectorType.value } : null);
      frameText = report.text; preview.value = FreenutFrameReport.combine(frameText, runText.value); preview.hidden = false; reviewLabel.hidden = false; copy.hidden = false;
      status.textContent = RU ? `Доступно: ${report.captured} из ${report.total} кадров` : `Captured: ${report.captured} of ${report.total} frames`;
    } catch (_) { status.textContent = RU ? "Не удалось получить кадры этой страницы." : "Unable to enumerate frames on this page."; }
    collect.disabled = false; selector.disabled = false; selectorType.disabled = false;
  });
  copy.addEventListener("click", async () => {
    if (!reviewed.checked) return;
    try { await navigator.clipboard.writeText(preview.value); status.textContent = T.copied; }
    catch (_) { status.textContent = RU ? "Не удалось скопировать" : "Could not copy"; }
  });
  details.append(runLabel, runText, selectorLabel, selectorRow, collect, status, preview, reviewLabel, copy);
  list.append(details);
}

function renderGenerator() {
  const box = el("div", { className: "card gen" });
  const value = el("span", { className: "v code" });
  const symbols = el("input", { type: "checkbox", checked: true });
  const length = el("input", { type: "number", min: 8, max: 64, value: 16, className: "len" });
  const regenerate = () => (value.textContent = FreenutPassword.generate(Number(length.value), symbols.checked));
  const again = el("button", { textContent: T.generate });
  again.addEventListener("click", regenerate);
  symbols.addEventListener("change", regenerate);
  length.addEventListener("change", regenerate);
  const insert = el("button", { className: "primary", textContent: T.insert });
  insert.addEventListener("click", () => {
    navigator.clipboard.writeText(value.textContent).catch(() => {});
    fill("newpass", { text: value.textContent }, insert);
  });
  box.append(
    el("div", { className: "head" }, [el("b", { textContent: T.generator })]),
    el("div", { className: "row" }, [value, copyButton(() => value.textContent)]),
    el("div", { className: "row opts" }, [length, el("label", {}, [symbols, document.createTextNode(` ${T.symbols}`)]), again]),
    el("div", { className: "actions" }, [insert]),
  );
  regenerate();
  list.append(box);
}

function render() {
  list.textContent = "";
  codeCells.length = 0;
  if (data.bridge && !data.online) list.append(el("div", { className: "note warn banner", textContent: T.offline }));
  renderPending();
  renderRecent();
  renderAccounts();
  renderMail();
  renderKeys();
  renderPick();
  renderFrameReport();
  renderGenerator();
  tick();
}

async function tick() {
  for (const cell of codeCells) {
    const code = await FreenutTotp.code(cell.key);
    cell.value.textContent = `${code.slice(0, Math.ceil(code.length / 2))} ${code.slice(Math.ceil(code.length / 2))}`;
    cell.left.textContent = `${FreenutTotp.secondsLeft(cell.key)}s`;
  }
}

async function load() {
  try {
    const next = await send({ type: "freenut-state" });
    if (next) data = next;
  } catch (e) {
    // The background page is still starting: the launch-time list will do.
  }
  render();
}

search.addEventListener("input", render);
setInterval(tick, 1000);
browser.tabs
  .query({ active: true, currentWindow: true })
  .then(([current]) => {
    tab = current || null;
  })
  .catch(() => {})
  .finally(load);
