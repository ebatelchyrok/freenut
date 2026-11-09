# Copyright 2026 The FreeNut Authors
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Conservative Windows toolchain recovery; never deletes source or output trees."""
import datetime
import json
import os
from pathlib import Path
import re
import shutil
import subprocess


class RecoveryError(Exception):
    pass


def version_key(name):
    return tuple(map(int, name.split('.'))) if re.fullmatch(r'\d+(?:\.\d+)+', name) else ()


def find_visual_studio(env):
    paths = []
    for key, year in (('GYP_MSVS_OVERRIDE_PATH', None), ('vs2022_install', '2022'), ('vs2026_install', '2026'), ('VSINSTALLDIR', None)):
        if env.get(key):
            paths.append((Path(env[key]), year))
    vswhere = Path(env.get('ProgramFiles(x86)', r'C:\Program Files (x86)')) / 'Microsoft Visual Studio' / 'Installer' / 'vswhere.exe'
    if vswhere.is_file():
        try:
            result = subprocess.run([str(vswhere), '-products', '*', '-prerelease', '-format', 'json'], capture_output=True, timeout=30, check=False)
            entries = json.loads(result.stdout.decode('utf-8-sig', errors='replace'))
            for entry in entries:
                if entry.get('installationPath'):
                    major = str(entry.get('installationVersion', '')).split('.')[0]
                    year = {'17': '2022', '18': '2026'}.get(major)
                    paths.append((Path(entry['installationPath']), year))
        except (OSError, subprocess.TimeoutExpired, ValueError, TypeError):
            pass
    # Prefer installer metadata to guessed years when a path occurs twice.
    metadata = {str(p).lower(): year for p, year in paths if year}
    candidates = []
    for vs, year in paths:
        base = vs / 'VC' / 'Tools' / 'MSVC'
        if not base.is_dir() or not (vs / 'VC' / 'Auxiliary' / 'Build' / 'vcvars64.bat').is_file():
            continue
        year = metadata.get(str(vs).lower()) or ('2026' if '2026' in vs.parts else '2022')
        for p in base.iterdir():
            version = version_key(p.name)
            if version and version >= (14, 43) and (p / 'atlmfc' / 'include' / 'atldef.h').is_file() and (p / 'bin' / 'Hostx64' / 'x64' / 'cl.exe').is_file():
                candidates.append((version, str(vs), p.name, year))
    if not candidates:
        return None
    _, vs, toolset, year = max(candidates)
    return Path(vs), toolset, year


def clean_environment(base, extra, vs, year="2022"):
    # None removes inherited variables in the subprocess only, not in the user's system.
    result = dict(extra)
    for key in base:
        k = key.upper()
        if k.startswith('VSCMD_') or k in {'VSINSTALLDIR', 'VCINSTALLDIR', 'VCTOOLSINSTALLDIR', 'VCTOOLSVERSION', 'VISUALSTUDIOVERSION', 'WINDOWSSDKDIR', 'WINDOWSSDKVERSION', 'WINDOWSSDKLIBVERSION', 'UNIVERSALCRTSDKDIR', 'UCRTVERSION', 'PLATFORM', 'INCLUDE', 'LIB', 'LIBPATH', 'CL', '_CL_'}:
            result[key] = None
    entries, seen = [], set()
    for entry in extra.get('PATH', '').split(os.pathsep):
        key = entry.strip().strip('"').lower().replace('/', '\\')
        vs_key = str(vs).strip().lower().replace('/', '\\').rstrip('\\')
        if not key or key in seen or '\\microsoft visual studio\\' in key or key == vs_key or key.startswith(vs_key + '\\'):
            continue
        seen.add(key)
        entries.append(entry)
    result.update({'PATH': os.pathsep.join(entries), 'vs2022_install': None, 'vs2026_install': None, f'vs{year}_install': str(vs), 'GYP_MSVS_OVERRIDE_PATH': str(vs), 'DEPOT_TOOLS_WIN_TOOLCHAIN': '0', 'PYTHONUTF8': '1'})
    return result


def merged_environment(base, extra):
    result = dict(base)
    for key, value in extra.items():
        # Windows environment names are case-insensitive.
        for old in list(result):
            if old.lower() == key.lower():
                result.pop(old)
        if value is not None:
            result[key] = value
    return result


def write_changed(path, before, after, log):
    if before == after:
        return False
    backup = path.with_name(path.name + '.walnut-backup-' + datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f'))
    shutil.copy2(path, backup)
    path.write_bytes(after.encode('utf-8'))
    log(f'Updated {path}; backup: {backup}')
    return True


def patch_platform(path, version, log):
    text = path.read_bytes().decode('utf-8')
    pat = re.compile(r'call "%s"(?: -vcvars_ver=\d+(?:\.\d+)+)? >nul')
    if len(pat.findall(text)) != 2:
        raise RecoveryError(f'Unexpected vcvars format in {path}; no changes made to this file.')
    after = pat.sub(f'call "%s" -vcvars_ver={version} >nul', text)
    if '# WALNUT_SELECTED_VS' not in after:
        anchor = '    vswhere_exe ='
        if after.count(anchor) != 1 or 'import os' not in after:
            raise RecoveryError(f'Unexpected VS discovery format in {path}; no changes made to this file.')
        nl = '\r\n' if '\r\n' in after else '\n'
        block = nl.join([
            '    # WALNUT_SELECTED_VS: use the same installation as the selected toolset',
            '    override = os.environ.get("GYP_MSVS_OVERRIDE_PATH")',
            '    if override:',
            '        vcvars = Path(override, "VC/Auxiliary/Build/vcvars{}.bat".format(name))',
            '        if not vcvars.is_file():',
            '            raise RuntimeError("Selected Visual Studio has no vcvars: {}".format(vcvars))',
            '        return vcvars',
            '',
        ])
        after = after.replace(anchor, block + anchor, 1)
    write_changed(path, text, after, log)


def patch_sources(src, version, log):
    path = src / 'build/toolchain/win/setup_toolchain.py'
    if not path.is_file():
        raise RecoveryError(f'Missing {path}; sources were not removed.')
    text = path.read_bytes().decode('utf-8')
    block = re.compile(r'^        # WALNUT_RECOVERY_TOOLSET:[^\r\n]*\r?\n        args\.append\("-vcvars_ver=\d+(?:\.\d+)+"\)\r?\n', re.M)
    cleaned = block.sub('', text)
    anchor = '        variables = _LoadEnvFromBat(args)'
    if cleaned.count(anchor) != 1:
        raise RecoveryError(f'Unexpected toolchain format in {path}; no changes made to this file.')
    nl = '\r\n' if '\r\n' in cleaned else '\n'
    after = cleaned.replace(anchor, f'        # WALNUT_RECOVERY_TOOLSET: select MSVC with ATL{nl}        args.append("-vcvars_ver={version}"){nl}' + anchor, 1)
    write_changed(path, text, after, log)
    path = src / 'tools/win/setenv.py'
    if not path.is_file():
        raise RecoveryError(f'Missing {path}; sources were not removed.')
    text = path.read_bytes().decode('utf-8')
    pat = re.compile(r'''print\('"%s" amd64(?: -vcvars_ver=\d+(?:\.\d+)+)?' % script_path\)''')
    if len(pat.findall(text)) != 1:
        raise RecoveryError(f'Unexpected setenv format in {path}; no changes made to this file.')
    write_changed(path, text, pat.sub(f'''print('"%s" amd64 -vcvars_ver={version}' % script_path)''', text), log)


def disable_unused(path, name, log):
    text = path.read_bytes().decode('utf-8')
    pat = re.compile(r'(?m)^([ \t]*)' + re.escape(name) + r'[ \t]*=[ \t]*(?:true|false|-?\d+|"(?:[^"\\]|\\.)*")[ \t]*(?:\#[^\r\n]*)?(?=\r?$)')
    hits = list(pat.finditer(text))
    if len(hits) != 1:
        raise RecoveryError(f'Cannot safely disable unused GN argument {name}: expected one scalar assignment, found {len(hits)}.')
    hit = hits[0]
    after = text[:hit.start()] + hit.group(1) + '# Disabled unused by Walnut: ' + text[hit.start()+len(hit.group(1)):hit.end()] + text[hit.end():]
    write_changed(path, text, after, log)


def prepare_source(repo, version, lean, env, log):
    src = repo / 'build/src'
    patch_sources(src, version, log)
    out = src / 'out/Default'
    gn, args = out / 'gn.exe', out / 'args.gn'
    if not gn.is_file() or not args.is_file():
        log('GN executable or args are not yet present; platform build will generate them.')
        return
    text = args.read_bytes().decode('utf-8')
    if lean and not re.search(r'(?m)^\s*enable_precompiled_headers\s*=', text):
        nl = '\r\n' if '\r\n' in text else '\n'
        write_changed(args, text, text + ('' if text.endswith(('\n', '\r')) else nl) + 'enable_precompiled_headers=false' + nl, log)
    full_env = merged_environment(os.environ, env)
    for attempt in range(31):
        try:
            proc = subprocess.run([str(gn), 'gen', 'out/Default', '--fail-on-unused-args'], cwd=src, env=full_env, capture_output=True, timeout=300)
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise RecoveryError(f'Could not run GN: {exc}') from exc
        output = (proc.stdout + proc.stderr).decode('utf-8', errors='replace')
        if proc.returncode == 0:
            log('GN configuration generated successfully; incremental build can resume.')
            verify_atl(src, out, version, full_env, log)
            return
        match = re.search(r'The variable "([A-Za-z_][A-Za-z_0-9]*)" was set as a build argument', output)
        if not match or 'ERROR at build arg file' not in output or attempt == 30:
            raise RecoveryError('GN failed; output follows:\n' + output[-12000:])
        disable_unused(args, match.group(1), log)


def verify_atl(src, out, version, env, log):
    ninja = src / 'third_party/ninja/ninja.exe'
    if not ninja.is_file():
        log('Ninja not yet available; could not verify the generated ATL include path.')
        return
    try:
        result = subprocess.run([str(ninja), '-C', str(out), '-t', 'commands', 'obj/base/base/atl_throw.obj'], cwd=src, env=env, capture_output=True, timeout=180)
    except (OSError, subprocess.TimeoutExpired) as exc:
        log(f'Could not verify generated ATL command: {exc}')
        return
    output = (result.stdout + result.stderr).decode('utf-8', errors='replace')
    lines = [line.replace('\\', '/').lower() for line in output.splitlines() if 'atl_throw.cc' in line.lower()]
    if result.returncode or not lines:
        log('ATL compile target not found for verification in this Chromium version.')
        return
    if not any((version + '/atlmfc/include').lower() in line for line in lines):
        raise RecoveryError(f'Generated ATL compile command does not reference MSVC {version}/atlmfc/include. Check the Visual Studio C++ ATL installation; sources were preserved.')
    log(f'Verified ATL include path for MSVC {version}.')
