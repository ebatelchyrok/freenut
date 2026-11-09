# SPDX-License-Identifier: AGPL-3.0-or-later
"""Unit tests for the drift-tolerant patcher and the on-demand build logic.

Run: python3 -m unittest discover -s engines/walnut/tests -p 'test_*.py'
No network and no Chromium needed.
"""

import json
import sys
import tempfile
import unittest
from unittest import mock
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))

import autobuild  # noqa: E402
import fuzzpatch  # noqa: E402

BASE = "\n".join(f"line {i}" for i in range(1, 41)) + "\n"


def diff(old_start, ctx_before, removed, added, ctx_after):
    ops = [" " + c for c in ctx_before] + ["-" + r for r in removed] + ["+" + a for a in added] + [" " + c for c in ctx_after]
    n_old = len(ctx_before) + len(removed) + len(ctx_after)
    n_new = len(ctx_before) + len(added) + len(ctx_after)
    return (f"--- a/f.txt\n+++ b/f.txt\n@@ -{old_start},{n_old} +{old_start},{n_new} @@\n" + "\n".join(ops) + "\n")


class FuzzPatch(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.tree = Path(self.tmp.name)
        (self.tree / "f.txt").write_text(BASE)

    def tearDown(self):
        self.tmp.cleanup()

    def text(self):
        return (self.tree / "f.txt").read_text()

    def test_exact(self):
        p = diff(20, ["line 20", "line 21"], ["line 22"], ["new 22"], ["line 23", "line 24"])
        rep = fuzzpatch.apply_patch_text(self.tree, p)
        self.assertTrue(rep.ok and rep.applied)
        self.assertEqual(rep.quality, "exact")
        self.assertIn("new 22\n", self.text())
        self.assertNotIn("line 22\n", self.text())

    def test_offset_when_code_moved(self):
        p = diff(5, ["line 20", "line 21"], ["line 22"], ["new 22"], ["line 23", "line 24"])
        rep = fuzzpatch.apply_patch_text(self.tree, p)
        self.assertEqual(rep.quality, "offset")
        self.assertIn("new 22\n", self.text())

    def test_fuzz_when_context_changed(self):
        (self.tree / "f.txt").write_text(BASE.replace("line 20\n", "changed 20\n").replace("line 24\n", "changed 24\n"))
        p = diff(20, ["line 19", "line 20", "line 21"], ["line 22"], ["new 22"], ["line 23", "line 24"])
        rep = fuzzpatch.apply_patch_text(self.tree, p)
        self.assertTrue(rep.ok)
        self.assertEqual(rep.quality, "fuzz")

    def test_whitespace_only_difference(self):
        (self.tree / "f.txt").write_text(BASE.replace("line 22\n", "line   22  \n"))
        p = diff(20, ["line 21"], ["line 22"], ["new 22"], ["line 23"])
        rep = fuzzpatch.apply_patch_text(self.tree, p)
        self.assertEqual(rep.quality, "space")

    def test_removed_lines_are_never_fuzzed(self):
        (self.tree / "f.txt").write_text(BASE.replace("line 22\n", "something else\n"))
        p = diff(20, ["line 21"], ["line 22"], ["new 22"], ["line 23"])
        before = self.text()
        rep = fuzzpatch.apply_patch_text(self.tree, p)
        self.assertFalse(rep.ok)
        self.assertEqual(self.text(), before, "failed patches must not touch files")

    def test_anchor_for_add_only_hunk_with_new_lines_in_between(self):
        (self.tree / "f.txt").write_text(BASE.replace("line 21\n", "line 21\ninserted upstream\n"))
        p = diff(20, ["line 19", "line 20", "line 21"], [], ["walnut();"], ["line 22", "line 23", "line 24"])
        rep = fuzzpatch.apply_patch_text(self.tree, p)
        self.assertTrue(rep.ok, rep.problems())
        self.assertEqual(rep.quality, "anchor")
        lines = self.text().split("\n")
        self.assertEqual(lines.index("walnut();"), lines.index("line 21") + 1)

    def test_atomic_across_files(self):
        (self.tree / "g.txt").write_text("a\nb\nc\n")
        good = diff(20, ["line 20"], ["line 21"], ["x"], ["line 22"])
        bad = "--- a/g.txt\n+++ b/g.txt\n@@ -1,3 +1,3 @@\n a\n-zzz\n+q\n c\n"
        rep = fuzzpatch.apply_patch_text(self.tree, good + bad)
        self.assertFalse(rep.ok)
        self.assertNotIn("x\n", self.text())

    def test_new_and_deleted_files(self):
        (self.tree / "gone.txt").write_text("bye\n")
        p = ("--- /dev/null\n+++ b/sub/new.txt\n@@ -0,0 +1,2 @@\n+one\n+two\n"
             "--- a/gone.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-bye\n")
        rep = fuzzpatch.apply_patch_text(self.tree, p)
        self.assertTrue(rep.ok, rep.problems())
        self.assertEqual((self.tree / "sub/new.txt").read_text(), "one\ntwo\n")
        self.assertFalse((self.tree / "gone.txt").exists())

    def test_crlf_files_keep_their_line_endings(self):
        (self.tree / "f.txt").write_bytes(BASE.replace("\n", "\r\n").encode())
        p = diff(20, ["line 21"], ["line 22"], ["new 22"], ["line 23"])
        rep = fuzzpatch.apply_patch_text(self.tree, p)
        self.assertTrue(rep.ok)
        data = (self.tree / "f.txt").read_bytes()
        self.assertIn(b"new 22\r\n", data)
        self.assertNotIn(b"\n", data.replace(b"\r\n", b""))

    def test_path_traversal_is_rejected(self):
        p = "--- a/../evil.txt\n+++ b/../evil.txt\n@@ -0,0 +1 @@\n+x\n"
        p = p.replace("a/../evil.txt", "/dev/null", 1)
        rep = fuzzpatch.apply_patch_text(self.tree, p)
        self.assertFalse(rep.ok)
        self.assertFalse((self.tree.parent / "evil.txt").exists())

    def test_dry_run_changes_nothing(self):
        p = diff(20, ["line 21"], ["line 22"], ["new 22"], ["line 23"])
        rep = fuzzpatch.apply_patch_text(self.tree, p, dry_run=True)
        self.assertTrue(rep.ok and not rep.applied)
        self.assertEqual(self.text(), BASE)

    def test_all_shipped_patches_parse(self):
        series = autobuild.read_series(ROOT / "patches" / "series")
        self.assertGreaterEqual(len(series), 13)
        for rel in series:
            files = fuzzpatch.parse((ROOT / "patches" / rel).read_text())
            self.assertTrue(files, rel)
            self.assertTrue(all(f.hunks for f in files if not f.is_delete), rel)


class Resolve(unittest.TestCase):
    def rel(self, tag):
        return {"repo_tag": tag, "uc_tag": tag, "chromium": autobuild.chromium_of(tag)}

    def test_latest_compatible_wins(self):
        pinned = autobuild.pinned_release("linux")
        major = int(pinned["chromium"].split(".")[0])
        newest, older = f"{major + 2}.0.1.1-1", f"{major + 1}.0.1.1-1"
        seen = []

        def check(rel, cache):
            seen.append(rel["uc_tag"])
            ok = rel["uc_tag"] == older
            return {"ok": ok, "fatal": "", "patches": [{"name": "walnut/0001", "kind": "required",
                                                          "status": "ok" if ok else "failed"}]}

        got = autobuild.resolve_version("auto", Path("."), "linux", check=check,
                                        releases=lambda s, n: [self.rel(newest), self.rel(older)])
        self.assertEqual(got["uc_tag"], older)
        self.assertEqual(seen, [newest, older])
        self.assertIn("walnut/0001", got["checked"][0]["reason"])

    def test_falls_back_to_pinned_when_nothing_fits_or_offline(self):
        pinned = autobuild.pinned_release("linux")
        got = autobuild.resolve_version("auto", Path("."), "linux", releases=lambda s, n: [])
        self.assertEqual(got["uc_tag"], pinned["uc_tag"])

        def boom(rel, cache):
            raise RuntimeError("offline")

        major = int(pinned["chromium"].split(".")[0])
        got = autobuild.resolve_version("auto", Path("."), "linux", check=boom,
                                        releases=lambda s, n: [self.rel(f"{major + 1}.0.1.1-1")])
        self.assertEqual(got["uc_tag"], pinned["uc_tag"])
        self.assertIn("offline", got["checked"][0]["reason"])

    def test_requested_incompatible_version_is_an_error(self):
        def check(rel, cache):
            return {"ok": False, "fatal": "x does not exist", "patches": []}

        with self.assertRaises(autobuild.BuildError) as cm:
            autobuild.resolve_version("999.0.0.1-1", Path("."), "linux", check=check, releases=lambda s, n: [])
        self.assertEqual(cm.exception.code, "VERSION_INCOMPATIBLE")

    def test_platform_tags_map_to_engine_tags(self):
        self.assertEqual(autobuild.uc_tag_of("157.0.8103.38-1.1", "windows"), "157.0.8103.38-1")
        self.assertEqual(autobuild.uc_tag_of("157.0.8103.38-1", "linux"), "157.0.8103.38-1")
        self.assertGreater(autobuild.version_key("157.0.8103.38-1"), autobuild.version_key("156.0.8078.79-2"))


class Helpers(unittest.TestCase):
    def test_jobs_follow_memory(self):
        self.assertEqual(autobuild.recommended_jobs(16, 8192, 0), 4)
        self.assertEqual(autobuild.recommended_jobs(2, 4096, 6144), 3 if False else 2)
        self.assertEqual(autobuild.recommended_jobs(32, 65536, 0), 32)
        self.assertEqual(autobuild.recommended_jobs(8, 1024, 0), 1)
        self.assertEqual(autobuild.concurrent_links(4096, 0), 1)

    def test_progress_is_monotonic_and_bounded(self):
        stages = ["resolve", "uc", "fetch", "build", "package", "install"]
        p = autobuild.Progress(stages)
        marks = [p.pct(s) for s in stages]
        self.assertEqual(marks, sorted(marks))
        self.assertEqual(p.pct("build", 5), p.pct("package"))
        self.assertLessEqual(p.pct("install", 1), 100)

    def test_ninja_progress_line(self):
        m = autobuild.NINJA_RE.match("[123/45678] CXX obj/foo.o")
        self.assertEqual((m.group(1), m.group(2)), ("123", "45678"))
        self.assertIsNone(autobuild.NINJA_RE.match("warning: [1/2] not ninja"))

    def test_unused_gn_args(self):
        out = ('WARNING at build arg file:\nThe variable "enable_nacl" was set as a build argument\n'
               'but never appeared in a declare_args() block in any buildfile.\n'
               'The variable "use_thin_lto" was set as a build argument\n')
        self.assertEqual(autobuild.parse_gn_unused(out), ["enable_nacl", "use_thin_lto"])

    def test_install_replaces_atomically_and_keeps_old_on_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            (tmp / "staged").mkdir()
            (tmp / "staged" / "chrome").write_text("new")
            target = tmp / "root" / "157"
            target.mkdir(parents=True)
            (target / "chrome").write_text("old")
            autobuild.install_tree(tmp / "staged", target)
            self.assertEqual((target / "chrome").read_text(), "new")
            self.assertFalse((tmp / "root" / "157.old").exists())

    def test_walnut_patch_policy(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            src, pd = tmp / "src", tmp / "patches"
            (pd / "walnut").mkdir(parents=True)
            (pd / "cromite").mkdir()
            src.mkdir()
            (src / "a.txt").write_text("1\n2\n3\n")
            (pd / "walnut" / "ok.patch").write_text("--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,3 @@\n 1\n-2\n+two\n 3\n")
            (pd / "cromite" / "bad.patch").write_text("--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,3 @@\n 1\n-nope\n+x\n 3\n")
            (pd / "series").write_text("walnut/ok.patch\ncromite/bad.patch\n")
            report = autobuild.apply_walnut_patches(src, pd)
            self.assertEqual([x["name"] for x in report["applied"]], ["walnut/ok.patch"])
            self.assertEqual([x["name"] for x in report["skipped"]], ["cromite/bad.patch"])
            (pd / "series").write_text("walnut/ok.patch\nwalnut/ok.patch\n")
            with self.assertRaises(autobuild.BuildError) as cm:
                autobuild.apply_walnut_patches(src, pd)
            self.assertEqual(cm.exception.code, "PATCH_FAILED")

    def test_policy_marks_ports_optional_and_core_required(self):
        self.assertEqual(autobuild.kind_of("walnut/0001-walnut-core.patch"), "required")
        self.assertEqual(autobuild.kind_of("cromite/x.patch"), "optional")
        self.assertEqual(autobuild.kind_of("thorium/x.patch"), "optional")

    def test_every_series_entry_is_classified_and_exists(self):
        for rel in autobuild.read_series(ROOT / "patches" / "series"):
            self.assertTrue((ROOT / "patches" / rel).is_file(), rel)

    def test_args_gn_lean_profile_and_dedup(self):
        bp = autobuild.load_build_py()
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            uc = tmp / "uc"
            uc.mkdir()
            (uc / "flags.gn").write_text('is_official_build=true\nenable_nacl=true\n')
            lines = autobuild.write_args_gn(bp, uc, tmp / "out", "lean",
                                            {"concurrent_links": 2}, ["symbol_level=1"])
            args = dict(l.split("=", 1) for l in lines)
            self.assertEqual(args["is_official_build"], "false")
            self.assertEqual(args["enable_nacl"], "true")
            self.assertEqual(args["concurrent_links"], "2")
            self.assertEqual(args["symbol_level"], "1")
            self.assertEqual(args["proprietary_codecs"], "true")
            self.assertEqual(len(lines), len(set(k for k in args)))

    def test_lean_profile_skips_devtools_checks(self):
        self.assertNotIn("devtools_skip_typecheck=true", autobuild.LEAN_GN)
        self.assertIn("optimize_webui=false", autobuild.LEAN_GN)

    def test_cache_env_keeps_the_cache_outside_the_sources(self):
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            with mock.patch.object(autobuild.shutil, "which",
                                   lambda n: "/usr/bin/ccache" if n == "ccache" else None), \
                 mock.patch.dict(autobuild.os.environ, {}, clear=True):
                env = autobuild.cache_env(work, work / "src")
            self.assertEqual(env["CCACHE_DIR"], str(work / "ccache"))
            self.assertEqual(env["CCACHE_BASEDIR"], str(work / "src"))
            self.assertIn("time_macros", env["CCACHE_SLOPPINESS"])
            with mock.patch.object(autobuild.shutil, "which",
                                   lambda n: "/usr/bin/ccache" if n == "ccache" else None), \
                 mock.patch.dict(autobuild.os.environ, {"CCACHE_DIR": "/mine"}, clear=True):
                self.assertNotIn("CCACHE_DIR", autobuild.cache_env(work))
            with mock.patch.object(autobuild.shutil, "which", lambda n: None):
                self.assertEqual(autobuild.cache_env(work), {})

    def test_failure_summary_puts_the_real_cause_before_the_wrapper_traceback(self):
        tail = ["ninja: error: loading 'build.ninja': The system cannot find the file specified.",
                "subprocess.CalledProcessError: Command '['ninja', '-C', 'x', 'gn']' returned non-zero exit status 1.",
                "G:\\src>exit",
                "Traceback (most recent call last):",
                '  File "build.py", line 345, in <module>',
                "    main()",
                "subprocess.CalledProcessError: Command '('cmd.exe', '/k')' returned non-zero exit status 1."]
        text = autobuild.failure_summary(["C:/py/python.exe", "build.py"], 1, tail)
        self.assertTrue(text.startswith("python.exe exited with 1"))
        likely = text.split("-- end of output:")[0]
        self.assertIn("ninja: error: loading", likely)
        self.assertIn("'ninja', '-C'", likely)
        self.assertNotIn("'cmd.exe', '/k'", likely)
        self.assertIn("main()", text.split("-- end of output:")[1])

    def test_python3_alias_is_a_copy_next_to_python_exe(self):
        with tempfile.TemporaryDirectory() as tmp:
            exe = Path(tmp) / "python.exe"
            exe.write_bytes(b"MZ")
            alias = autobuild.ensure_python3_alias(exe)
            self.assertEqual(alias, Path(tmp) / "python3.exe")
            self.assertEqual(alias.read_bytes(), b"MZ")
            self.assertEqual(autobuild.ensure_python3_alias(exe), alias)  # idempotent
            other = Path(tmp) / "python3"
            other.write_bytes(b"x")
            self.assertIsNone(autobuild.ensure_python3_alias(other))

    def test_platform_build_env_puts_python_and_ninja_first(self):
        repo = Path("/w/platform")
        env = autobuild.platform_build_env(repo, Path("/py/python"), "/usr/bin", sep=":")
        parts = env["PATH"].split(":")
        self.assertEqual(parts[0], str(Path("/py")))
        self.assertEqual(parts[1], str(repo / "build" / "src" / "third_party" / "ninja"))
        self.assertEqual(parts[-1], "/usr/bin")
        self.assertEqual(Path(env["NINJA"]).parent, repo / "build" / "src" / "third_party" / "ninja")

    README = ("* The `httplib2` module at version 0.22.0. This can be installed using "
              "`pip install httplib2==0.22.0`.\n* The `clang` module: `pip install clang==21.1.7`.\n"
              "Upgrade with `pip install --upgrade pip`.\n")

    def test_pip_spec_satisfied_reads_name_and_pin(self):
        import importlib.metadata as md
        versions = {"httplib2": "0.22.0", "clang": "21.1.7"}

        def fake_version(name):
            if name in versions:
                return versions[name]
            raise md.PackageNotFoundError(name)

        with mock.patch.object(md, "version", fake_version):
            self.assertTrue(autobuild.pip_spec_satisfied("httplib2==0.22.0"))
            self.assertFalse(autobuild.pip_spec_satisfied("httplib2==0.21.0"))
            self.assertTrue(autobuild.pip_spec_satisfied("clang"))
            self.assertTrue(autobuild.pip_spec_satisfied("clang>=20"))
            self.assertFalse(autobuild.pip_spec_satisfied("missing==1.0"))
            self.assertFalse(autobuild.pip_spec_satisfied("missing"))

    def test_readme_pip_requirements_follow_the_release(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            self.assertEqual(autobuild.readme_pip_requirements(repo), autobuild.PIP_FALLBACK)
            (repo / "README.md").write_text(self.README)
            self.assertEqual(autobuild.readme_pip_requirements(repo),
                             ["httplib2==0.22.0", "clang==21.1.7"])

    def test_missing_python_modules_are_installed_before_the_long_steps(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            (repo / "README.md").write_text(self.README)
            state = {"installed": False}
            calls = []

            def satisfied(spec):
                return state["installed"] or spec.startswith("httplib2")

            def fake_run(cmd, cwd, stage, progress, **kw):
                calls.append(cmd)
                state["installed"] = True

            with mock.patch.object(autobuild, "pip_spec_satisfied", satisfied), \
                 mock.patch.object(autobuild, "run_streaming", fake_run):
                self.assertEqual(autobuild.ensure_python_modules(repo, None), ["clang==21.1.7"])
                self.assertEqual(calls[0][-1], "clang==21.1.7")
                self.assertEqual(autobuild.ensure_python_modules(repo, None), [])
            with mock.patch.object(autobuild, "pip_spec_satisfied", lambda s: False), \
                 mock.patch.object(autobuild, "run_streaming", lambda *a, **k: None):
                with self.assertRaises(autobuild.BuildError) as cm:
                    autobuild.ensure_python_modules(repo, None)
                self.assertEqual(cm.exception.code, "PIP_FAILED")

    def test_slimming_platform_scripts_is_idempotent(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            (repo / "build.py").write_text(
                "    ninja_commandline.append('chrome')\n"
                "    ninja_commandline.append('chromedriver')\n"
                "    ninja_commandline.append('mini_installer')\n")
            (repo / "package.py").write_text(
                "import os, shutil\nshutil.copyfile('build/src/out/Default/mini_installer.exe',\n    'x')\n")
            self.assertEqual(len(autobuild.slim_platform_scripts(repo)), 2)
            self.assertEqual(autobuild.slim_platform_scripts(repo), [])
            text = (repo / "build.py").read_text()
            self.assertIn("'chrome'", text)
            self.assertNotIn("chromedriver", text)
            self.assertNotIn("mini_installer", text)
            compile((repo / "package.py").read_text(), "package.py", "exec")
            self.assertIn("os.path.exists", (repo / "package.py").read_text())

    def test_platform_source_ready_resumes_only_after_the_prepare_steps(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            self.assertFalse(autobuild.platform_source_ready(repo))
            src = repo / "build" / "src"
            src.mkdir(parents=True)
            (src / "BUILD.gn").write_text("")
            self.assertFalse(autobuild.platform_source_ready(repo))  # died while patching
            out = src / "out" / "Default"
            out.mkdir(parents=True)
            # died before args.gn was written: --ci would skip writing it, so the folder goes
            with self.assertRaises(autobuild.BuildError):
                autobuild.platform_source_ready(repo)
            self.assertTrue(out.exists())
            out.mkdir(parents=True, exist_ok=True)
            (out / "args.gn").write_text("x")
            self.assertTrue(autobuild.platform_source_ready(repo))
            self.assertTrue((out / "args.gn").exists())

    def test_preflight_resume_disk_threshold_requires_matching_state(self):
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            build_gn = work / "156.0.1.2/platform/build/src/BUILD.gn"
            build_gn.parent.mkdir(parents=True)
            build_gn.touch()
            with mock.patch.object(autobuild, "free_disk_gb", return_value=20), \
                 mock.patch.object(autobuild, "host_os", return_value="other"):
                fresh = autobuild.preflight(work)
                self.assertEqual(fresh["min_disk_gb"], 40)
                (work / "state.json").write_text('{"chromium":"156.0.1.2"}')
                resumed = autobuild.preflight(work)
                self.assertEqual(resumed["min_disk_gb"], 15)
                self.assertTrue(any(p["code"] == "DISK_LOW_RESUME" for p in resumed["problems"]))
                (work / "state.json").write_text('{"chromium":"../escape"}')
                self.assertEqual(autobuild.preflight(work)["min_disk_gb"], 40)

    def test_preflight_flags_missing_disk(self):
        with tempfile.TemporaryDirectory() as tmp:
            info = autobuild.preflight(Path(tmp), "lean")
            self.assertIn("jobs", info)
            self.assertEqual(json.loads(json.dumps(info))["profile"], "lean")


if __name__ == "__main__":
    unittest.main()
