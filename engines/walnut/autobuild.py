#!/usr/bin/env python3
# Copyright 2026 The FreeNut Authors
# SPDX-License-Identifier: AGPL-3.0-or-later
"""On-demand Walnut build that FreeNut can run for you.

The goal is the smallest possible bill for a source build:

  * it picks the newest ungoogled-chromium release whose Walnut patches still
    apply, checking that with a few downloaded files instead of a full source
    tree (tools/verify_patches.py), and falls back to the pinned release;
  * patches are applied with a drift-tolerant applier (fuzzpatch.py), required
    ones must apply, optional ports (Cromite/Thorium) are skipped if they do not;
  * the "lean" profile drops everything that costs hours but not behaviour
    (LTO, PGO, symbols, NaCl, CFI), runs at the lowest CPU/IO priority, sizes
    parallelism to RAM+swap, uses ccache/sccache when present;
  * every stage is resumable, sources are removed after a successful build.

Machine-readable mode (`--json`) prints one JSON object per line:
  {"type":"stage"|"progress"|"log"|"warn"|"done"|"error", ...}

Commands:
  info      host, tools, free space, estimate (JSON)
  resolve   choose the release to build (JSON)
  build     the whole pipeline
"""

from __future__ import annotations

import argparse
import fnmatch
import importlib.util
import json
import os
import platform
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))

import fuzzpatch  # noqa: E402
import windows_recovery  # noqa: E402

GITHUB_API = "https://api.github.com/repos/ungoogled-software/{repo}/releases?per_page=12"
PLATFORM_REPOS = {"win32": "ungoogled-chromium-windows", "darwin": "ungoogled-chromium-macos"}
# Relative share of the whole build per stage, for the overall progress bar.
WEIGHTS = {"resolve": 1, "uc": 1, "fetch": 9, "prune": 1, "patch": 2, "domsub": 2, "deps": 3,
           "gn": 1, "build": 74, "package": 3, "install": 2, "cleanup": 1}
# Rough cost of a lean build: CPU-hours of compiling (measured on x86-64 desktops).
LEAN_CORE_HOURS = 70
MIN_DISK_GB = {"lean": 40, "official": 60}
MIN_MEMORY_GB = 7  # RAM + swap; lld links need ~4-6 GB each
LEAN_GN = """\
# Lean profile: same behaviour as the official flags, built in a fraction of the time.
is_official_build=false
chrome_pgo_phase=0
use_thin_lto=false
is_cfi=false
use_debug_fission=false
treat_warnings_as_errors=false
# DevTools front-end: skip the TypeScript type check and bundling (minutes of
# CPU, no effect on behaviour). Undeclared args only produce a gn_unused warning.
optimize_webui=false
"""


def cache_env(work: Path, src: Path | None = None) -> dict[str, str]:
    """Environment that makes ccache/sccache effective for Chromium.

    The cache lives next to the work directory, not inside the sources, so it
    survives the clean-up after a successful build and the next release (a
    rebuild after a Chromium bump recompiles only what changed). Values the user
    already set are never overridden.
    """
    env: dict[str, str] = {}
    if shutil.which("ccache"):
        defaults = {
            "CCACHE_DIR": str(work / "ccache"),
            "CCACHE_MAXSIZE": "30G",
            "CCACHE_COMPILERCHECK": "content",
            "CCACHE_CPP2": "yes",
            "CCACHE_SLOPPINESS": "time_macros,include_file_mtime,include_file_ctime,pch_defines,locale",
            "CCACHE_COMPRESS": "1",
        }
        if src is not None:
            defaults["CCACHE_BASEDIR"] = str(src)
    elif shutil.which("sccache"):
        defaults = {"SCCACHE_DIR": str(work / "sccache"), "SCCACHE_CACHE_SIZE": "30G"}
    else:
        return env
    for key, value in defaults.items():
        if key not in os.environ:
            env[key] = value
    return env


class BuildError(Exception):
    def __init__(self, code: str, message: str = ""):
        super().__init__(message or code)
        self.code = code


# --------------------------------------------------------------------------- events

JSON_MODE = False
LOG_FILE: Path | None = None


def emit(kind: str, **fields) -> None:
    if JSON_MODE:
        print(json.dumps({"type": kind, **fields}, ensure_ascii=False), flush=True)
    else:
        text = fields.get("message") or fields.get("line") or fields.get("stage") or ""
        print(f"[{kind}] {text}", flush=True)
    if LOG_FILE and kind in ("log", "warn", "error", "stage"):
        with LOG_FILE.open("a", encoding="utf-8") as fh:
            fh.write(f"{kind}: {fields.get('message') or fields.get('line') or fields.get('stage')}\n")


class Progress:
    """Maps (stage, fraction) onto one overall percentage."""

    def __init__(self, stages: list[str]):
        self.stages = [s for s in stages if s in WEIGHTS]
        self.total = sum(WEIGHTS[s] for s in self.stages) or 1

    def pct(self, stage: str, fraction: float = 0.0) -> float:
        done = 0
        for s in self.stages:
            if s == stage:
                break
            done += WEIGHTS[s]
        weight = WEIGHTS.get(stage, 0)
        return round(100 * (done + weight * max(0.0, min(1.0, fraction))) / self.total, 1)


# --------------------------------------------------------------------------- host

def read_versions() -> dict[str, str]:
    import configparser
    cfg = configparser.ConfigParser()
    cfg.read(ROOT / "VERSIONS.ini")
    return dict(cfg["walnut"])


def host_os() -> str:
    return {"win32": "windows", "darwin": "macos"}.get(sys.platform, "linux")


def memory_mb() -> tuple[int, int]:
    """(RAM, swap) in MiB; zeros when unknown."""
    try:
        if sys.platform.startswith("linux"):
            info = {}
            for line in Path("/proc/meminfo").read_text().splitlines():
                key, _, rest = line.partition(":")
                info[key] = int(rest.split()[0]) // 1024
            return info.get("MemTotal", 0), info.get("SwapTotal", 0)
        if sys.platform == "win32":
            import ctypes

            class Status(ctypes.Structure):
                _fields_ = [("length", ctypes.c_ulong), ("load", ctypes.c_ulong),
                            ("total_phys", ctypes.c_ulonglong), ("avail_phys", ctypes.c_ulonglong),
                            ("total_page", ctypes.c_ulonglong), ("avail_page", ctypes.c_ulonglong),
                            ("total_virtual", ctypes.c_ulonglong), ("avail_virtual", ctypes.c_ulonglong),
                            ("ext", ctypes.c_ulonglong)]
            st = Status()
            st.length = ctypes.sizeof(Status)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st))  # type: ignore[attr-defined]
            ram = st.total_phys // 2**20
            return ram, max(0, st.total_page // 2**20 - ram)
        out = subprocess.run(["sysctl", "-n", "hw.memsize"], capture_output=True, text=True, check=False)
        return int(out.stdout.strip() or 0) // 2**20, 0
    except (OSError, ValueError):
        return 0, 0


def free_disk_gb(path: Path) -> float:
    probe = path
    while not probe.exists() and probe != probe.parent:
        probe = probe.parent
    return shutil.disk_usage(probe).free / 2**30


def recommended_jobs(cpus: int, ram_mb: int, swap_mb: int) -> int:
    """One compile job per ~2 GB of RAM (+ half of swap), never more than the CPUs."""
    if ram_mb <= 0:
        return max(1, cpus // 2)
    budget = ram_mb + swap_mb // 2
    return max(1, min(cpus, budget // 2048))


def concurrent_links(ram_mb: int, swap_mb: int) -> int:
    return max(1, min(4, (ram_mb + swap_mb // 2) // 8192))


def estimate_hours(jobs: int, profile: str) -> float:
    factor = 1.0 if profile == "lean" else 2.2
    return round(LEAN_CORE_HOURS * factor / max(1, jobs) * 1.15, 1)


def tool_versions() -> dict[str, str | None]:
    names = ["git", "patch", "ninja", "ccache", "sccache", "gperf", "bison", "flex", "pkg-config",
             "ionice", "nice"]
    out: dict[str, str | None] = {n: shutil.which(n) for n in names}
    out["python"] = sys.executable
    return out


def git_patch_binary() -> str | None:
    """`patch` from PATH or Git for Windows (usr/bin/patch.exe)."""
    found = shutil.which("patch")
    if found:
        return found
    git = shutil.which("git")
    if git:
        for rel in ("../usr/bin/patch.exe", "../../usr/bin/patch.exe"):
            cand = (Path(git).parent / rel).resolve()
            if cand.exists():
                return str(cand)
    return None


def preflight(work: Path, profile: str = "lean") -> dict:
    """Hard problems block the build, warnings are shown but do not."""
    ram, swap = memory_mb()
    cpus = os.cpu_count() or 1
    disk = free_disk_gb(work)
    tools = tool_versions()
    problems: list[dict] = []
    system = host_os()
    if sys.version_info < (3, 9):
        problems.append({"code": "PYTHON_OLD", "severity": "error", "detail": platform.python_version()})
    # A prepared tree can be resumed without reserving space for another full
    # source checkout; still leave substantial headroom for compilation/linking.
    try:
        pending = json.loads((work / "state.json").read_text(encoding="utf-8"))
        pending_version = pending.get("chromium", "")
        has_sources = bool(re.fullmatch(r"\d+(?:\.\d+){3}", pending_version) and
                           (work / pending_version / "platform" / "build" / "src" / "BUILD.gn").is_file())
    except (OSError, ValueError, TypeError, AttributeError):
        has_sources = False
    min_disk = 15 if has_sources else MIN_DISK_GB[profile]
    if disk < min_disk:
        problems.append({"code": "DISK", "severity": "error",
                         "detail": f"{disk:.0f} GB free, {min_disk} GB minimum for {'resume' if has_sources else 'new build'}"})
    elif has_sources and disk < MIN_DISK_GB[profile]:
        problems.append({"code": "DISK_LOW_RESUME", "severity": "warning",
                         "detail": f"{disk:.0f} GB free: resumed builds can still run out of disk"})
    if ram and (ram + swap) / 1024 < MIN_MEMORY_GB:
        problems.append({"code": "MEMORY", "severity": "error",
                         "detail": f"{(ram + swap) / 1024:.1f} GB RAM+swap, {MIN_MEMORY_GB} GB needed"})
    elif ram and ram < 8192:
        problems.append({"code": "MEMORY_LOW", "severity": "warning",
                         "detail": f"{ram / 1024:.1f} GB RAM, the build will lean on swap"})
    if system == "linux":
        for name in ("ninja", "gperf", "bison", "flex", "pkg-config"):
            if not tools.get(name):
                problems.append({"code": "TOOL_MISSING", "severity": "error", "detail": name})
        if not git_patch_binary():
            problems.append({"code": "TOOL_MISSING", "severity": "warning", "detail": "patch"})
        if platform.machine() not in ("x86_64", "AMD64", "aarch64"):
            problems.append({"code": "ARCH", "severity": "error", "detail": platform.machine()})
    else:
        if not tools.get("git"):
            problems.append({"code": "TOOL_MISSING", "severity": "error", "detail": "git"})
        if system == "windows":
            if not vcvars_found():
                problems.append({"code": "VISUAL_STUDIO", "severity": "error", "detail": "Visual Studio 2022"})
            if not seven_zip_found():
                problems.append({"code": "SEVEN_ZIP", "severity": "error", "detail": "7-Zip"})
            if long_paths_enabled() is False:
                problems.append({"code": "LONG_PATHS", "severity": "warning",
                                 "detail": "LongPathsEnabled=0 (MAX_PATH limit)"})
            if sys.version_info < (3, 11):
                problems.append({"code": "PYTHON_OLD", "severity": "error", "detail": platform.python_version()})
    jobs = recommended_jobs(cpus, ram, swap)
    return {"ok": not any(p["severity"] == "error" for p in problems), "problems": problems,
            "host": {"os": system, "arch": platform.machine(), "cpus": cpus, "ram_mb": ram,
                     "swap_mb": swap, "disk_free_gb": round(disk, 1), "work_dir": str(work)},
            "tools": tools, "jobs": jobs, "concurrent_links": concurrent_links(ram, swap),
            "estimate_hours": estimate_hours(jobs, profile), "profile": profile,
            "min_disk_gb": min_disk}


def vs_installed() -> bool:
    for base in (os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramFiles")):
        if base and (Path(base) / "Microsoft Visual Studio").exists():
            return True
    return False


def vcvars_found() -> bool:
    """Check all discovered or explicitly configured VS installs, not only the newest."""
    candidates = [Path(os.environ[k]) for k in ("GYP_MSVS_OVERRIDE_PATH", "vs2022_install", "vs2026_install", "VSINSTALLDIR") if os.environ.get(k)]
    vswhere = Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")) / \
        "Microsoft Visual Studio" / "Installer" / "vswhere.exe"
    if vswhere.exists():
        try:
            out = subprocess.run([str(vswhere), "-products", "*", "-prerelease", "-property", "installationPath"],
                                 capture_output=True, text=True, timeout=30, check=False).stdout
            candidates.extend(Path(line.strip()) for line in out.splitlines() if line.strip())
        except (OSError, subprocess.SubprocessError):
            pass
    return any((vs / "VC" / "Auxiliary" / "Build" / "vcvars64.bat").is_file() for vs in candidates)


def seven_zip_found() -> bool:
    """build.py unpacks some downloads with 7-Zip: PATH, registry or default folder."""
    if shutil.which("7z") or shutil.which("7z.exe"):
        return True
    try:
        import winreg  # type: ignore[import-not-found]
        for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
            for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
                try:
                    with winreg.OpenKey(hive, r"SOFTWARE\7-Zip", 0, winreg.KEY_READ | view) as key:
                        for name in ("Path64", "Path"):
                            try:
                                if (Path(winreg.QueryValueEx(key, name)[0]) / "7z.exe").exists():
                                    return True
                            except OSError:
                                continue
                except OSError:
                    continue
    except ImportError:
        pass
    return any((Path(base) / "7-Zip" / "7z.exe").exists()
               for base in (os.environ.get("ProgramFiles"), os.environ.get("ProgramFiles(x86)")) if base)


def long_paths_enabled() -> bool | None:
    """Windows: the MAX_PATH limit lifted (needed by the build scripts). None = unknown."""
    try:
        import winreg  # type: ignore[import-not-found]
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\FileSystem") as key:
            return int(winreg.QueryValueEx(key, "LongPathsEnabled")[0]) == 1
    except (ImportError, OSError, ValueError):
        return None


# --------------------------------------------------------------------------- platform repo prerequisites

PIP_REQ_RE = re.compile(r"pip3?\s+install\s+([A-Za-z0-9][A-Za-z0-9_.\-]*(?:[=<>~!]=?[A-Za-z0-9_.*]+)?)")
PIP_FALLBACK = ["httplib2==0.22.0", "clang"]


def readme_pip_requirements(repo: Path) -> list[str]:
    """The `pip install X` lines of the platform README: they name the Python
    modules its build.py imports (httplib2, clang), with the exact versions that
    release was tested with, so this follows every new release by itself."""
    readme = repo / "README.md"
    found: list[str] = []
    if readme.exists():
        for spec in PIP_REQ_RE.findall(readme.read_text(encoding="utf-8", errors="replace")):
            spec = spec.rstrip(".")
            if spec.lower() not in ("pip", "setuptools", "wheel") and spec not in found:
                found.append(spec)
    return found or list(PIP_FALLBACK)


def pip_spec_satisfied(spec: str) -> bool:
    """True when the module of a pip requirement is installed (and, for an exact
    `name==version` pin, at that version; other operators only need the module)."""
    import importlib.metadata as md
    match = re.match(r"\s*([A-Za-z0-9][A-Za-z0-9_.\-]*)\s*(?:==\s*([A-Za-z0-9_.*]+))?", spec)
    if not match:
        return False
    name, wanted = match.group(1), match.group(2) or ""
    if "*" in wanted or re.search(r"[<>~!]", spec[match.end():]):
        wanted = ""
    try:
        have = md.version(name)
    except md.PackageNotFoundError:
        return False
    return not wanted or have == wanted


def ensure_python_modules(repo: Path, progress: "Progress") -> list[str]:
    """Installs what build.py needs before the first long step: a missing module
    used to stop the build after fifteen minutes of source sync."""
    missing = [s for s in readme_pip_requirements(repo) if not pip_spec_satisfied(s)]
    if not missing:
        return []
    emit("log", line="installing Python modules build.py needs: " + ", ".join(missing))
    try:
        run_streaming([sys.executable, "-m", "pip", "install", "--disable-pip-version-check", *missing],
                      None, "uc", progress)
    except BuildError as exc:
        raise BuildError("PIP_FAILED", f"pip install {' '.join(missing)}: {exc}") from exc
    still = [s for s in missing if not pip_spec_satisfied(s)]
    if still:
        raise BuildError("PIP_FAILED", "pip install did not provide " + ", ".join(still))
    return missing


NINJA_EXTRA_TARGETS = ("chromedriver", "mini_installer")


def slim_platform_scripts(repo: Path) -> list[str]:
    """Lean profile on Windows: do not build `chromedriver` and `mini_installer`
    (Walnut ships the zip; FreeNut drives it over CDP) and let package.py live
    without the installer. Idempotent; returns what was changed."""
    changed: list[str] = []
    build_py = repo / "build.py"
    if build_py.exists():
        text = build_py.read_text(encoding="utf-8")
        new = text
        for target in NINJA_EXTRA_TARGETS:
            new = re.sub(rf"^[ \t]*ninja_commandline\.append\('{target}'\)[ \t]*\r?\n", "", new, flags=re.M)
        if new != text:
            build_py.write_text(new, encoding="utf-8")
            changed.append("build.py: no chromedriver/mini_installer targets")
    package_py = repo / "package.py"
    if package_py.exists():
        text = package_py.read_text(encoding="utf-8")
        old = "shutil.copyfile('build/src/out/Default/mini_installer.exe',"
        if old in text and "os.path.exists('build/src/out/Default/mini_installer.exe')" not in text:
            package_py.write_text(
                text.replace(old, "if os.path.exists('build/src/out/Default/mini_installer.exe'): " + old, 1),
                encoding="utf-8")
            changed.append("package.py: installer optional")
    return changed


def platform_source_ready(repo: Path) -> bool:
    """True when build.py got past cloning, patching and domain substitution.

    It creates `out/Default` right after those steps. From then on `--ci`
    resumes instead of redoing a fifteen-minute source sync. `--ci` skips
    writing args.gn when `out/Default` exists, so an `out/Default` without
    args.gn (a run that died in between, as on a missing Python module) is
    preserved and reported rather than deleting potentially valuable build data."""
    src = repo / "build" / "src"
    out = src / "out" / "Default"
    if not (src / "BUILD.gn").exists() or not out.exists():
        return False
    if not (out / "args.gn").exists():
        raise BuildError("INCOMPLETE_GN_CONFIG", f"Missing {out / 'args.gn'}; build data was preserved. Restore args.gn or move this directory aside before retrying.")
    return True


# --------------------------------------------------------------------------- versions

def http_json(url: str):
    req = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json",
                                               "User-Agent": "FreeNut-Walnut-autobuild"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return json.loads(resp.read())
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
            time.sleep(1 + attempt)
    return None


def version_key(tag: str) -> tuple[int, ...]:
    return tuple(int(x) for x in re.findall(r"\d+", tag))


def uc_tag_of(repo_tag: str, system: str) -> str:
    """Platform repository tags look like `157.0.8103.38-1.1`; the engine tag is `…-1`."""
    if system == "linux":
        return repo_tag
    return repo_tag.rsplit(".", 1)[0] if re.search(r"-\d+\.\d+$", repo_tag) else repo_tag


def chromium_of(uc_tag: str) -> str:
    return uc_tag.split("-", 1)[0]


def list_releases(system: str, limit: int = 8) -> list[dict]:
    """Newest-first [{repo_tag, uc_tag, chromium}] from GitHub; [] when offline."""
    repo = PLATFORM_REPOS.get(sys.platform, "ungoogled-chromium")
    data = http_json(GITHUB_API.format(repo=repo))
    out = []
    for rel in data or []:
        tag = rel.get("tag_name", "")
        if rel.get("draft") or rel.get("prerelease") or not re.fullmatch(r"\d+(\.\d+){3}-\d+(\.\d+)?", tag):
            continue
        uc = uc_tag_of(tag, system)
        out.append({"repo_tag": tag, "uc_tag": uc, "chromium": chromium_of(uc)})
    out.sort(key=lambda r: version_key(r["repo_tag"]), reverse=True)
    return out[:limit]


def pinned_release(system: str) -> dict:
    ver = read_versions()
    uc = ver["ungoogled_chromium"]
    repo_tag = ver.get(f"ungoogled_chromium_{system}", uc if system == "linux" else uc + ".1")
    return {"repo_tag": repo_tag, "uc_tag": uc, "chromium": ver["chromium"]}


def check_release(rel: dict, cache: Path, rebase_out: Path | None = None) -> dict:
    import verify_patches
    return verify_patches.verify(rel["chromium"], rel["uc_tag"], cache, rebase_out=rebase_out,
                                 log=lambda _l: None)


def resolve_version(choice: str, cache: Path, system: str, max_tries: int = 4,
                    check=check_release, releases=list_releases) -> dict:
    """choice: 'auto' | 'pinned' | an ungoogled-chromium tag. Returns the chosen release
    plus `checked`: what was tried and why it was rejected."""
    pinned = pinned_release(system)
    checked: list[dict] = []

    def attempt(rel: dict) -> bool:
        try:
            res = check(rel, cache)
        except Exception as exc:  # network trouble must not hide the pinned fallback
            checked.append({**rel, "ok": False, "reason": f"check failed: {exc}"})
            return False
        failed = [p["name"] for p in res.get("patches", []) if p["status"] == "failed" and p["kind"] == "required"]
        reason = res.get("fatal") or ("required patches fail: " + ", ".join(failed) if failed else "")
        checked.append({**rel, "ok": res.get("ok", False), "reason": reason,
                        "patches": res.get("patches", [])})
        return bool(res.get("ok"))

    if choice == "pinned":
        return {**pinned, "reason": "pinned", "checked": checked}
    if choice not in ("auto", ""):
        rel = next((r for r in releases(system, 12) if choice in (r["uc_tag"], r["repo_tag"])), None)
        rel = rel or {"repo_tag": choice if system == "linux" else choice + ".1", "uc_tag": choice,
                      "chromium": chromium_of(choice)}
        if not attempt(rel):
            raise BuildError("VERSION_INCOMPATIBLE", checked[-1]["reason"])
        return {**rel, "reason": "requested", "checked": checked}
    floor = version_key(pinned["uc_tag"])[:1]
    for rel in releases(system, 12)[:max_tries]:
        if version_key(rel["uc_tag"])[:1] < floor:
            continue
        if rel["uc_tag"] == pinned["uc_tag"]:
            break
        if attempt(rel):
            return {**rel, "reason": "latest compatible", "checked": checked}
    return {**pinned, "reason": "pinned fallback" if checked else "pinned", "checked": checked}


# --------------------------------------------------------------------------- processes

CHILD: subprocess.Popen | None = None


def low_priority_cmd(cmd: list[str]) -> list[str]:
    if os.name == "nt":
        return cmd
    prefix = []
    if shutil.which("nice"):
        prefix += ["nice", "-n", "19"]
    if shutil.which("ionice"):
        prefix += ["ionice", "-c3"]
    return prefix + cmd


NINJA_RE = re.compile(r"^\[(\d+)/(\d+)\]")
# Lines that usually name the real cause of a failed step, and wrapper noise to skip.
ERROR_LINE_RE = re.compile(r"error|fatal|failed|not recognized|cannot|can't|no such|not found|"
                           r"traceback|exception|denied|ninja:|exit status|exit code", re.I)
WRAPPER_NOISE_RE = re.compile(r"'cmd\.exe', '/k'|^\s+File \"|^\s{4,}\S")


def failure_summary(cmd: list, code: int, tail: list[str]) -> str:
    """Message for a failed step. A wrapper (build.py -> cmd.exe -> bootstrap) prints its own
    traceback last, which pushed the real error out of the visible tail; list the lines that
    look like the cause first, then the plain end of the output."""
    hits: list[str] = []
    for line in tail:
        if ERROR_LINE_RE.search(line) and not WRAPPER_NOISE_RE.search(line) and line not in hits:
            hits.append(line)
    parts = [f"{Path(str(cmd[0])).name} exited with {code}"]
    if hits:
        parts += ["-- likely cause:"] + [h[:300] for h in hits[-12:]]
    parts += ["-- end of output:"] + [t[:300] for t in tail[-12:]]
    if LOG_FILE:
        parts.append(f"-- full log: {LOG_FILE}")
    return "\n".join(parts)


def run_streaming(cmd: list[str], cwd: Path | None, stage: str, progress: Progress,
                  low_priority: bool = False, env: dict | None = None) -> None:
    """Runs `cmd`, turning ninja's [n/m] lines into progress events."""
    global CHILD
    emit("log", line="+ " + " ".join(map(str, cmd)))
    if low_priority:
        cmd = low_priority_cmd(cmd)
    kwargs: dict = {}
    if os.name == "nt":
        kwargs["creationflags"] = 0x00004000 if low_priority else 0  # BELOW_NORMAL_PRIORITY_CLASS
    else:
        kwargs["start_new_session"] = True
    merged = windows_recovery.merged_environment(os.environ, env or {})
    CHILD = subprocess.Popen([str(c) for c in cmd], cwd=cwd, stdout=subprocess.PIPE,
                             stderr=subprocess.STDOUT, text=True, errors="replace", env=merged, **kwargs)
    assert CHILD.stdout is not None
    last = 0.0
    lines = 0
    tail: list[str] = []
    early_errors: list[str] = []
    for line in CHILD.stdout:
        line = line.rstrip("\r\n")
        lines += 1
        tail = (tail + [line])[-200:]
        if ERROR_LINE_RE.search(line) and not WRAPPER_NOISE_RE.search(line) and len(early_errors) < 30:
            early_errors.append(line)
        m = NINJA_RE.match(line)
        if m:
            now = time.monotonic()
            if now - last > 2:
                n, total = int(m.group(1)), int(m.group(2))
                emit("progress", stage=stage, pct=progress.pct(stage, n / max(1, total)),
                     detail=f"{n}/{total}")
                last = now
            if LOG_FILE and lines % 50 == 0:
                with LOG_FILE.open("a", encoding="utf-8") as fh:
                    fh.write(line + "\n")
            continue
        emit("log", line=line)
    code = CHILD.wait()
    CHILD = None
    if code != 0:
        raise BuildError("COMMAND_FAILED", failure_summary(cmd, code, early_errors + tail))


def kill_child(*_args) -> None:
    child = CHILD
    if child and child.poll() is None:
        try:
            if os.name == "nt":
                subprocess.run(["taskkill", "/PID", str(child.pid), "/T", "/F"], check=False,
                               capture_output=True)
            else:
                os.killpg(os.getpgid(child.pid), signal.SIGTERM)
        except OSError:
            pass
    emit("error", code="CANCELLED", message="cancelled")
    os._exit(130)


# --------------------------------------------------------------------------- build helpers

def ensure_python3_alias(python_exe: Path) -> Path | None:
    """The platform README wants a copy named python3.exe beside python.exe: Chromium's GN
    actions run `python3`, and on a clean Windows `python3` is otherwise the Store stub."""
    if python_exe.name.lower() != "python.exe":
        return None
    alias = python_exe.with_name("python3.exe")
    if not alias.exists():
        try:
            shutil.copy2(python_exe, alias)
        except OSError:
            return None
    return alias


def platform_build_env(repo: Path, python_exe: Path, base_path: str, sep: str = os.pathsep) -> dict[str, str]:
    """Environment for the platform build.py. Its GN bootstrap runs `ninja` and its GN actions
    run `python3` from PATH, neither of which a fresh Windows has: use the interpreter we run
    on and the ninja that ships inside the Chromium sources (put first so the Store stub of
    python3 and any foreign ninja cannot win)."""
    ninja_dir = repo / "build" / "src" / "third_party" / "ninja"
    ninja = ninja_dir / ("ninja.exe" if os.name == "nt" else "ninja")
    path = sep.join([str(python_exe.parent), str(ninja_dir), base_path])
    return {"PATH": path, "NINJA": str(ninja)}


def load_build_py():
    spec = importlib.util.spec_from_file_location("walnut_build_py", ROOT / "build.py")
    mod = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
    spec.loader.exec_module(mod)  # type: ignore[union-attr]
    return mod


def read_series(series: Path) -> list[str]:
    out = []
    for line in series.read_text().splitlines():
        line = line.split("#", 1)[0].strip()
        if line:
            out.append(line)
    return out


def kind_of(name: str) -> str:
    policy = json.loads((ROOT / "patches" / "policy.json").read_text())
    return "optional" if any(fnmatch.fnmatch(name, p) for p in policy.get("optional", [])) else "required"


def apply_walnut_patches(src: Path, patches_dir: Path, max_fuzz: int = 2) -> dict:
    """Applies Walnut's series to the real tree. Returns the report for walnut-build.json."""
    report: dict = {"applied": [], "skipped": [], "warnings": []}
    for rel in read_series(patches_dir / "series"):
        text = (patches_dir / rel).read_text()
        rep = fuzzpatch.apply_patch_text(src, text, name=rel, max_fuzz=max_fuzz)
        entry = {"name": rel, "status": rep.quality if rep.ok else "failed", "problems": rep.problems()}
        if rep.ok:
            report["applied"].append(entry)
            if rep.quality != "exact":
                emit("warn", message=f"{rel}: applied with {rep.quality}")
        elif kind_of(rel) == "optional":
            report["skipped"].append(entry)
            emit("warn", message=f"{rel}: skipped (does not apply to this release)")
        else:
            raise BuildError("PATCH_FAILED", f"{rel}: " + "; ".join(rep.problems()[:4]))
    return report


def apply_uc_patches(uc: Path, src: Path, progress: Progress) -> None:
    patch_bin = git_patch_binary()
    if patch_bin:
        run_streaming([sys.executable, uc / "utils/patches.py", "apply", src, uc / "patches"], None,
                      "patch", progress, env={"PATH": os.environ.get("PATH", "") + os.pathsep + str(Path(patch_bin).parent)})
        return
    for rel in read_series(uc / "patches" / "series"):
        rep = fuzzpatch.apply_patch_text(src, (uc / "patches" / rel).read_text(), name=rel, max_fuzz=0)
        if not rep.ok:
            raise BuildError("PATCH_FAILED", f"ungoogled-chromium {rel}: " + "; ".join(rep.problems()[:3]))


def write_args_gn(build_py, uc: Path, out: Path, profile: str, jobs_info: dict, extra: list[str]) -> list[str]:
    """Writes args.gn; returns the lines Walnut added (for the report)."""
    ns = argparse.Namespace(x86_level="", o3=False, import_instr_limit=0, target_cpu=None,
                            clang_base_path=None, rust_sysroot=None, gn_arg=[])
    base = build_py.gn_args(uc, ns).splitlines()
    lines = list(base)
    if profile == "lean":
        lines += LEAN_GN.splitlines()
    cc = shutil.which("ccache") or shutil.which("sccache")
    if cc:
        lines.append(f'cc_wrapper="{Path(cc).name}"')
    lines.append(f"concurrent_links={jobs_info['concurrent_links']}")
    lines += extra
    dedup: dict[str, str] = {}
    for line in lines:
        line = build_py.strip_gn_comment(line)
        if "=" in line:
            k, v = (x.strip() for x in line.split("=", 1))
            dedup[k] = v
    out.mkdir(parents=True, exist_ok=True)
    (out / "args.gn").write_text("# Generated by engines/walnut/autobuild.py\n"
                                 + "\n".join(f"{k}={v}" for k, v in dedup.items()) + "\n")
    return [f"{k}={v}" for k, v in dedup.items()]


GN_UNUSED_RE = re.compile(r'The variable "([A-Za-z0-9_]+)" was set as a build argument')


def parse_gn_unused(output: str) -> list[str]:
    return sorted(set(GN_UNUSED_RE.findall(output)))


def stamp_path(work: Path, stage: str) -> Path:
    return work / f".stamp-{stage}"


def write_report(dest: Path, report: dict) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    (dest / "walnut-build.json").write_text(json.dumps(report, indent=2, ensure_ascii=False))


def install_tree(staged: Path, install_dir: Path) -> None:
    """Replaces install_dir with staged atomically enough for a crash not to lose the old build."""
    backup = install_dir.with_name(install_dir.name + ".old")
    shutil.rmtree(backup, ignore_errors=True)
    install_dir.parent.mkdir(parents=True, exist_ok=True)
    if install_dir.exists():
        install_dir.rename(backup)
    try:
        shutil.move(str(staged), str(install_dir))
    except OSError:
        if backup.exists() and not install_dir.exists():
            backup.rename(install_dir)
        raise
    shutil.rmtree(backup, ignore_errors=True)


# --------------------------------------------------------------------------- pipelines

def build_linux(args, rel: dict, work: Path, progress: Progress, report: dict) -> Path:
    bp = load_build_py()
    chromium, tag = rel["chromium"], rel["uc_tag"]
    root = work / chromium
    root.mkdir(parents=True, exist_ok=True)
    src = root / "src"
    out = src / "out" / "Walnut"
    py = sys.executable
    info = preflight(work, args.profile)

    def todo(stage: str) -> bool:
        return not stamp_path(root, stage).exists()

    def done(stage: str) -> None:
        stamp_path(root, stage).touch()

    def begin(stage: str) -> None:
        emit("stage", stage=stage, pct=progress.pct(stage), message=stage)

    if stamp_path(root, "patch-started").exists() and todo("patch"):
        emit("warn", message="previous run stopped while patching; unpacking the sources again")
        shutil.rmtree(src, ignore_errors=True)
        for s in ("fetch", "prune", "patch-started"):
            stamp_path(root, s).unlink(missing_ok=True)

    begin("uc")
    uc = bp.ensure_uc(root, args.uc_dir, tag)
    cache = root / "download_cache"
    if todo("fetch"):
        begin("fetch")
        cache.mkdir(exist_ok=True)
        run_streaming([py, uc / "utils/downloads.py", "retrieve", "-c", cache, "-i", uc / "downloads.ini"], None, "fetch", progress)
        run_streaming([py, uc / "utils/downloads.py", "unpack", "-c", cache, "-i", uc / "downloads.ini", "--", src], None, "fetch", progress)
        done("fetch")
    if todo("prune"):
        begin("prune")
        run_streaming([py, uc / "utils/prune_binaries.py", src, uc / "pruning.list"], None, "prune", progress)
        done("prune")
    if todo("patch"):
        begin("patch")
        stamp_path(root, "patch-started").touch()
        apply_uc_patches(uc, src, progress)
        report.update(apply_walnut_patches(src, ROOT / "patches"))
        (root / "patch-report.json").write_text(json.dumps(report))
        done("patch")
    elif (root / "patch-report.json").exists():
        report.update(json.loads((root / "patch-report.json").read_text()))
    if todo("domsub"):
        begin("domsub")
        run_streaming([py, uc / "utils/domain_substitution.py", "apply", "-r", uc / "domain_regex.list",
                       "-f", uc / "domain_substitution.list", "-c", root / "domsubcache.tar.gz", src], None, "domsub", progress)
        done("domsub")
    if todo("deps"):
        begin("deps")
        # Toolchain downloads Chromium normally does in gclient hooks. Best effort:
        # a missing hook only matters if the toolchain is not installed already.
        for hook in (["tools/clang/scripts/update.py"], ["tools/rust/update_rust.py"],
                     ["build/linux/sysroot_scripts/install-sysroot.py", "--arch=amd64"]):
            if (src / hook[0]).exists():
                try:
                    run_streaming([py, src / hook[0], *hook[1:]], src, "deps", progress)
                except BuildError as exc:
                    emit("warn", message=f"{hook[0]}: {exc}")
        done("deps")
    begin("gn")
    report["gn_args"] = write_args_gn(bp, uc, out, args.profile, info, args.gn_arg or [])
    gn = out / "gn"
    if not gn.exists():
        run_streaming([py, src / "tools/gn/bootstrap/bootstrap.py", "--skip-generate-buildfiles",
                       "-j", str(args.jobs or info["jobs"]), "-o", gn], None, "gn", progress)
    probe = subprocess.run([str(gn), "gen", str(out)], cwd=src, capture_output=True, text=True, check=False)
    if probe.returncode != 0:
        raise BuildError("GN_FAILED", (probe.stdout + probe.stderr)[-1500:])
    report["gn_unused"] = parse_gn_unused(probe.stdout + probe.stderr)
    if report["gn_unused"]:
        emit("warn", message="GN args this release no longer declares: " + ", ".join(report["gn_unused"]))
    begin("build")
    jobs = args.jobs or info["jobs"]
    run_streaming(["ninja", "-C", out, "-j", str(jobs), "chrome", "chrome_sandbox"], src, "build", progress,
                  low_priority=True, env=cache_env(work, src))
    begin("package")
    archive = bp.package_linux(out, root / "dist", chromium)
    staged = root / "dist" / archive.name.removesuffix(".tar.xz")
    return staged


def build_platform(args, rel: dict, work: Path, progress: Progress, report: dict) -> Path:
    """Windows and macOS: drive the ungoogled-chromium platform repository."""
    bp = load_build_py()
    system = host_os()
    root = work / rel["chromium"]
    root.mkdir(parents=True, exist_ok=True)
    repo = root / "platform"

    def begin(stage: str) -> None:
        emit("stage", stage=stage, pct=progress.pct(stage), message=stage)

    begin("uc")
    if not (repo / "build.py").exists():
        if repo.exists() and any(repo.iterdir()):
            raise BuildError("INCOMPLETE_PLATFORM", f"{repo} is not empty but build.py is missing. Files were preserved; move the directory aside before retrying.")
        run_streaming(["git", "clone", "--depth", "1", "--branch", rel["repo_tag"], "--recurse-submodules",
                       "--shallow-submodules", f"https://github.com/ungoogled-software/{PLATFORM_REPOS[sys.platform]}.git",
                       repo], None, "uc", progress)
    prereqs = ensure_python_modules(repo, progress)
    if prereqs:
        report["pip_installed"] = prereqs
    begin("patch")
    rebased = root / "rebased"
    shutil.rmtree(rebased, ignore_errors=True)
    import verify_patches
    res = verify_patches.verify(rel["chromium"], rel["uc_tag"], work / "verify-cache", rebase_out=rebased,
                                log=lambda _l: None)
    if not res["ok"]:
        raise BuildError("PATCH_FAILED", res.get("fatal") or "required Walnut patches do not apply")
    report["applied"] = [p for p in res["patches"] if p["status"] != "failed"]
    report["skipped"] = [p for p in res["patches"] if p["status"] == "failed"]
    extra = (LEAN_GN if args.profile == "lean" else "") + "\n".join(args.gn_arg or [])
    resume = platform_source_ready(repo)
    if resume:
        emit("log", line="sources are already prepared: resuming the compile (build.py --ci)")
    elif (repo / "build" / "src").exists():
        raise BuildError("INCOMPLETE_SOURCE", f"Incomplete source tree at {repo / 'build' / 'src'}. Files preserved; move it aside before restarting preparation.")
    bp.inject(repo, patches_root=rebased, extra_flags=extra)
    if args.profile == "lean":
        report["slimmed"] = slim_platform_scripts(repo)
    report["gn_args"] = []
    begin("build")
    build_cmd = [sys.executable, "build.py"]
    ram, swap = memory_mb()
    jobs = args.jobs or recommended_jobs(os.cpu_count() or 1, ram, swap)
    if jobs:
        build_cmd += ["-j", str(jobs)]
    if resume:
        build_cmd.append("--ci")
    env = cache_env(work)
    if os.name == "nt":
        ensure_python3_alias(Path(sys.executable))
    env.update(platform_build_env(repo, Path(sys.executable), os.environ.get("PATH", "")))
    selected = None
    if os.name == "nt":
        try:
            selected = windows_recovery.find_visual_studio(os.environ)
            if selected:
                vs, toolset, vs_year = selected
                env = windows_recovery.clean_environment(os.environ, env, vs, vs_year)
                windows_recovery.patch_platform(repo / "build.py", toolset, lambda m: emit("warn", message=m))
                emit("log", line=f"Selected Visual Studio {vs}; MSVC {toolset} with ATL")
                if resume:
                    windows_recovery.prepare_source(repo, toolset, args.profile == "lean", env, lambda m: emit("warn", message=m))
            else:
                emit("warn", message="No modern MSVC with ATL detected; continuing with the platform defaults. Install MSVC and C++ ATL if compilation fails.")
        except windows_recovery.RecoveryError as exc:
            raise BuildError("WINDOWS_RECOVERY", str(exc)) from exc
    recovered = False
    for attempt in range(9):
        try:
            run_streaming(build_cmd, repo, "build", progress, low_priority=True, env=env)
            break
        except BuildError as exc:
            # --ci stops ninja after 3.5 h with exit 124; ninja is incremental, so go on.
            if "exited with 124" in str(exc) and "--ci" in build_cmd:
                emit("log", line="build slice finished (CI time limit): continuing")
                continue
            if selected and not recovered and (repo / "build" / "src" / "out" / "Default" / "gn.exe").is_file():
                recovered = True
                emit("warn", message="Build failed; checking Windows toolset and GN configuration before one safe retry. Sources are retained.")
                try:
                    windows_recovery.prepare_source(repo, selected[1], args.profile == "lean", env, lambda m: emit("warn", message=m))
                except windows_recovery.RecoveryError as recovery_error:
                    raise BuildError("WINDOWS_RECOVERY", f"{exc}\nRecovery stopped: {recovery_error}") from recovery_error
                if "--ci" not in build_cmd:
                    build_cmd.append("--ci")
                continue
            raise
    else:
        raise BuildError("BUILD_TIMEOUT", "Build exceeded the retry limit. Sources and outputs were preserved; retry to resume.")
    begin("package")
    run_streaming([sys.executable, "package.py"], repo, "package", progress)
    zips = sorted(repo.glob("**/*.zip"), key=lambda p: p.stat().st_mtime, reverse=True)
    zips = [z for z in zips if "ungoogled-chromium" in z.name.lower() or "walnut" in z.name.lower()] or zips
    if not zips:
        raise BuildError("NO_PACKAGE", "package.py produced no archive")
    staged = root / "dist" / "walnut"
    shutil.rmtree(staged, ignore_errors=True)
    staged.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zips[0]) as zf:
        zf.extractall(staged)
    return staged


def cmd_build(args) -> int:
    global LOG_FILE
    work = args.work_dir.resolve()
    work.mkdir(parents=True, exist_ok=True)
    LOG_FILE = work / "build.log"
    system = host_os()
    stages = ["resolve", "uc", "fetch", "prune", "patch", "domsub", "deps", "gn", "build", "package", "install", "cleanup"]
    progress = Progress(stages if system == "linux" else ["resolve", "uc", "patch", "build", "package", "install", "cleanup"])
    started = time.time()
    signal.signal(signal.SIGTERM, kill_child)
    signal.signal(signal.SIGINT, kill_child)
    try:
        pre = preflight(work, args.profile)
        emit("preflight", **pre)
        if not pre["ok"] and not args.ignore_preflight:
            first = next(p for p in pre["problems"] if p["severity"] == "error")
            raise BuildError("PREFLIGHT_" + first["code"], first["detail"])
        emit("stage", stage="resolve", pct=0, message="resolve")
        state_file = work / "state.json"
        rel = None
        if state_file.exists() and args.version in ("auto", "") and not args.fresh:
            prev = json.loads(state_file.read_text())
            if (work / prev.get("chromium", "-")).exists():
                rel = prev
                emit("log", line=f"resuming the unfinished build of {rel['chromium']}")
        if rel is None:
            rel = resolve_version(args.version, work / "verify-cache", system)
            for c in rel.get("checked", []):
                emit("log", line=f"checked {c['uc_tag']}: {'compatible' if c['ok'] else c['reason']}")
            state_file.write_text(json.dumps({k: rel[k] for k in ("repo_tag", "uc_tag", "chromium")}))
        emit("resolved", uc_tag=rel["uc_tag"], chromium=rel["chromium"], reason=rel.get("reason", ""))
        report: dict = {"chromium": rel["chromium"], "ungoogled_chromium": rel["uc_tag"],
                        "walnut_revision": read_versions().get("walnut_revision", "1"),
                        "profile": args.profile, "selection": rel.get("reason", ""),
                        "rejected": [{"uc_tag": c["uc_tag"], "reason": c["reason"]} for c in rel.get("checked", []) if not c["ok"]]}
        if args.dry_run:
            emit("done", version=rel["chromium"], dry_run=True, report=report)
            return 0
        staged = (build_linux if system == "linux" else build_platform)(args, rel, work, progress, report)
        emit("stage", stage="install", pct=progress.pct("install"), message="install")
        report["built_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        report["duration_minutes"] = round((time.time() - started) / 60)
        write_report(staged, report)
        target = args.install_root / rel["chromium"]
        install_tree(staged, target)
        emit("stage", stage="cleanup", pct=progress.pct("cleanup"), message="cleanup")
        if not args.keep_sources:
            shutil.rmtree(work / rel["chromium"], ignore_errors=True)
        # A retained tree is reusable, but a successful build is no longer unfinished.
        # Clearing state permits auto mode to look for newer releases on the next run.
        state_file.unlink(missing_ok=True)
        emit("done", version=rel["chromium"], path=str(target), report=report)
        return 0
    except BuildError as exc:
        emit("error", code=exc.code, message=str(exc))
        return 1
    except Exception as exc:  # noqa: BLE001 - the app shows the message
        emit("error", code="UNEXPECTED", message=f"{type(exc).__name__}: {exc}")
        return 1


def cmd_info(args) -> int:
    work = args.work_dir.resolve()
    info = preflight(work, args.profile)
    info["pinned"] = read_versions()
    print(json.dumps(info, ensure_ascii=False))
    return 0


def cmd_resolve(args) -> int:
    rel = resolve_version(args.version, args.work_dir / "verify-cache", host_os())
    rel["checked"] = [{k: v for k, v in c.items() if k != "patches"} for c in rel.get("checked", [])]
    print(json.dumps(rel, ensure_ascii=False))
    return 0


def main(argv: list[str] | None = None) -> int:
    global JSON_MODE
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0],
                                 formatter_class=argparse.RawDescriptionHelpFormatter,
                                 epilog="\n".join(__doc__.splitlines()[1:]))
    ap.add_argument("command", choices=["info", "resolve", "build"])
    ap.add_argument("--work-dir", type=Path, default=ROOT / "build", help="scratch space (needs 40+ GB)")
    ap.add_argument("--install-root", type=Path, default=ROOT / "dist",
                    help="<FreeNut data>/binaries/walnut; the build lands in <root>/<chromium version>")
    ap.add_argument("--version", default="auto", help="auto | pinned | ungoogled-chromium tag")
    ap.add_argument("--profile", choices=["lean", "official"], default="lean")
    ap.add_argument("--jobs", type=int, default=0, help="0 = from RAM and CPUs")
    ap.add_argument("--uc-dir", type=Path)
    ap.add_argument("--gn-arg", action="append")
    ap.add_argument("--keep-sources", action="store_true")
    ap.add_argument("--fresh", action="store_true", help="do not resume an unfinished build")
    ap.add_argument("--dry-run", action="store_true", help="resolve and check patches only")
    ap.add_argument("--ignore-preflight", action="store_true")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)
    if args.jobs < 0 or args.jobs > 256:
        ap.error("--jobs must be 0 (automatic) or between 1 and 256")
    JSON_MODE = args.json
    return {"info": cmd_info, "resolve": cmd_resolve, "build": cmd_build}[args.command](args)


if __name__ == "__main__":
    sys.exit(main())
