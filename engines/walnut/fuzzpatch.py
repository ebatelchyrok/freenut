# Copyright 2026 The FreeNut Authors
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Dependency-free unified-diff applier that survives upstream drift.

Chromium moves code around every four weeks. GNU patch copes with moved hunks
(offset) and slightly changed context (fuzz), but it is not installed on most
Windows machines and it reports poorly. This module does the same job in pure
Python and tells exactly what it had to do:

  exact    the hunk matched where the diff said it would
  offset   matched elsewhere in the file (code moved)
  fuzz     matched after ignoring up to N context lines at the hunk edges
  space    matched after ignoring whitespace differences
  anchor   add-only hunk whose context drifted: placed between the lead-in and
           lead-out context lines found separately (a few new lines in between)
  failed   removed lines no longer exist: a human has to rebase the patch

Patches are applied atomically: either every file of a patch is written or none.
Removed lines are never fuzzed, so a hunk can only land where the code it
changes really is.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path

HUNK_RE = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")
QUALITY = {"exact": 0, "offset": 1, "space": 2, "fuzz": 3, "anchor": 4, "failed": 9}
ANCHOR_WINDOW = 400   # lines around the expected position
ANCHOR_GAP = 12       # new lines allowed between lead-in and lead-out context


@dataclass
class Hunk:
    old_start: int
    ops: list[tuple[str, str]]  # (' ' | '-' | '+', text without newline)

    def pattern(self, head: int = 0, tail: int = 0) -> tuple[list[tuple[str, str]], int]:
        """Ops with `head`/`tail` context lines dropped; returns (ops, dropped_head)."""
        ops = self.ops
        lead = 0
        while lead < head and lead < len(ops) and ops[lead][0] == " ":
            lead += 1
        end = len(ops)
        trail = 0
        while trail < tail and end - 1 > lead and ops[end - 1][0] == " ":
            end -= 1
            trail += 1
        return ops[lead:end], lead


@dataclass
class FilePatch:
    path: str
    old_path: str
    is_new: bool = False
    is_delete: bool = False
    hunks: list[Hunk] = field(default_factory=list)


@dataclass
class HunkResult:
    index: int
    quality: str
    offset: int = 0
    fuzz: int = 0

    def describe(self) -> str:
        if self.quality == "exact":
            return f"hunk {self.index}: exact"
        if self.quality == "failed":
            return f"hunk {self.index}: FAILED"
        extra = f", offset {self.offset:+d}" if self.offset else ""
        extra += f", fuzz {self.fuzz}" if self.fuzz else ""
        return f"hunk {self.index}: {self.quality}{extra}"


@dataclass
class FileResult:
    path: str
    hunks: list[HunkResult] = field(default_factory=list)
    error: str = ""

    @property
    def ok(self) -> bool:
        return not self.error and all(h.quality != "failed" for h in self.hunks)

    @property
    def quality(self) -> str:
        worst = max((QUALITY[h.quality] for h in self.hunks), default=0)
        return next(k for k, v in QUALITY.items() if v == worst)


@dataclass
class PatchReport:
    name: str
    files: list[FileResult] = field(default_factory=list)
    applied: bool = False

    @property
    def ok(self) -> bool:
        return all(f.ok for f in self.files)

    @property
    def quality(self) -> str:
        worst = max((QUALITY[f.quality] for f in self.files), default=0)
        return next(k for k, v in QUALITY.items() if v == worst)

    def problems(self) -> list[str]:
        out = []
        for f in self.files:
            if f.error:
                out.append(f"{f.path}: {f.error}")
            for h in f.hunks:
                if h.quality != "exact":
                    out.append(f"{f.path}: {h.describe()}")
        return out


def parse(text: str) -> list[FilePatch]:
    """Parses a unified diff (git or plain) into per-file patches."""
    lines = text.split("\n")
    out: list[FilePatch] = []
    i = 0
    cur: FilePatch | None = None
    while i < len(lines):
        line = lines[i]
        if line.startswith("--- ") and i + 1 < len(lines) and lines[i + 1].startswith("+++ "):
            old = line[4:].split("\t")[0].strip()
            new = lines[i + 1][4:].split("\t")[0].strip()
            strip = lambda p: p[2:] if p[:2] in ("a/", "b/") else p
            path = strip(old if new == "/dev/null" else new)
            cur = FilePatch(path=path, old_path=strip(old),
                            is_new=old == "/dev/null", is_delete=new == "/dev/null")
            out.append(cur)
            i += 2
            continue
        m = HUNK_RE.match(line)
        if m and cur is not None:
            old_len = int(m.group(2)) if m.group(2) is not None else 1
            new_len = int(m.group(4)) if m.group(4) is not None else 1
            hunk = Hunk(old_start=int(m.group(1)), ops=[])
            i += 1
            seen_old = seen_new = 0
            while i < len(lines) and (seen_old < old_len or seen_new < new_len):
                body = lines[i]
                tag = body[:1]
                if tag == "\\":
                    i += 1
                    continue
                if tag not in (" ", "-", "+"):
                    if body == "":  # some tools strip the space of empty context lines
                        tag, body = " ", " "
                    else:
                        break
                hunk.ops.append((tag, body[1:]))
                if tag in (" ", "-"):
                    seen_old += 1
                if tag in (" ", "+"):
                    seen_new += 1
                i += 1
            cur.hunks.append(hunk)
            continue
        i += 1
    return out


def _norm(s: str) -> str:
    return "".join(s.split())


def _candidates(expected: int, lo: int, hi: int):
    """Positions in [lo, hi] ordered by distance from `expected`."""
    expected = min(max(expected, lo), hi)
    yield expected
    for d in range(1, hi - lo + 1):
        if expected + d <= hi:
            yield expected + d
        if expected - d >= lo:
            yield expected - d


def _match(file_lines: list[str], pos: int, wanted: list[str], loose: bool) -> bool:
    for k, w in enumerate(wanted):
        got = file_lines[pos + k]
        if loose:
            if _norm(got) != _norm(w):
                return False
        elif got != w:
            return False
    return True


def apply_hunks(lines: list[str], hunks: list[Hunk], max_fuzz: int = 2,
                loose_space: bool = True) -> tuple[list[str], list[HunkResult]]:
    """Applies hunks to `lines` (no line terminators). Returns (new lines, results)."""
    lines = list(lines)
    results: list[HunkResult] = []
    floor = 0  # hunks must not overlap or reorder
    delta = 0
    for idx, hunk in enumerate(hunks, 1):
        placed = False
        for fuzz in range(0, max_fuzz + 1):
            for loose in ((False, True) if loose_space else (False,)):
                ops, lead = hunk.pattern(fuzz, fuzz)
                wanted = [t for tag, t in ops if tag != "+"]
                expected = hunk.old_start - 1 + delta + lead
                if hunk.old_start == 0:
                    expected = 0
                limit = len(lines) - len(wanted)
                if limit < floor:
                    continue
                positions = [expected] if not wanted else _candidates(expected, floor, limit)
                for pos in positions:
                    if wanted and not _match(lines, pos, wanted, loose):
                        continue
                    repl = [t for tag, t in ops if tag != "-"]
                    lines[pos:pos + len(wanted)] = repl
                    quality = "fuzz" if fuzz else ("space" if loose else
                                                    ("offset" if pos != expected else "exact"))
                    if not fuzz and not loose and pos != expected:
                        quality = "offset"
                    results.append(HunkResult(idx, quality, pos - expected, fuzz))
                    delta += len(repl) - len(wanted) + (pos - expected)
                    floor = pos + len(repl)
                    placed = True
                    break
                if placed:
                    break
            if placed:
                break
        if not placed:
            spot = _anchor(lines, hunk, expected_base=hunk.old_start - 1 + delta, floor=floor)
            if spot is not None:
                pos, repl = spot
                lines[pos:pos] = repl
                results.append(HunkResult(idx, "anchor", pos - (hunk.old_start - 1 + delta)))
                delta += len(repl)
                floor = pos + len(repl)
            else:
                results.append(HunkResult(idx, "failed"))
    return lines, results


def _find_block(lines: list[str], block: list[str], expected: int, floor: int):
    """Positions where `block` matches, nearest to `expected` first (strict, then loose)."""
    lo = max(floor, expected - ANCHOR_WINDOW)
    hi = min(len(lines) - len(block), expected + ANCHOR_WINDOW)
    for loose in (False, True):
        for pos in _candidates(expected, lo, hi) if hi >= lo else ():
            if _match(lines, pos, block, loose):
                yield pos


def _anchor(lines: list[str], hunk: Hunk, expected_base: int, floor: int):
    """Last resort for add-only hunks: returns (insert position, lines) or None."""
    ops = hunk.ops
    if any(tag == "-" for tag, _ in ops):
        return None
    first = next((i for i, (tag, _) in enumerate(ops) if tag == "+"), None)
    if first is None:
        return None
    last = max(i for i, (tag, _) in enumerate(ops) if tag == "+")
    if any(tag != "+" for tag, _ in ops[first:last + 1]):
        return None  # several separate insertions: too ambiguous
    lead = [t for _, t in ops[:first]]
    trail = [t for _, t in ops[last + 1:]]
    added = [t for tag, t in ops[first:last + 1]]
    sizes = sorted(((a, b) for a in range(min(len(lead), 3) + 1) for b in range(min(len(trail), 3) + 1)
                    if a + b >= 2 and (a + b >= 3 or (a and b))), key=lambda ab: (-(ab[0] + ab[1]), ab))
    for a, b in sizes:
        lead_block = lead[len(lead) - a:] if a else []
        trail_block = trail[:b]
        if a and not lead_block[-1].strip() and a == 1:
            continue  # a lone blank line anchors nothing
        expected = expected_base + len(lead) - a
        if not a:
            for pos in _find_block(lines, trail_block, expected_base + len(lead), floor):
                return pos, added
            continue
        for lpos in _find_block(lines, lead_block, expected, floor):
            end = lpos + a
            if not b:
                return end, added
            for gap in range(0, ANCHOR_GAP + 1):
                tpos = end + gap
                if tpos + b <= len(lines) and (_match(lines, tpos, trail_block, False)
                                               or _match(lines, tpos, trail_block, True)):
                    return end, added
    return None


def _split(data: bytes) -> tuple[list[str], str, bool]:
    text = data.decode("utf-8", errors="surrogateescape")
    eol = "\r\n" if text.count("\r\n") > text.count("\n") / 2 and "\r\n" in text else "\n"
    final_newline = text.endswith("\n")
    body = text[:-1] if final_newline else text
    parts = body.split("\n") if body or final_newline else []
    if eol == "\r\n":
        parts = [p[:-1] if p.endswith("\r") else p for p in parts]
    return parts, eol, final_newline


def _join(lines: list[str], eol: str, final_newline: bool) -> bytes:
    text = eol.join(lines)
    if final_newline and lines:
        text += eol
    return text.encode("utf-8", errors="surrogateescape")


def apply_patch_text(tree: Path, text: str, name: str = "patch", max_fuzz: int = 2,
                     dry_run: bool = False) -> PatchReport:
    """Applies one unified diff under `tree`, atomically."""
    report = PatchReport(name=name)
    pending: list[tuple[Path, bytes | None]] = []
    files = parse(text)
    if not files:
        report.files.append(FileResult(name, error="no file sections found in patch"))
        return report
    for fp in files:
        res = FileResult(fp.path)
        report.files.append(res)
        target = tree / fp.path
        if not target.resolve().is_relative_to(tree.resolve()):
            res.error = "path escapes the source tree"
            continue
        if fp.is_new:
            if target.exists() and target.stat().st_size:
                res.error = "file to create already exists"
                continue
            body = [t for h in fp.hunks for tag, t in h.ops if tag == "+"]
            pending.append((target, _join(body, "\n", True)))
            res.hunks.append(HunkResult(1, "exact"))
            continue
        if not target.is_file():
            res.error = "file not found"
            continue
        lines, eol, final_nl = _split(target.read_bytes())
        if fp.is_delete:
            pending.append((target, None))
            res.hunks.append(HunkResult(1, "exact"))
            continue
        new_lines, results = apply_hunks(lines, fp.hunks, max_fuzz=max_fuzz)
        res.hunks = results
        if all(r.quality != "failed" for r in results):
            pending.append((target, _join(new_lines, eol, final_nl)))
    if report.ok and not dry_run:
        for target, data in pending:
            if data is None:
                target.unlink()
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
        report.applied = True
    return report
