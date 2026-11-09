#!/usr/bin/env bash
# Builds and runs Walnut's standalone unit tests (no Chromium checkout needed).
# The third_party/walnut headers are taken from patches/walnut/0001-walnut-core.patch,
# so the tests always exercise exactly what gets compiled into the browser.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(dirname "$here")"
out="${WALNUT_TEST_OUT:-$root/.cache/tests}"
mkdir -p "$out/src"
python3 - "$root/patches/walnut/0001-walnut-core.patch" "$out/src" <<'PY'
import os, re, sys
patch, dest = sys.argv[1], sys.argv[2]
path, lines, new_file = None, [], False
def flush():
    if path and new_file:
        target = os.path.join(dest, path)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, "w") as f:
            f.write("".join(lines))
for line in open(patch):
    if line.startswith("diff --git "):
        flush(); path, lines, new_file = None, [], False
    elif line.startswith("--- /dev/null"):
        new_file = True
    elif line.startswith("+++ b/"):
        path = line[6:].strip()
    elif new_file and path and line.startswith("+"):
        lines.append(line[1:])
flush()
PY
CXX="${CXX:-g++}"
flags=(-std=c++20 -O1 -g -Wall -Wextra -Werror -Wno-unknown-pragmas
       -I"$out/src" -I"$here/shim" -I"$here")
# Use ASan/UBSan when the toolchain has the runtimes.
san=(-fsanitize=address,undefined)
echo 'int main(){}' > "$out/probe.cc"
if ! { "$CXX" "${san[@]}" "$out/probe.cc" -o "$out/probe" && "$out/probe"; } 2>/dev/null; then
  san=()
fi
"$CXX" "${flags[@]}" "${san[@]}" "$here/walnut_noise_test.cc" -o "$out/walnut_noise_test"
"$CXX" "${flags[@]}" "${san[@]}" "$here/walnut_fingerprint_test.cc" -o "$out/walnut_fingerprint_test"
"$out/walnut_noise_test"
shopt -s nullglob
"$out/walnut_fingerprint_test" "$root"/fingerprint/examples/*.json
