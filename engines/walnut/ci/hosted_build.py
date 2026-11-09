#!/usr/bin/env python3
# Copyright 2026 The FreeNut Authors; SPDX-License-Identifier: AGPL-3.0-or-later
"""One GitHub-hosted Windows Walnut slice; exit 0 only after setting a valid state."""
import os
import json
from pathlib import Path
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import autobuild as a
import verify_patches
import windows_recovery as recovery

REPO = Path(r'C:\walnut-ci\platform')
WORK = REPO.parent

def run(args, **kwargs):
    print('+', *map(str, args), flush=True)
    return subprocess.run(list(map(str, args)), check=True, **kwargs)

def require_checked_packaging(path):
    """The pinned upstream ignores package.py's exit code; never silently succeed."""
    text = path.read_text(encoding='utf-8')
    old = "subprocess.run([sys.executable, 'package.py', '--cpu-arch', '32bit' if args.x86 else 'arm' if args.arm else '64bit'])"
    if text.count(old) != 1:
        raise RuntimeError('Unexpected upstream packaging format; refusing to ignore errors')
    path.write_text(text.replace(old, old[:-1] + ', check=True)'), encoding='utf-8')


def validate_package(path):
    try:
        with zipfile.ZipFile(path) as archive:
            chrome = [x for x in archive.infolist() if x.filename.replace('\\', '/').lower().endswith('chrome.exe') and x.file_size > 0]
            if not chrome:
                raise RuntimeError(f'No nonempty chrome.exe in {path}')
            damaged = archive.testzip()
            if damaged:
                raise RuntimeError(f'Corrupt package member: {damaged}')
    except (OSError, zipfile.BadZipFile) as exc:
        raise RuntimeError(f'Invalid Walnut package {path}: {exc}') from exc


CHECKPOINT_SCHEMA = 1
CHECKPOINT_MANIFEST = 'walnut-checkpoint.json'

def git_head(path):
    return subprocess.check_output(['git', '-C', str(path), 'rev-parse', 'HEAD'], text=True).strip()

def checkpoint_identity(rel, repo_head, uc_head, vs, toolset, year, python, github_sha):
    return {'schema': CHECKPOINT_SCHEMA, 'release': rel, 'repo_head': repo_head,
            'uc_head': uc_head, 'vs': str(vs), 'toolset': toolset, 'year': year,
            'python': str(python), 'github_sha': github_sha}

def resume_toolchain(manifest, rel, repo_head, uc_head, python, github_sha):
    """Refuse incompatible checkpoints, preserving the downloaded artifact."""
    if not isinstance(manifest, dict) or manifest.get('schema') != CHECKPOINT_SCHEMA:
        raise RuntimeError('Checkpoint manifest missing or unsupported; start a new workflow run.')
    expected = {'release': rel, 'repo_head': repo_head, 'uc_head': uc_head, 'github_sha': github_sha}
    for key, value in expected.items():
        if manifest.get(key) != value:
            raise RuntimeError(f'Checkpoint {key} does not match this workflow; refusing an unsafe resume.')
    if not isinstance(manifest.get('python'), str) or os.path.normcase(manifest['python']) != os.path.normcase(str(python)):
        raise RuntimeError('Checkpoint Python path changed; refusing an unsafe resume.')
    vs, toolset, year = manifest.get('vs'), manifest.get('toolset'), manifest.get('year')
    if not isinstance(vs, str) or not isinstance(toolset, str) or year not in ('2022', '2026'):
        raise RuntimeError('Invalid checkpoint toolchain metadata.')
    if recovery.version_key(toolset) < (14, 43):
        raise RuntimeError('Invalid checkpoint MSVC version.')
    vs = Path(vs)
    base = vs / 'VC' / 'Tools' / 'MSVC' / toolset
    if not ((vs / 'VC/Auxiliary/Build/vcvars64.bat').is_file()
            and (base / 'atlmfc/include/atldef.h').is_file()
            and (base / 'bin/Hostx64/x64/cl.exe').is_file()):
        raise RuntimeError(f'Checkpoint requires MSVC {toolset} with ATL at {vs}; it is unavailable on this runner. The previous artifact is preserved.')
    return vs, toolset, year

def main():
    if os.name != 'nt' or os.environ.get('RUNNER_ENVIRONMENT') != 'github-hosted':
        raise RuntimeError('This CI script is intended only for GitHub-hosted Windows runners.')
    rel = a.pinned_release('windows')
    WORK.mkdir(parents=True, exist_ok=True)
    if REPO.exists():
        raise RuntimeError(f'{REPO} already exists; refusing to overwrite')
    run(['git', 'config', '--global', 'core.longpaths', 'true'])
    run(['git', 'clone', '--depth', '1', '--branch', rel['repo_tag'], '--recurse-submodules',
         '--shallow-submodules', 'https://github.com/ungoogled-software/ungoogled-chromium-windows.git', REPO])
    a.ensure_python_modules(REPO, a.Progress(['uc']))
    # The checkpoint contains already patched Chromium sources and args.gn.
    # Rechecking/rebasing only matters for the initial preparation and would
    # otherwise redownload dozens of files on every resumed slice.
    if os.environ.get('WALNUT_HAS_CHECKPOINT') != 'true':
        result = verify_patches.verify(rel['chromium'], rel['uc_tag'], WORK / 'verify-cache',
                                       rebase_out=WORK / 'rebased', log=print)
        if not result['ok']:
            raise RuntimeError(result.get('fatal') or 'Required Walnut patches cannot be applied')
        a.load_build_py().inject(REPO, patches_root=WORK / 'rebased', extra_flags=a.LEAN_GN)
    else:
        print('Checkpoint already contains patched source; skipping patch verification.', flush=True)
    print('Lean adjustments:', a.slim_platform_scripts(REPO), flush=True)
    require_checked_packaging(REPO / 'build.py')
    a.ensure_python3_alias(Path(sys.executable))
    extra = a.platform_build_env(REPO, Path(sys.executable), os.environ.get('PATH', ''))
    checkpoint = Path(os.environ['GITHUB_WORKSPACE']) / 'walnut-checkpoint' / 'checkpoint.7z'
    repo_head, uc_head = git_head(REPO), git_head(REPO / 'ungoogled-chromium')
    github_sha = os.environ['GITHUB_SHA']
    if os.environ.get('WALNUT_HAS_CHECKPOINT') == 'true':
        if not checkpoint.is_file():
            raise RuntimeError('Required previous checkpoint is missing')
        (REPO / 'build').mkdir(exist_ok=True)
        run(['7z', 'x', checkpoint, '-o' + str(REPO / 'build'), '-y'])
        manifest_path = REPO / 'build' / CHECKPOINT_MANIFEST
        try:
            manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
        except (OSError, ValueError) as exc:
            raise RuntimeError('Checkpoint manifest could not be read; refusing an unsafe resume.') from exc
        selected = resume_toolchain(manifest, rel, repo_head, uc_head, sys.executable, github_sha)
        if not a.platform_source_ready(REPO):
            raise RuntimeError('Restored checkpoint is incomplete; refusing a fresh build')
        checkpoint.unlink()
    else:
        selected = recovery.find_visual_studio(os.environ)
        if not selected:
            raise RuntimeError('No supported Visual Studio MSVC >=14.43 with C++ ATL found on this runner.')
    vs, toolset, year = selected
    extra = recovery.clean_environment(os.environ, extra, vs, year)
    env = recovery.merged_environment(os.environ, extra)
    recovery.patch_platform(REPO / 'build.py', toolset, print)
    print(f'Selected {vs}; MSVC {toolset} with ATL', flush=True)
    if os.environ.get('WALNUT_HAS_CHECKPOINT') == 'true':
        recovery.prepare_source(REPO, toolset, True, extra, print)
    cmd = [sys.executable, 'build.py', '--ci', '-j', '2']
    print('+', *cmd, flush=True)
    code = subprocess.run(cmd, cwd=REPO, env=env, check=False).returncode
    if code not in (0, 124) and (REPO / 'build/src/out/Default/gn.exe').is_file():
        print('Build failed; checking GN and Windows toolchain before one retry.', flush=True)
        recovery.prepare_source(REPO, toolset, True, extra, print)
        code = subprocess.run(cmd, cwd=REPO, env=env, check=False).returncode
    if code == 124:
        if not a.platform_source_ready(REPO):
            raise RuntimeError('Build timed out before a reusable source tree was created')
        checkpoint.parent.mkdir(exist_ok=True)
        manifest = checkpoint_identity(rel, repo_head, uc_head, vs, toolset, year, sys.executable, github_sha)
        (REPO / 'build' / CHECKPOINT_MANIFEST).write_text(json.dumps(manifest, sort_keys=True), encoding='utf-8')
        run(['7z', 'a', '-t7z', str(checkpoint), 'src', CHECKPOINT_MANIFEST, '-mx=3', '-mmt=2'], cwd=REPO / 'build')
        if not checkpoint.is_file() or not checkpoint.stat().st_size:
            raise RuntimeError('Checkpoint was not created')
        state = 'checkpoint'
    elif code == 0:
        # Upstream build.py runs package.py with check=False: verify its output explicitly.
        packages = list((REPO / 'build').glob('ungoogled-chromium*.zip'))
        if not packages:
            raise RuntimeError('Build returned success but no Chromium package was produced')
        for package in packages:
            validate_package(package)
        print('Package:', *packages, flush=True)
        state = 'finished'
    else:
        raise RuntimeError(f'build.py failed with exit code {code}; see the full job log')
    with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as out:
        out.write(f'state={state}\n')
    print('State:', state, flush=True)

if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        print(f'::error::{exc}', file=sys.stderr, flush=True)
        sys.exit(1)
