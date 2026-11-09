import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import windows_recovery as wr


class WindowsRecoveryTests(unittest.TestCase):
    def test_selects_latest_toolset_with_atl(self):
        with tempfile.TemporaryDirectory() as temp:
            vs = Path(temp) / 'VS'
            bat = vs / 'VC/Auxiliary/Build/vcvars64.bat'
            bat.parent.mkdir(parents=True); bat.touch()
            for v, atl in [('14.41.3', True), ('14.44.7', False), ('14.43.8', True)]:
                root = vs / 'VC/Tools/MSVC' / v
                cl = root / 'bin/Hostx64/x64/cl.exe'; cl.parent.mkdir(parents=True); cl.touch()
                if atl:
                    header = root / 'atlmfc/include/atldef.h'; header.parent.mkdir(parents=True); header.touch()
            self.assertEqual(wr.find_visual_studio({'vs2022_install': str(vs), 'ProgramFiles(x86)': temp}), (vs, '14.43.8', '2022'))

    def test_selected_vs_is_applied_consistently_in_environment_and_platform(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); p = root / 'build.py'
            p.write_text('import os\ndef _get_vcvars_path(name=\'64\'):\n    vswhere_exe = \'x\'\ncall "%s" >nul\ncall "%s" >nul\n')
            wr.patch_platform(p, '14.44.1', lambda x: None)
            text = p.read_text()
            self.assertIn('override = os.environ.get("GYP_MSVS_OVERRIDE_PATH")', text)
            self.assertEqual(text.count('-vcvars_ver=14.44.1'), 2)
            env = wr.clean_environment({'vs2022_install': 'old'}, {'PATH': 'python'}, root, '2026')
            merged = wr.merged_environment({'vs2022_install': 'old'}, env)
            self.assertNotIn('vs2022_install', merged)
            self.assertEqual(merged['vs2026_install'], str(root))

    def test_environment_removes_inherited_toolchain_and_keeps_unrelated(self):
        base = {'Path': 'old', 'VCToolsVersion': '14.41', 'INCLUDE': 'stale', 'OTHER': 'ok'}
        extra = wr.clean_environment(base, {'PATH': os.pathsep.join(['python', 'ninja', 'python'])}, Path('VS'))
        merged = wr.merged_environment(base, extra)
        self.assertNotIn('INCLUDE', merged)
        self.assertNotIn('VCToolsVersion', merged)
        self.assertEqual(merged['OTHER'], 'ok')
        self.assertEqual(merged['PATH'], os.pathsep.join(['python', 'ninja']))
        self.assertNotIn('Path', merged)

    def test_patches_backup_and_are_idempotent(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); p = root / 'build.py'
            original = 'import os\ndef _get_vcvars_path(name=\'64\'):\n    vswhere_exe = \'x\'\ncall "%s" >nul\ncall "%s" >nul\n'; p.write_text(original)
            wr.patch_platform(p, '14.44.1', lambda x: None)
            self.assertEqual(len(list(root.glob('*.walnut-backup-*'))), 1)
            wr.patch_platform(p, '14.44.1', lambda x: None)
            self.assertEqual(len(list(root.glob('*.walnut-backup-*'))), 1)
            self.assertEqual(list(root.glob('*.walnut-backup-*'))[0].read_text(), original)

    def test_disable_unused_refuses_complex_or_duplicate_assignments(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'args.gn'
            path.write_text('x = true\nx = false\n')
            with self.assertRaises(wr.RecoveryError): wr.disable_unused(path, 'x', lambda x: None)
            self.assertEqual(path.read_text(), 'x = true\nx = false\n')
            path.write_text('x = [1, 2]\n')
            with self.assertRaises(wr.RecoveryError): wr.disable_unused(path, 'x', lambda x: None)
            path.write_text('x = false\ny = true\n')
            wr.disable_unused(path, 'x', lambda x: None)
            self.assertIn('# Disabled unused by Walnut: x = false', path.read_text())
            self.assertIn('y = true', path.read_text())

    def test_gn_recovery_backs_up_and_disables_only_reported_unused(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp); src = repo / 'build/src'; out = src / 'out/Default'
            out.mkdir(parents=True)
            setup = src / 'build/toolchain/win/setup_toolchain.py'; setup.parent.mkdir(parents=True)
            setup.write_text('        variables = _LoadEnvFromBat(args)\n')
            setenv = src / 'tools/win/setenv.py'; setenv.parent.mkdir(parents=True)
            setenv.write_text('print(\'"%s" amd64\' % script_path)\n')
            (out / 'gn.exe').touch()
            args = out / 'args.gn'; args.write_text('enable_nacl=false\nkeep=true\n')
            failure = mock.Mock(returncode=1, stdout=b'ERROR at build arg file\nThe variable "enable_nacl" was set as a build argument', stderr=b'')
            success = mock.Mock(returncode=0, stdout=b'Done', stderr=b'')
            with mock.patch.object(wr.subprocess, 'run', side_effect=[failure, success]) as run:
                wr.prepare_source(repo, '14.44.1', True, {}, lambda x: None)
            self.assertEqual(run.call_count, 2)
            self.assertIn('# Disabled unused by Walnut: enable_nacl=false', args.read_text())
            self.assertIn('enable_precompiled_headers=false', args.read_text())
            self.assertIn('keep=true', args.read_text())
            self.assertGreaterEqual(len(list(out.glob('args.gn.walnut-backup-*'))), 2)

    def test_atl_verification_rejects_a_different_toolset(self):
        with tempfile.TemporaryDirectory() as temp:
            src = Path(temp); ninja = src / 'third_party/ninja/ninja.exe'
            ninja.parent.mkdir(parents=True); ninja.touch()
            proc = mock.Mock(returncode=0, stdout=b'clang-cl /I14.41.1/atlmfc/include atl_throw.cc', stderr=b'')
            with mock.patch.object(wr.subprocess, 'run', return_value=proc):
                with self.assertRaises(wr.RecoveryError):
                    wr.verify_atl(src, src, '14.44.1', {}, lambda x: None)

if __name__ == '__main__': unittest.main()
