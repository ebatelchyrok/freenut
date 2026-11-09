# SPDX-License-Identifier: AGPL-3.0-or-later
import importlib.util
from pathlib import Path
import tempfile
import unittest
import zipfile

root = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('walnut_hosted_ci', root / 'ci' / 'hosted_build.py')
ci = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ci)

class HostedBuildTests(unittest.TestCase):
    def test_package_must_be_a_valid_zip_containing_chrome(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'browser.zip'
            path.write_bytes(b'not a zip')
            with self.assertRaises(RuntimeError):
                ci.validate_package(path)
            with zipfile.ZipFile(path, 'w') as z:
                z.writestr('other.txt', 'data')
            with self.assertRaises(RuntimeError):
                ci.validate_package(path)
            with zipfile.ZipFile(path, 'w') as z:
                z.writestr('chrome.exe', b'program')
            ci.validate_package(path)

    def test_packaging_failure_is_propagated_and_drift_fails_closed(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'build.py'
            path.write_text("subprocess.run([sys.executable, 'package.py', '--cpu-arch', '32bit' if args.x86 else 'arm' if args.arm else '64bit'])")
            ci.require_checked_packaging(path)
            self.assertIn(', check=True)', path.read_text())
            with self.assertRaises(RuntimeError):
                ci.require_checked_packaging(path)

    def test_checkpoint_validates_identity_and_reuses_original_toolset(self):
        with tempfile.TemporaryDirectory() as d:
            vs = Path(d) / 'VS'
            for relative in ('VC/Auxiliary/Build/vcvars64.bat',
                             'VC/Tools/MSVC/14.44.35207/atlmfc/include/atldef.h',
                             'VC/Tools/MSVC/14.44.35207/bin/Hostx64/x64/cl.exe'):
                file = vs / relative
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text('fixture')
            rel = {'repo_tag': 'v1', 'uc_tag': 'v1', 'chromium': '1'}
            manifest = ci.checkpoint_identity(rel, 'platform', 'upstream', vs, '14.44.35207', '2022', 'python.exe', 'commit')
            self.assertEqual(ci.resume_toolchain(manifest, rel, 'platform', 'upstream', 'python.exe', 'commit'), (vs, '14.44.35207', '2022'))
            for key, value in [('repo_head', 'changed'), ('uc_head', 'changed'), ('github_sha', 'other'),
                               ('python', 'other-python.exe'), ('release', {'repo_tag': 'other'}), ('schema', 9),
                               ('toolset', '../outside'), ('year', 'invalid')]:
                bad = {**manifest, key: value}
                with self.subTest(key=key), self.assertRaises(RuntimeError):
                    ci.resume_toolchain(bad, rel, 'platform', 'upstream', 'python.exe', 'commit')
            (vs / 'VC/Tools/MSVC/14.44.35207/atlmfc/include/atldef.h').unlink()
            with self.assertRaisesRegex(RuntimeError, 'previous artifact is preserved'):
                ci.resume_toolchain(manifest, rel, 'platform', 'upstream', 'python.exe', 'commit')

    def test_upstream_packaging_patch_and_lean_adjustments(self):
        # A local fixture reflects the pinned upstream structure without network access.
        with tempfile.TemporaryDirectory() as d:
            repo = Path(d)
            (repo / 'build.py').write_text("ninja_commandline.append('chrome')\n    ninja_commandline.append('chromedriver')\n    ninja_commandline.append('mini_installer')\nsubprocess.run([sys.executable, 'package.py', '--cpu-arch', '32bit' if args.x86 else 'arm' if args.arm else '64bit'])\n")
            (repo / 'package.py').write_text("shutil.copyfile('build/src/out/Default/mini_installer.exe',\n 'dest')\n")
            ci.a.slim_platform_scripts(repo)
            ci.require_checked_packaging(repo / 'build.py')
            code = (repo / 'build.py').read_text()
            self.assertIn("append('chrome')", code)
            self.assertNotIn("append('chromedriver')", code)
            self.assertNotIn("append('mini_installer')", code)
            self.assertIn('check=True', code)
            self.assertIn("if os.path.exists('build/src/out/Default/mini_installer.exe')", (repo / 'package.py').read_text())

if __name__ == '__main__':
    unittest.main()
