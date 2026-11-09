#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Verify that Walnut patches apply on top of a Chromium + ungoogled-chromium release.

Building Chromium needs a big machine, but checking that every patch still
applies does not. This tool:

  1. collects every file touched by Walnut's patch series,
  2. downloads only those files from the pinned Chromium tag (and V8 for v8/),
  3. replays ungoogled-chromium's hunks for the same files (series order),
  4. applies Walnut's series on top with the same drift-tolerant applier the
     on-demand build uses (fuzzpatch.py) and reports exact/offset/fuzz/failed.

Any release can be checked, not just the pinned one:
  tools/verify_patches.py --chromium 157.0.8103.38 --uc-tag 157.0.8103.38-1

Usage:
  tools/verify_patches.py                 # verify, exit 1 on failure
  tools/verify_patches.py --keep out/tree # keep the patched tree for authoring
"""

from __future__ import annotations

import argparse
import concurrent.futures as cf
import configparser
import io
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import fuzzpatch  # noqa: E402
CHROMIUM_RAW = "https://raw.githubusercontent.com/chromium/chromium/{rev}/{path}"
V8_RAW = "https://raw.githubusercontent.com/v8/v8/{rev}/{path}"
UC_TARBALL = (
    "https://github.com/ungoogled-software/ungoogled-chromium/archive/refs/tags/{tag}.tar.gz"
)


def read_versions() -> dict[str, str]:
    cfg = configparser.ConfigParser()
    cfg.read(ROOT / "VERSIONS.ini")
    return dict(cfg["walnut"])


def http_get(url: str, retries: int = 4) -> bytes | None:
    for attempt in range(retries):
        try:
            with urllib.request.urlopen(url, timeout=60) as resp:
                return resp.read()
        except urllib.error.HTTPError as err:
            if err.code == 404:
                return None
            time.sleep(1 + attempt * 2)
        except (urllib.error.URLError, TimeoutError):
            time.sleep(1 + attempt * 2)
    raise RuntimeError(f"failed to download {url}")


def read_series(series: Path) -> list[Path]:
    out = []
    for line in series.read_text().splitlines():
        line = line.split("#", 1)[0].strip()
        if line:
            out.append(series.parent / line)
    return out


FILE_HDR = re.compile(r"^--- (\S+)")


def split_patch(text: str) -> list[tuple[str, bool, str]]:
    """Split a unified diff into (path, is_new_file, chunk) per file."""
    lines = text.splitlines(keepends=True)
    starts = []
    for i in range(len(lines) - 1):
        if lines[i].startswith("--- ") and lines[i + 1].startswith("+++ "):
            starts.append(i)
    out = []
    for n, start in enumerate(starts):
        end = starts[n + 1] if n + 1 < len(starts) else len(lines)
        # drop trailing git headers that belong to the next file
        chunk = lines[start:end]
        while chunk and not (
            chunk[-1].startswith((" ", "+", "-", "\\", "@@")) or chunk[-1] == "\n"
        ):
            chunk.pop()
        old = lines[start][4:].split("\t")[0].strip()
        new = lines[start + 1][4:].split("\t")[0].strip()
        path = new[2:] if new.startswith("b/") else new
        if new == "/dev/null":
            path = old[2:] if old.startswith("a/") else old
        out.append((path, old == "/dev/null", "".join(chunk)))
    return out


def fetch_uc(tag: str, cache: Path) -> Path:
    dest = cache / f"ungoogled-chromium-{tag}"
    if (dest / "patches" / "series").exists():
        return dest
    data = http_get(UC_TARBALL.format(tag=tag))
    if data is None:
        raise RuntimeError(f"ungoogled-chromium tag {tag} not found")
    with tarfile.open(fileobj=io.BytesIO(data)) as tar:
        tar.extractall(cache, filter="data")
    return dest


def v8_revision(chromium: str, cache: Path) -> str:
    f = cache / f"DEPS-{chromium}"
    if not f.exists():
        data = http_get(CHROMIUM_RAW.format(rev=chromium, path="DEPS"))
        f.write_bytes(data or b"")
    m = re.search(r"'v8_revision':\s*'([0-9a-f]+)'", f.read_text())
    if not m:
        raise RuntimeError("cannot find v8_revision in Chromium DEPS")
    return m.group(1)


def fetch_file(path: str, chromium: str, v8rev: str, cache: Path) -> bytes | None:
    key = cache / "src" / chromium / path
    missing = key.with_name(key.name + ".404")
    if key.exists():
        return key.read_bytes()
    if missing.exists():
        return None
    if path.startswith("v8/"):
        url = V8_RAW.format(rev=v8rev, path=path[3:])
    else:
        url = CHROMIUM_RAW.format(rev=chromium, path=path)
    data = http_get(url)
    key.parent.mkdir(parents=True, exist_ok=True)
    if data is None:
        missing.write_text("")
        return None
    key.write_bytes(data)
    return data


def _read(path: Path) -> list[str] | None:
    if not path.is_file():
        return None
    return path.read_text(encoding="utf-8", errors="surrogateescape").split("\n")


def _diff(path: str, old: list[str] | None, new: list[str] | None) -> str:
    import difflib
    a = "/dev/null" if old is None else f"a/{path}"
    b = "/dev/null" if new is None else f"b/{path}"
    lines = difflib.unified_diff(old or [], new or [], a, b, n=3, lineterm="")
    out = []
    for line in lines:
        out.append(line + "\n")
    return "".join(out)


def read_policy() -> dict:
    import json
    path = ROOT / "patches" / "policy.json"
    return json.loads(path.read_text()) if path.exists() else {}


def classify(name: str, policy: dict) -> str:
    """'required' unless the patch matches an optional pattern of policy.json."""
    import fnmatch
    for pattern in policy.get("optional", []):
        if fnmatch.fnmatch(name, pattern):
            return "optional"
    return "required"


def verify(chromium: str, uc_tag: str, cache: Path, series: Path | None = None,
           uc_dir: Path | None = None, keep: Path | None = None,
           max_fuzz: int | None = None, log=print, rebase_out: Path | None = None) -> dict:
    """Dry-runs Walnut's patch series on a Chromium release.

    Returns {"ok", "chromium", "uc_tag", "patches": [{name, kind, status,
    problems}], "fatal"}; `ok` means every *required* patch applies.

    With `rebase_out`, also writes rebased copies of the patches that applied
    (exact line numbers and context for this release, no fuzz needed) plus a
    `series` file there. Platform repositories (ungoogled-chromium-windows,
    -macos) apply patches with plain GNU patch; feeding them rebased patches
    keeps Walnut working when Chromium moved code around.
    """
    policy = read_policy()
    series = series or ROOT / "patches" / "series"
    max_fuzz = policy.get("max_fuzz", 2) if max_fuzz is None else max_fuzz
    result: dict = {"ok": False, "chromium": chromium, "uc_tag": uc_tag, "patches": [], "fatal": ""}
    cache.mkdir(parents=True, exist_ok=True)
    uc = uc_dir or fetch_uc(uc_tag, cache)
    ours = read_series(series)
    wanted: dict[str, bool] = {}
    for p in ours:
        for path, is_new, _ in split_patch(p.read_text()):
            wanted.setdefault(path, is_new)

    uc_chunks: list[tuple[str, str, str]] = []
    for p in read_series(uc / "patches" / "series"):
        for path, _, chunk in split_patch(p.read_text()):
            if path in wanted:
                uc_chunks.append((p.name, path, chunk))

    v8rev = v8_revision(chromium, cache)
    tree = Path(tempfile.mkdtemp(prefix="walnut-verify-"))
    try:
        to_fetch = [p for p, is_new in wanted.items() if not is_new]
        with cf.ThreadPoolExecutor(8) as pool:
            fetched = dict(zip(to_fetch, pool.map(
                lambda p: fetch_file(p, chromium, v8rev, cache), to_fetch)))
        created_by_uc = {path for _, path, chunk in uc_chunks if "--- /dev/null" in chunk}
        for path, data in fetched.items():
            if data is None and path not in created_by_uc:
                result["fatal"] = f"{path} does not exist in Chromium {chromium}"
                return result
            if data is not None:
                dest = tree / path
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(data)
        for name, path, chunk in uc_chunks:
            rep = fuzzpatch.apply_patch_text(tree, chunk, name=name, max_fuzz=0)
            if not rep.ok:
                result["fatal"] = f"ungoogled-chromium patch {name} does not apply to {path}"
                return result
        rebased: list[str] = []
        for p in ours:
            rel = p.relative_to(series.parent).as_posix()
            text = p.read_text()
            before = {fp.path: _read(tree / fp.path) for fp in fuzzpatch.parse(text)} if rebase_out else {}
            rep = fuzzpatch.apply_patch_text(tree, text, name=rel, max_fuzz=max_fuzz)
            if rebase_out and rep.ok:
                body = "".join(_diff(path, old, _read(tree / path)) for path, old in before.items())
                dest = rebase_out / rel
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_text(body)
                rebased.append(rel)
            status = "failed" if not rep.ok else rep.quality
            result["patches"].append({"name": rel, "kind": classify(rel, policy), "status": status,
                                      "problems": rep.problems()})
            log(f"{status.upper():7} {rel}")
        if rebase_out:
            (rebase_out / "series").write_text("\n".join(rebased) + "\n")
        if keep:
            shutil.rmtree(keep, ignore_errors=True)
            shutil.copytree(tree, keep)
    finally:
        shutil.rmtree(tree, ignore_errors=True)
    result["ok"] = all(x["status"] != "failed" for x in result["patches"] if x["kind"] == "required")
    return result


def main() -> int:
    versions = read_versions()
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--chromium", default=versions["chromium"])
    ap.add_argument("--uc-tag", default=versions["ungoogled_chromium"])
    ap.add_argument("--uc-dir", type=Path, help="existing ungoogled-chromium checkout")
    ap.add_argument("--series", type=Path, default=ROOT / "patches" / "series")
    ap.add_argument("--cache", type=Path, default=ROOT / ".cache")
    ap.add_argument("--keep", type=Path, help="keep the patched tree here")
    ap.add_argument("--strict", action="store_true", help="treat fuzz/offset as failure")
    ap.add_argument("--max-fuzz", type=int, default=None)
    args = ap.parse_args()

    res = verify(args.chromium, args.uc_tag, args.cache, args.series, args.uc_dir, args.keep,
                 0 if args.strict else args.max_fuzz, log=lambda _line: None)
    if res["fatal"]:
        print("FATAL", res["fatal"])
        return 1
    bad = 0
    for item in res["patches"]:
        mark = {"exact": "OK   ", "failed": "FAIL "}.get(item["status"], "WARN ")
        print(f"{mark} {item['name']} [{item['kind']}]")
        for line in item["problems"]:
            print("   ", line)
        bad += item["status"] == "failed" and (item["kind"] == "required" or args.strict)
        if args.strict and item["status"] not in ("exact", "failed"):
            bad += 1
    total = len(res["patches"])
    ok = sum(x["status"] != "failed" for x in res["patches"])
    print(f"\n{ok}/{total} patches apply on Chromium {args.chromium} + ungoogled-chromium {args.uc_tag}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
