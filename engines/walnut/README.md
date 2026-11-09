# Walnut

Walnut is FreeNut's own Chromium engine for anti-detect profiles:
[ungoogled-chromium](https://github.com/ungoogled-software/ungoogled-chromium)
plus a fingerprint patch set. Most patches are Walnut's own; a few are ported
from [Cromite](https://github.com/uazo/cromite), and the optional build
settings come from [Thorium](https://github.com/Alex313031/thorium), limited to
those that do not change anything a page can measure.

Русская версия: [README.ru.md](README.ru.md).

| Component          | Version (`VERSIONS.ini`) |
| ------------------ | ------------------------ |
| Chromium           | 156.0.8078.79            |
| ungoogled-chromium | 156.0.8078.79-1          |
| Cromite (ported)   | 153.0.8010.37            |
| Thorium (ported)   | M156.0.8078.28           |

## Design

- **One input per profile.** Everything a page can observe comes from one
  JSON file ([`fingerprint/schema.json`](fingerprint/schema.json)). FreeNut
  writes `<profile>/walnut-fingerprint.json` and starts the browser with
  `--walnut-fingerprint=<file>`. At startup the browser process turns it into
  `--walnut-fingerprint-data=<base64>`, which reaches the renderer processes.
  A field that is absent is not spoofed. A file that can't be used leaves the
  browser stock and is reported on stderr.
- **Look like Chrome, not like an anti-detect browser.** A profile is a real
  Chrome of the same version on the same OS as the computer it runs on.
  FreeNut's generator keeps the host's OS, CPU architecture, GPU and screen,
  shows only the fonts and voices common for that OS, and varies only what
  differs between real machines of that kind: core count and memory (never
  above the host's), disk size and the noise seed. Time zone and languages
  follow the exit IP. A hand-written profile can claim another OS or GPU, but
  text rendering, fonts and the network stack still give the host away, so
  FreeNut never does that.
- **Deterministic noise.** Canvas, audio and text-metrics noise is derived
  from the profile seed and the content. The same read returns the same value
  across calls, reloads and processes, so read-twice-and-compare checks find
  nothing, while another profile gets other values.
- **Nothing telling on the command line.** No `--enable-automation`, no
  `--user-agent` (it would disagree with the Client Hints), no
  ungoogled-chromium `--fingerprinting-*` switches. DevTools listens on a
  local port for FreeNut's automation; patch 0013 closes the known
  "is a CDP client attached?" probes.
- **Stock floating point.** Floating point results are visible from
  JavaScript (`Math`, Web Audio, canvas). Every Thorium option offered keeps
  them bit-identical to Chrome's; AVX2/FMA and fast-math are not offered.

## Patches

`patches/series` is applied after ungoogled-chromium's own series.

| Surface | Patch |
| --- | --- |
| Profile parsing and switches, header-only `third_party/walnut` | `walnut/0001-walnut-core` |
| `navigator.userAgent`, User-Agent header, Client Hints (`Google Chrome` brand) | `walnut/0002-user-agent` |
| `hardwareConcurrency`, `deviceMemory`, `maxTouchPoints`, `platform`, `webdriver`, `performance.memory` | `walnut/0003-navigator` |
| `screen.*`, CSS `device-width` / `device-height` | `walnut/0004-screen` |
| Time zone (`Date`, `Intl`, ICU default) | `walnut/0005-timezone` |
| WebGL unmasked vendor/renderer, WebGPU adapter info | `walnut/0006-webgl-webgpu` |
| Canvas readback noise (`toDataURL`, `toBlob`, `getImageData`) | `walnut/0007-canvas-noise` |
| `measureText()` noise, seeded per profile | `walnut/0008-text-metrics-seed` |
| Web Audio noise (offline rendering, `AnalyserNode`) | `walnut/0009-audio-noise` |
| Font allowlist: families not listed behave as not installed | `walnut/0010-font-allowlist` |
| `speechSynthesis.getVoices()` | `walnut/0011-speech-voices` |
| Battery, keyboard layout map, storage quota | `walnut/0012-battery-keyboard-quota` |
| V8 inspector: no page code runs because DevTools is attached | `walnut/0013-inspector-hardening` |
| Renderer locale (`Intl`, `toLocaleString()`) follows the first Accept-Language | `cromite/override-navigator-language` |
| SVG text metrics get the same noise as `measureText()` | `cromite/svg-text-metrics-noise` |
| Windows: one tick per wheel event, default ClearType tuner values, font smoothing on | `cromite/windows-wheel-and-text-tuner` |
| Optional `-O3`, x86-64-v2/AVX baseline, ThinLTO import limit (all off by default) | `thorium/compiler-optimizations` |

[`flags.gn`](flags.gn) turns on Chrome's codecs (`proprietary_codecs`,
`ffmpeg_branding="Chrome"`), so `canPlayType()` and
`MediaSource.isTypeSupported()` answer like Chrome.

### Not taken from Cromite and Thorium

- Noise with random values that are not tied to the profile: values that
  change while the hardware stays the same are a tell. Walnut's noise is seeded
  by the profile instead.
- Switches that turn web APIs off. A missing API is itself a tell; Walnut
  reports plausible values instead.
- Cromite's built-in ad blocker: bait elements reveal it, and it changes what
  pages load.
- Thorium's AVX2/FMA builds and fast-math style options: different floating
  point rounding than Chrome's.
- Thorium's extra codecs and image formats: `canPlayType()` and image
  decoding would answer differently from Chrome.
- UI changes, branding and preferences of both: they are not part of the
  fingerprint and would only make rebasing harder.

## Building

A full build needs a Linux x86-64 or arm64 machine with 16+ cores, 32 GB RAM
(plus swap), about 120 GB of free disk, Python 3.10+, the Chromium build
dependencies (`build/install-build-deps.sh` in the source tree), and several
hours.

```sh
cd engines/walnut
./build.py                        # every stage, into ./build
./build.py --stages gn,build      # resume after an interruption
./build.py --x86-level avx --o3   # Thorium code generation, FP-identical
```

| Stage | What it does |
| --- | --- |
| (always) | Downloads the ungoogled-chromium tag from `VERSIONS.ini` unless `--uc-dir` is given, and checks that it targets the pinned Chromium |
| `fetch` | Downloads and unpacks the Chromium source tarball (ungoogled-chromium `downloads.py`) |
| `prune` | Removes prebuilt binaries (`pruning.list`) |
| `patch` | Applies ungoogled-chromium's series, then `patches/series` |
| `domsub` | Domain substitution |
| `gn` | Writes `args.gn` (ungoogled-chromium `flags.gn`, then [`flags.gn`](flags.gn), then the options) and runs `gn gen` |
| `build` | `ninja chrome chromedriver` (and `chrome_sandbox` on Linux) |
| `package` | Linux: `build/dist/walnut-<version>-linux-<arch>.tar.xz` |

Completed `fetch`, `prune`, `patch` and `domsub` stages are skipped on the
next run (`--force` redoes them). Other options: `--jobs`, `--target-cpu`,
`--clang-base-path`, `--rust-sysroot`, `--gn-arg 'key=value'` (repeatable),
`--build-dir`, `--out`; see `./build.py --help`.

**Windows and macOS.** The ungoogled-chromium platform repositories
([windows](https://github.com/ungoogled-software/ungoogled-chromium-windows),
[macos](https://github.com/ungoogled-software/ungoogled-chromium-macos),
[portablelinux](https://github.com/ungoogled-software/ungoogled-chromium-portablelinux))
already set up toolchains and packaging. Check out the tag that matches
`VERSIONS.ini`, add Walnut to it and run its own build script:

```sh
./build.py --inject /path/to/ungoogled-chromium-windows
```

This copies the patch set into `<repo>/patches/walnut`, appends it to the
platform series and appends `flags.gn` to the platform's flags file.

## Building on request (`autobuild.py`)

FreeNut has a **Build Walnut…** button (*Create profile* → Walnut) that runs
`autobuild.py`, the same script you can run by hand:

```sh
python3 autobuild.py info            # preflight: disk, RAM+swap, tools, newest compatible release
python3 autobuild.py build           # resolve → fetch → patch → gn → ninja → install
python3 autobuild.py build --dry-run # only resolve and verify the patches
python3 autobuild.py build --json    # JSON-lines events (what the app reads)
```

* **Always fresh sources.** It asks the ungoogled-chromium releases which
  Chromium is the newest one, downloads that source (never the pinned one
  unless nothing newer is compatible) and falls back to the pinned release
  when the newest ones cannot take the patches.
* **Patches survive updates.** `fuzzpatch.py` applies each unified diff with
  exact → shifted → whitespace-tolerant → fuzzed matching, and add-only hunks
  are placed by their anchor lines. A patch either applies completely or the
  file is left untouched. `patches/policy.json` lists optional series
  (`cromite/*`, `thorium/*`): they are skipped with a warning, while a failing
  required `walnut/*` patch stops the build before any compile time is spent.
  `tools/verify_patches.py --chromium <ver> --uc-tag <tag>` checks a version
  in a few MB of downloads.
* **Cheap on resources.** A lean GN profile (no official build, PGO, LTO, CFI
  or NaCl; no symbols), ninja jobs and linker concurrency derived from RAM +
  swap, ccache/sccache when present, low CPU priority, resume after an
  interruption (stamps), cancel on SIGTERM, sources removed after install.
  It refuses to start without ~40 GB free and ~7 GB RAM+swap.
* Linux builds natively. Windows and macOS builds go through the
  ungoogled-chromium platform repository with patches rebased by the same tool
  (not tested end-to-end).

Tests: `python3 -m unittest discover -s engines/walnut/tests -p 'test_autobuild.py'`.

## Using a build in FreeNut

FreeNut never deletes Walnut builds. Builds made by the button are installed
for you; otherwise unpack a build
into `<data dir>/binaries/walnut/<version>/`:

| OS | Directory | Executable |
| --- | --- | --- |
| Linux | `~/.local/share/FreeNutBrowser/binaries/walnut/156.0.8078.79/` | `walnut-156.0.8078.79-linux-<arch>/chrome` |
| Windows | `%LOCALAPPDATA%\FreeNutBrowser\binaries\walnut\156.0.8078.79\` | `chrome.exe` with its DLLs |
| macOS | `~/Library/Application Support/FreeNutBrowser/binaries/walnut/156.0.8078.79/` | `Chromium.app` |

The executable may sit at the root of the version directory or one level
below. `FREENUT_DATA_DIR`, `FREENUT_DATA_ROOT` and portable installs move the
data directory, and development builds use `FreeNutBrowserDev`.

```sh
v=156.0.8078.79
dest=~/.local/share/FreeNutBrowser/binaries/walnut/$v
mkdir -p "$dest" && tar -xJf build/dist/walnut-$v-linux-x86_64.tar.xz -C "$dest"
```

Then pick **Walnut** in *Create profile*. Its OS is always the host's; the
advanced section has the Walnut settings, also available later under the
profile's fingerprint action:

- **Device** shows the stored fingerprint. *New device* generates another
  one; *New device on every launch* does that at each launch.
- **Match time zone and languages to the exit IP** (on by default): with a
  proxy or VPN they are looked up through the route at each launch. Without
  a route the host's own are used.
- **Languages**: `navigator.languages` and Accept-Language. Empty follows
  the exit IP.
- **WebRTC**: *Automatic* sends no UDP around the proxy when the profile has
  a route (`disable_non_proxied_udp`) and keeps Chrome's default otherwise.
  *Proxy exit only* and *Blocked* always do the former: Chromium has no
  switch that removes WebRTC without a trace.
- **Block images**, **Reopen the last session's tabs** (off by default) and
  **Extra Chromium switches** (switches FreeNut sets itself, or that change
  what pages see, are refused).

Every launch also turns off preloading and DNS-over-HTTPS (they would go past
the route), refuses geolocation unless the site was allowed in the profile,
and on Linux runs without the Chromium sandbox only when the host can't start
it. The REST API takes the same settings as `walnut_config` with
`"browser": "walnut"` in `POST /v1/profiles`.

Works with Walnut: launch and stop, proxies and VPN routes, cookies
(copy, import, export), extensions, password-protected and ephemeral
profiles, and automation through DevTools. Wayfern only for now: the MCP
server, AI agents, the synchronizer, templates and bulk creation.

## Testing

No Chromium checkout is needed for these:

```sh
python3 tools/verify_patches.py                       # do all patches apply?
bash tests/run_tests.sh                               # C++ unit tests
python3 tools/validate_profile.py fingerprint/examples/*.json
```

`verify_patches.py` downloads only the files the patches touch (a few MB),
replays ungoogled-chromium's hunks on them and applies Walnut's series on top;
`--keep <dir>` keeps the patched files for writing new patches. The C++ tests
build `third_party/walnut` straight out of patch 0001 (with ASan/UBSan when
available). `.github/workflows/walnut.yml` runs all three.

What these checks can't replace is a real build: the patches apply cleanly
and the shared code is tested, but the patched Blink and V8 sources are first
compiled by `build.py`.

## Limitations

- No prebuilt binaries; every platform has to be built from source.
- The Widevine CDM is proprietary and not part of the build, so
  `requestMediaKeySystemAccess("com.widevine.alpha")` fails where Chrome
  succeeds.
- Chrome's server-side field trials are not applied
  (`disable_fieldtrial_testing_config=true` in ungoogled-chromium), so some
  features follow their defaults rather than Chrome's current rollout.
- Geolocation is not spoofed, only refused by default.

## Licenses

See [NOTICE](NOTICE). Walnut's own patches and tools are AGPL-3.0-or-later.
The Cromite ports keep their upstream licenses (GPL-3.0-only,
GPL-2.0-or-later), and the Thorium-derived build options are BSD-3-Clause, so
a Walnut build is distributed under the GPL-3.0 and AGPL-3.0 terms together.

## GitHub Actions (Windows)

For the Windows app and the experimental checkpointed GitHub-hosted Walnut build, see [CI instructions](ci/README.md).
