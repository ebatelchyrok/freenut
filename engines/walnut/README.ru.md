# Walnut

Walnut — собственный Chromium-движок FreeNut для антидетект-профилей:
[ungoogled-chromium](https://github.com/ungoogled-software/ungoogled-chromium)
плюс набор патчей отпечатка. Большая часть патчей своя, несколько перенесены
из [Cromite](https://github.com/uazo/cromite), а необязательные настройки
сборки взяты из [Thorium](https://github.com/Alex313031/thorium) — только те,
что не меняют ничего измеримого со страницы.

English version: [README.md](README.md).

| Компонент                  | Версия (`VERSIONS.ini`) |
| -------------------------- | ----------------------- |
| Chromium                   | 156.0.8078.79           |
| ungoogled-chromium         | 156.0.8078.79-1         |
| Cromite (источник портов)  | 153.0.8010.37           |
| Thorium (источник портов)  | M156.0.8078.28          |

## Принципы

- **Один вход на профиль.** Всё, что может увидеть страница, берётся из
  одного JSON-файла ([`fingerprint/schema.json`](fingerprint/schema.json)).
  FreeNut пишет `<профиль>/walnut-fingerprint.json` и запускает браузер с
  `--walnut-fingerprint=<файл>`. При старте браузерный процесс превращает его
  в `--walnut-fingerprint-data=<base64>`, который доходит до процессов
  рендерера. Отсутствующее поле не подменяется. Непригодный файл оставляет
  браузер стоковым, а ошибка пишется в stderr.
- **Выглядеть как Chrome, а не как антидетект.** Профиль — это настоящий
  Chrome той же версии на той же ОС, что и компьютер, на котором он запущен.
  Генератор FreeNut оставляет реальные ОС, архитектуру процессора, видеокарту
  и экран, показывает только шрифты и голоса, обычные для этой ОС, и меняет
  лишь то, чем различаются реальные машины такого типа: число ядер и память
  (никогда не больше, чем у хоста), размер диска и зерно шума. Часовой пояс и
  языки следуют за выходным IP. Вручную написанный профиль может заявить
  другую ОС или видеокарту, но отрисовка текста, шрифты и сетевой стек всё
  равно выдадут хост, поэтому FreeNut так не делает.
- **Детерминированный шум.** Шум canvas, аудио и метрик текста выводится из
  зерна профиля и содержимого. Одно и то же чтение даёт одно и то же значение
  между вызовами, перезагрузками и процессами, поэтому проверки «прочитать
  дважды и сравнить» ничего не находят, а у другого профиля значения другие.
- **Ничего подозрительного в командной строке.** Нет `--enable-automation`,
  нет `--user-agent` (он разошёлся бы с Client Hints), нет переключателей
  ungoogled-chromium `--fingerprinting-*`. DevTools слушает локальный порт для
  автоматизации FreeNut; патч 0013 закрывает известные проверки «подключён ли
  CDP-клиент?».
- **Стоковая арифметика с плавающей точкой.** Результаты вычислений видны из
  JavaScript (`Math`, Web Audio, canvas). Все предлагаемые опции Thorium
  оставляют их побитово такими же, как в Chrome; AVX2/FMA и fast-math не
  предлагаются.

## Патчи

`patches/series` применяется после собственной серии ungoogled-chromium.

| Что подменяется | Патч |
| --- | --- |
| Разбор профиля и переключатели, header-only `third_party/walnut` | `walnut/0001-walnut-core` |
| `navigator.userAgent`, заголовок User-Agent, Client Hints (бренд `Google Chrome`) | `walnut/0002-user-agent` |
| `hardwareConcurrency`, `deviceMemory`, `maxTouchPoints`, `platform`, `webdriver`, `performance.memory` | `walnut/0003-navigator` |
| `screen.*`, CSS `device-width` / `device-height` | `walnut/0004-screen` |
| Часовой пояс (`Date`, `Intl`, ICU по умолчанию) | `walnut/0005-timezone` |
| WebGL unmasked vendor/renderer, сведения об адаптере WebGPU | `walnut/0006-webgl-webgpu` |
| Шум при чтении canvas (`toDataURL`, `toBlob`, `getImageData`) | `walnut/0007-canvas-noise` |
| Шум `measureText()` с зерном профиля | `walnut/0008-text-metrics-seed` |
| Шум Web Audio (офлайн-рендеринг, `AnalyserNode`) | `walnut/0009-audio-noise` |
| Белый список шрифтов: не перечисленные ведут себя как неустановленные | `walnut/0010-font-allowlist` |
| `speechSynthesis.getVoices()` | `walnut/0011-speech-voices` |
| Батарея, раскладка клавиатуры, квота хранилища | `walnut/0012-battery-keyboard-quota` |
| Инспектор V8: код страницы не выполняется из-за подключённого DevTools | `walnut/0013-inspector-hardening` |
| Локаль рендерера (`Intl`, `toLocaleString()`) следует первому языку Accept-Language | `cromite/override-navigator-language` |
| Метрики SVG-текста получают тот же шум, что и `measureText()` | `cromite/svg-text-metrics-noise` |
| Windows: один «щелчок» на событие колеса, стандартные значения ClearType Tuner, сглаживание шрифтов включено | `cromite/windows-wheel-and-text-tuner` |
| Необязательные `-O3`, базовый уровень x86-64-v2/AVX, лимит импорта ThinLTO (всё выключено по умолчанию) | `thorium/compiler-optimizations` |

[`flags.gn`](flags.gn) включает кодеки как в Chrome (`proprietary_codecs`,
`ffmpeg_branding="Chrome"`), чтобы `canPlayType()` и
`MediaSource.isTypeSupported()` отвечали как Chrome.

### Что не взято из Cromite и Thorium

- Шум со случайными значениями, не привязанными к профилю: значения, которые
  меняются при том же «железе», сами по себе выдают подмену. Шум Walnut
  задаётся зерном профиля.
- Переключатели, отключающие веб-API. Отсутствующий API — сам по себе
  признак; Walnut вместо этого отдаёт правдоподобные значения.
- Встроенный блокировщик рекламы Cromite: его выдают элементы-приманки, и он
  меняет то, что загружают страницы.
- Сборки Thorium с AVX2/FMA и опции в духе fast-math: округление чисел с
  плавающей точкой отличается от Chrome.
- Дополнительные кодеки и форматы изображений Thorium: `canPlayType()` и
  декодирование изображений отвечали бы не так, как в Chrome.
- Изменения интерфейса, брендинг и настройки обоих проектов: к отпечатку они
  не относятся и только усложнили бы перенос патчей на новые версии.

## Сборка

Для полной сборки нужна машина Linux x86-64 или arm64: 16+ ядер, 32 ГБ ОЗУ
(плюс swap), около 120 ГБ свободного места, Python 3.10+, зависимости сборки
Chromium (`build/install-build-deps.sh` в дереве исходников) и несколько
часов.

```sh
cd engines/walnut
./build.py                        # все стадии, в ./build
./build.py --stages gn,build      # продолжить после прерывания
./build.py --x86-level avx --o3   # кодогенерация Thorium, арифметика та же
```

| Стадия | Что делает |
| --- | --- |
| (всегда) | Скачивает тег ungoogled-chromium из `VERSIONS.ini`, если не указан `--uc-dir`, и проверяет, что он для закреплённой версии Chromium |
| `fetch` | Скачивает и распаковывает архив исходников Chromium (`downloads.py` из ungoogled-chromium) |
| `prune` | Удаляет готовые бинарники (`pruning.list`) |
| `patch` | Применяет серию ungoogled-chromium, затем `patches/series` |
| `domsub` | Подмена доменов |
| `gn` | Пишет `args.gn` (`flags.gn` ungoogled-chromium, затем [`flags.gn`](flags.gn), затем опции) и запускает `gn gen` |
| `build` | `ninja chrome chromedriver` (и `chrome_sandbox` в Linux) |
| `package` | Linux: `build/dist/walnut-<версия>-linux-<arch>.tar.xz` |

Завершённые стадии `fetch`, `prune`, `patch` и `domsub` при следующем запуске
пропускаются (`--force` выполняет их заново). Другие опции: `--jobs`,
`--target-cpu`, `--clang-base-path`, `--rust-sysroot`,
`--gn-arg 'ключ=значение'` (можно несколько раз), `--build-dir`, `--out`; см.
`./build.py --help`.

**Windows и macOS.** Платформенные репозитории ungoogled-chromium
([windows](https://github.com/ungoogled-software/ungoogled-chromium-windows),
[macos](https://github.com/ungoogled-software/ungoogled-chromium-macos),
[portablelinux](https://github.com/ungoogled-software/ungoogled-chromium-portablelinux))
уже умеют ставить тулчейны и собирать пакеты. Возьмите тег, совпадающий с
`VERSIONS.ini`, добавьте в него Walnut и запустите его собственный скрипт
сборки:

```sh
./build.py --inject /путь/к/ungoogled-chromium-windows
```

Команда копирует набор патчей в `<repo>/patches/walnut`, дописывает его в
серию платформы и добавляет `flags.gn` в файл флагов платформы.

## Подключение сборки к FreeNut

## Сборка по запросу (`autobuild.py`)

В FreeNut есть кнопка **«Собрать Walnut…»** (*Создание профиля* → Walnut): она
запускает `autobuild.py` — тот же скрипт можно запустить вручную:

```sh
python3 autobuild.py info            # проверка: диск, RAM+swap, инструменты, свежий релиз
python3 autobuild.py build           # resolve → fetch → patch → gn → ninja → install
python3 autobuild.py build --dry-run # только выбрать релиз и проверить патчи
python3 autobuild.py build --json    # события JSON-lines (их читает приложение)
```

* **Всегда свежие исходники.** Скрипт спрашивает релизы ungoogled-chromium, какой
  Chromium новейший, и качает его; закреплённая версия — только запасной вариант,
  если новейшие не принимают патчи.
* **Патчи переживают обновления.** `fuzzpatch.py` применяет каждый diff по
  цепочке: точно → со сдвигом → с допуском пробелов → с «нечётким» контекстом;
  хунки, которые только добавляют строки, ставятся по якорным строкам. Патч
  применяется целиком или файл не меняется. `patches/policy.json` задаёт
  необязательные серии (`cromite/*`, `thorium/*`) — они пропускаются с
  предупреждением, а упавший обязательный `walnut/*` останавливает сборку до
  траты часов компиляции. `tools/verify_patches.py` проверяет версию, скачав
  несколько МБ.
* **Экономно.** Облегчённый профиль GN (без official build, PGO, LTO, CFI,
  NaCl и символов), число задач ninja и линковок считается по RAM+swap,
  ccache/sccache при наличии, низкий приоритет, продолжение после обрыва,
  отмена по SIGTERM, исходники удаляются после установки. Без ~40 ГБ свободного
  места и ~7 ГБ RAM+swap сборка не стартует.
* Linux собирается нативно; Windows и macOS — через платформенный репозиторий
  ungoogled-chromium с перебазированными патчами (сквозной проверки не было).

Тесты: `python3 -m unittest discover -s engines/walnut/tests -p 'test_autobuild.py'`.

FreeNut никогда не удаляет сборки Walnut. Сборки, сделанные кнопкой,
устанавливаются сами; иначе распакуйте сборку в `<каталог данных>/binaries/walnut/<версия>/`:

| ОС | Каталог | Исполняемый файл |
| --- | --- | --- |
| Linux | `~/.local/share/FreeNutBrowser/binaries/walnut/156.0.8078.79/` | `walnut-156.0.8078.79-linux-<arch>/chrome` |
| Windows | `%LOCALAPPDATA%\FreeNutBrowser\binaries\walnut\156.0.8078.79\` | `chrome.exe` вместе с его DLL |
| macOS | `~/Library/Application Support/FreeNutBrowser/binaries/walnut/156.0.8078.79/` | `Chromium.app` |

Исполняемый файл может лежать в корне каталога версии или уровнем ниже.
`FREENUT_DATA_DIR`, `FREENUT_DATA_ROOT` и портативная установка переносят
каталог данных, а dev-сборки используют `FreeNutBrowserDev`.

```sh
v=156.0.8078.79
dest=~/.local/share/FreeNutBrowser/binaries/walnut/$v
mkdir -p "$dest" && tar -xJf build/dist/walnut-$v-linux-x86_64.tar.xz -C "$dest"
```

Затем выберите **Walnut** в окне создания профиля. Его ОС всегда совпадает с
ОС хоста; в расширенном разделе есть настройки Walnut, они же доступны позже
через действие «отпечаток» у профиля:

- **Устройство** показывает сохранённый отпечаток. «Новое устройство»
  генерирует другой; «Новое устройство при каждом запуске» делает это при
  каждом запуске.
- **Подстраивать часовой пояс и языки под IP выхода** (включено по
  умолчанию): с прокси или VPN они определяются через маршрут при каждом
  запуске. Без маршрута используются собственные настройки компьютера.
- **Языки**: `navigator.languages` и Accept-Language. Пусто — по выходному
  IP.
- **WebRTC**: «Автоматически» не пускает UDP мимо прокси, если у профиля есть
  маршрут (`disable_non_proxied_udp`), а без маршрута оставляет поведение
  Chrome по умолчанию. «Только выход прокси» и «Заблокирован» всегда делают
  первое: в Chromium нет переключателя, который убирал бы WebRTC бесследно.
- **Блокировать картинки**, **Открывать вкладки прошлого сеанса**
  (выключено по умолчанию) и **Дополнительные ключи Chromium** (ключи,
  которые FreeNut задаёт сам или которые меняют то, что видят страницы,
  отклоняются).

Каждый запуск также отключает предзагрузку и DNS-over-HTTPS (они шли бы мимо
маршрута), отказывает сайтам в геолокации, если она не разрешена в профиле,
а в Linux запускает браузер без песочницы Chromium только тогда, когда хост не
может её запустить. REST API принимает те же настройки в `walnut_config`
вместе с `"browser": "walnut"` в `POST /v1/profiles`.

С Walnut работают: запуск и остановка, прокси и VPN-маршруты, cookies
(копирование, импорт, экспорт), расширения, профили с паролем и временные
профили, автоматизация через DevTools. Пока только для Wayfern: MCP-сервер,
ИИ-агенты, синхронизатор, шаблоны и массовое создание.

## Тесты

Для них не нужны исходники Chromium:

```sh
python3 tools/verify_patches.py                       # применяются ли все патчи?
bash tests/run_tests.sh                               # модульные тесты C++
python3 tools/validate_profile.py fingerprint/examples/*.json
```

`verify_patches.py` скачивает только файлы, которые затрагивают патчи
(несколько МБ), проигрывает на них ханки ungoogled-chromium и применяет сверху
серию Walnut; `--keep <каталог>` сохраняет пропатченные файлы для написания
новых патчей. Тесты C++ собирают `third_party/walnut` прямо из патча 0001 (с
ASan/UBSan, если они доступны). `.github/workflows/walnut.yml` запускает все
три проверки.

Настоящую сборку они не заменяют: патчи применяются чисто и общий код
протестирован, но пропатченные исходники Blink и V8 впервые компилирует
`build.py`.

## Ограничения

- Готовых бинарников нет; для каждой платформы сборка из исходников.
- Widevine CDM — проприетарный и в сборку не входит, поэтому
  `requestMediaKeySystemAccess("com.widevine.alpha")` завершается ошибкой
  там, где Chrome отвечает успехом.
- Серверные полевые испытания Chrome не применяются
  (`disable_fieldtrial_testing_config=true` в ungoogled-chromium), поэтому
  часть функций работает по умолчанию, а не так, как их сейчас раскатывает
  Chrome.
- Геолокация не подменяется, по умолчанию сайтам просто отказывается.

## Лицензии

См. [NOTICE](NOTICE). Собственные патчи и инструменты Walnut — под
AGPL-3.0-or-later. Портированные патчи Cromite сохраняют свои исходные
лицензии (GPL-3.0-only, GPL-2.0-or-later), опции сборки из Thorium — под
BSD-3-Clause, поэтому сборка Walnut распространяется на условиях GPL-3.0 и
AGPL-3.0 одновременно.
