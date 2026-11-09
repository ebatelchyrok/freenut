<div align="center">
  <img src="assets/logo.png" alt="FreeNut Browser" width="120">
  <h1>FreeNut Browser</h1>
  <strong>Бесплатный open-source антидетект-браузер на Camoufox<br>с визуальной автоматизацией, менеджером аккаунтов и ИИ без ключа</strong>
</div>

<p align="center">
  <a href="#русский">Русский</a> · <a href="#english">English</a>
</p>

---

## Русский

FreeNut — антидетект-браузер для мультиаккаунтинга, авторегов и арбитража, в котором
**всё работает локально и бесплатно**: без тарифов, триалов, лимитов запросов и
обязательных аккаунтов. Движок — **Camoufox** (открытый Firefox с подменой отпечатка
на уровне C++).

### Главное

- **Антидетект**: подмена ОС (Windows / macOS / Linux на любой машине), редактор
  отпечатка без JSON с проверкой согласованности 0–100, **проверка утечек** «что видит
  сайт» (WebRTC, часовой пояс и язык против IP прокси, признаки автоматизации, одна ОС
  во всём отпечатке, canvas, экран) и **аудит профиля** с исправлением в один клик.
- **Профили**: папки и подпапки, цветные теги и **умные авто-теги** («без прокси»,
  «есть аккаунты», «2FA», «бан», «новый», «давно не запускался», «чужая ОС», итог
  проверки утечек…), массовое создание и редактирование,
  очередь массового запуска (параллельность и пауза между стартами), чип
  «Запущено: N» с остановкой всех, **название профиля в заголовке окна** браузера.
- **Аккаунты**: менеджер логинов, паролей, почт, 2FA (TOTP) и cookies, импорт любых
  форматов продавцов, расширение **FreeNut Accounts** в браузере с двусторонней связью.
- **Автоматизация в стиле Dolphin{anty}**: 37 блоков, условия, циклы, переменные,
  CSV, расписание, отчёты в Telegram/вебхук, запись сценария по действиям, REST API
  и MCP для ИИ-агентов.
- **Авторег из коробки**: вымышленная личность `{{fake.*}}`, **настоящая временная
  почта** (mail.tm) с ожиданием письма и кодом/ссылкой подтверждения, сохранение
  аккаунта с cookies в менеджер.
- **ИИ без API-ключа**: офлайн-разбор фраз, бесплатная модель Pollinations, локальные
  Ollama / LM Studio или свой ключ.
- **Cookie Robot** — локальный нагул cookies; **синхронизация через папку** облачного
  диска; **28 тем** (включая весёлые) и **Клуб FreeNut** со значками.

### Антидетект

- **Camoufox по умолчанию**: отпечаток подменяется внутри движка, а не JS-заплатками;
  `navigator.webdriver = false`, автоматизация идёт через WebDriver BiDi без
  CDP-следов.
- **Walnut** — собственный Chromium-движок: ungoogled-chromium и патчи отпечатка,
  часть из них перенесена из Cromite. Собирается из исходников, см.
  [engines/walnut](engines/walnut/README.ru.md).
- **Редактор отпечатка**: разделы «Устройство», «Браузер и система», «Экран и окно»,
  «Местоположение и язык», «Видеокарта», «Шрифты, canvas и звук». Реальные устройства
  (user agent, экран, ядра и видеокарта подобраны вместе), видеокарты только той ОС,
  шрифты ОС. **Проверка согласованности** находит противоречия (ОС ≠ user agent,
  версия Firefox, чужая видеокарта, редкий экран, часовой пояс ≠ координаты) и
  исправляет их одной кнопкой.
- **Проверка утечек** (меню профиля или шаг сценария `leak_check`): оценка 0–100 и
  советы. Внешний IP узнаётся через сам браузер (ровно тот, что видят сайты) и
  определяется по локальной базе GeoIP.
- **Аудит всех профилей**: одинаковые отпечатки и canvas-seed у разных профилей, общий
  прокси, профили без прокси, геопозиция не под IP, чужая ОС — с исправлением в один
  клик (новый отпечаток).
- **Усиленная приватность Camoufox**: выключены DNS-prefetch и предзагрузка, captive
  portal и проверки соединения, телеметрия и DNS-over-HTTPS; WebRTC не раскрывает
  локальные адреса.
- **Человеческое поведение**: мышь по кривым Безье с микродрожанием и «живой» рукой в
  паузах, прокрутка колесом, печать в ритме человека (WPM, разброс задержек, редкие
  исправленные опечатки), свой темп у каждого профиля, настоящие (trusted) события ввода.

### Профили и много браузеров сразу

- Папки с подпапками, перетаскивание, цветные теги и умные теги-подсказки (не больше
  двух рядом с вашими, чтобы таблица не пестрела).
- Массовое создание (N профилей из шаблона), массовое редактирование Camoufox,
  массовый запуск очередью: «Настройки → Массовый запуск» — сколько профилей
  запускается одновременно и пауза между запусками.
- Чип **«Запущено: N»** над таблицей: показать запущенные или остановить все.
- Заголовок каждого окна начинается с `[имя профиля]` — легко различать десятки окон
  на панели задач (нужно расширение FreeNut Accounts, оно ставится автоматически).
- Синхронизатор окон (повтор действий в N профилях), расстановка окон сеткой,
  «открыть URL во всех выбранных», cookies: просмотр, импорт/экспорт (JSON / Netscape),
  копирование между профилями.

### Аккаунты и расширение

- Менеджер аккаунтов: сайт, логин, пароль, почта и её пароль, телефон, 2FA, cookies,
  заметки, статус («new», «warming», «banned»…), теги, привязка к профилям.
- **Импорт** строк любого формата: `login:pass`, `login|pass|2fa|mail|mailpass|cookies|token`,
  `login;pass;UA;cookies`… Формат и разделитель угадываются сами (2FA, почты,
  телефоны, сайты, cookies JSON в любой колонке, User-Agent, токены `EAA…`). Понимает
  написания продавцов (`2fa`, `mailpass`, `ua`), cookies в base64, лишние колонки
  уходят в заметки. User-Agent продавца сохраняется в заметках: Camoufox — это Firefox,
  и чужой Chrome-UA создал бы несоответствие.
- **FreeNut Accounts** (расширение Camoufox): подставляет логин и пароль, вводит коды
  2FA, генерирует пароли, **ловит новые входы и регистрации** и сохраняет их в менеджер
  (двусторонняя связь через локальный мост `127.0.0.1` со случайным портом и токеном).
  Данные хранятся в зашифрованном хранилище приложения.

### Автоматизация

Раздел **«Автоматизация»** (`Ctrl/⌘+J`):

- **37 блоков**: переходы, клики, наведение, ввод, клавиши, списки, файлы, паузы,
  ожидания, прокрутка, скриншоты, JavaScript, извлечение данных, HTTP-запросы, вкладки,
  cookies, лог, «принять cookies», «почитать сайт», «поискать как человек», проверка
  утечек, сохранение аккаунта, временная почта, ожидание письма, ИИ-шаг.
- **Логика**: если/иначе, циклы (N раз, по строкам, пока условие), выход, стоп,
  «продолжать при ошибке».
- **Переменные**: `{{name}}`, `{{profile.name}}`, `{{random_int:1:10}}`,
  `{{random_item:a|b|c}}`, `{{pick_line:var}}`, `{{account.login}}`, `{{totp}}`,
  личность `{{fake.first_name}}`, `{{fake.email}}`, `{{fake.password}}`,
  `{{fake.birth_date}}`…, почта `{{mail.address}}`, `{{mail.code}}`, `{{mail.link}}`.
- **13 шаблонов**: прогрев и нагул cookies, поиск, «найти мой сайт», вход с 2FA,
  **регистрация** (личность + временная почта + подтверждение + сохранение аккаунта),
  сбор данных, проверка IP и отпечатка, скриншоты, задача для ИИ и др.
- Массовый запуск с CSV (строка N → профиль N), монитор запусков, расписание,
  отчёты в Telegram или вебхук, запись сценария по действиям, импорт/экспорт JSON.
- **API**: локальный REST (`/v1/scenarios`, `/v1/automation/execute`, совместимые с
  Dolphin{anty} `/v1.0/browser_profiles/{id}/start|stop`), Playwright/Puppeteer через
  BiDi, MCP-сервер для ИИ-агентов.

### Временная почта для авторегов

Шаг **«Временная почта»** создаёт настоящий ящик на mail.tm (или mail.gw) — бесплатно и
без ключа. После него `{{mail.address}}` и `{{fake.email}}` — адрес этого ящика.
Шаг **«Дождаться письма»** ждёт письмо (фильтры по отправителю и теме) и достаёт код
(6 цифр, «123-456», свой regex) или ссылку подтверждения. Запросы к почте идут через
прокси запущенного профиля, поэтому сервис видит тот же IP, что и сайт.

### ИИ без ключа

В настройках автоматизации выберите источник:

1. **Без ИИ** — офлайн-разбор фраз: «открой google.com, найди «кошки», подожди 5-10
   секунд, сделай скриншот» превращается в сценарий прямо на компьютере.
2. **Pollinations** — бесплатная модель без регистрации (≈ 1 ответ в 45 с; текст
   запроса уходит на pollinations.ai).
3. **Ollama / LM Studio** — локальная модель, FreeNut находит её сам.
4. **Свой ключ** — любой OpenAI-совместимый провайдер.

### Синхронизация через папку

**Синхронизация → Папка**: выберите папку Google Drive, Яндекс Диска, Dropbox, OneDrive
или Syncthing — профили, прокси, группы и расширения поедут между компьютерами.
Сервер не нужен: встроенный `freenut-sync` хранит данные в папке в зашифрованном виде.
Ключ лежит там же, поэтому делитесь папкой только со своими устройствами и не
открывайте один профиль на двух ПК одновременно.

### Внешний вид и Клуб FreeNut

- 28 тем, в том числе весёлые: 🌰 Hazelnut, 🥜 Peanut Butter, 🌿 Pistachio,
  🍬 Bubblegum, 💊 Matrix, 🌆 Synthwave '84, 💸 Profit, 🥷 Stealth — и кнопка
  «Удиви меня».
- Делитесь темой кодом `FNT1:…` — его можно вставить в Клубе.
- **Клуб FreeNut** («Ещё → Клуб FreeNut»): ранги от «Ростка» до «Легенды рощи», 13 значков
  за порядок в профилях, прокси, аккаунты, сценарии и т. д. Всё считается локально.
- «Сообщить о проблеме» сохраняет отчёт в Markdown на вашем компьютере — ничего не
  отправляется само.

### Установка

Скачайте `FreeNut_<версия>_x64-setup.exe` и запустите. Установщик не подписан, поэтому
Windows SmartScreen может предупредить: «Подробнее → Выполнить в любом случае».
Camoufox скачивается автоматически при первом создании профиля.

### Сборка из исходников

```bash
pnpm install
pnpm tauri build          # приложение + установщик
pnpm build:fast           # установщик для проверки: без LTO, фронтенд только при изменениях (не для релиза)
cd freenut-sync && cargo test   # сервер синхронизации
```

Нужны Node.js, pnpm и Rust (stable). Необязательные переменные сборки:

| Переменная | Что делает |
|---|---|
| `FREENUT_UPDATE_REPO=owner/repo` | автообновление из релизов GitHub этого репозитория |
| `NEXT_PUBLIC_FREENUT_REPO_URL` | ссылка «Что нового» в окне «О программе» |
| `NEXT_PUBLIC_FREENUT_COMMUNITY_URL` | ссылка на сообщество в Клубе |
| `FREENUT_CLOUD_API_URL`, `FREENUT_CLOUD_SYNC_URL` | свой облачный сервер (без них облачный вход выключен) |

### Лицензия

GNU AGPL-3.0 — см. [LICENSE](LICENSE). Сведения об исходном проекте, на котором
основан FreeNut, и его авторах — в [NOTICE](NOTICE). Camoufox распространяется по
MPL-2.0. FreeNut не связан с Dolphin{anty} и другими упомянутыми продуктами.

---

## English

FreeNut is a free, open-source antidetect browser built on **Camoufox** (Firefox with
C++-level fingerprint spoofing). Everything runs locally: no plans, trials, request
limits or mandatory accounts.

- **Antidetect**: OS spoofing, a form-based fingerprint editor with a 0–100
  consistency check, a **leak check** (WebRTC, time zone and language vs. proxy IP,
  automation traces, one OS everywhere) and a **profile audit** with one-click fixes;
  hardened Camoufox privacy prefs; human-like mouse, scrolling and typing.
- **Walnut**: FreeNut's own Chromium engine, ungoogled-chromium plus fingerprint
  patches (some ported from Cromite), built from source; see
  [engines/walnut](engines/walnut/README.md).
- **Profiles**: folders and subfolders, colored and smart tags, bulk create/edit, a
  launch queue with concurrency and delay, a "Running: N" chip, and the profile name in
  every browser window title.
- **Accounts**: logins, passwords, e-mails, 2FA and cookies; import of any seller
  format (cookies JSON in any column, base64 cookies, `2fa`/`mailpass`/`ua` columns);
  the **FreeNut Accounts** extension fills forms and 2FA codes and captures new
  sign-ins back into the manager.
- **Automation**: 37 blocks, conditions, loops, variables, CSV, schedules,
  Telegram/webhook reports, recorder, local REST API (Dolphin{anty}-compatible start/stop),
  MCP. Sign-up flows get `{{fake.*}}` identities, a **real temporary mailbox**
  (mail.tm) and a "wait for a letter" step that extracts the code or link.
- **AI without an API key**: offline phrase parser, free Pollinations, local
  Ollama / LM Studio, or your own key.
- **Cookie Robot**, **folder sync** (Google Drive, Dropbox, OneDrive, Syncthing…),
  28 themes including fun ones, shareable theme codes and the local **FreeNut Club**.

Build: `pnpm install && pnpm tauri build`. License: GNU AGPL-3.0 ([LICENSE](LICENSE));
the original project and its authors are credited in [NOTICE](NOTICE).
