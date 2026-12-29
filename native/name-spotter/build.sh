#!/usr/bin/env bash
# Builds the name spotter for the Pi (64-bit Raspberry Pi OS 12 or later) and, on a Mac, for this Mac too.
#   native/name-spotter/build.sh <whisper.cpp v1.9.6 source folder>
# Needs cmake, and Zig as the cross compiler: `python3 -m pip install ziglang==0.17.1` (PYTHON=… picks the Python).
set -euo pipefail
cd "$(dirname "$0")"
whisper="$(cd "${1:?usage: build.sh <whisper.cpp source folder>}" && pwd)"
python="$(command -v "${PYTHON:-python3}")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# CMake wants single programs. Cortex-A72 is the Pi 4 (a Pi 5 runs it too); CMake's own -march would override it.
for tool in cc c++; do
  cat >"$work/$tool" <<EOF
#!/usr/bin/env bash
args=(); for x in "\$@"; do case "\$x" in -march=*) ;; *) args+=("\$x") ;; esac; done
exec "$python" -m ziglang $tool -target aarch64-linux-gnu.2.36 -mcpu=cortex_a72 "\${args[@]}"
EOF
done
for tool in ar ranlib; do printf '#!/bin/sh\nexec "%s" -m ziglang %s "$@"\n' "$python" "$tool" >"$work/$tool"; done
chmod +x "$work"/{cc,c++,ar,ranlib}

build() { # <platform-arch> <cmake options…>
  local to="bin/$1" dir="$work/$1"
  shift
  cmake -S . -B "$dir" -DCMAKE_BUILD_TYPE=Release -DWHISPER_DIR="$whisper" -DBUILD_SHARED_LIBS=OFF -DGGML_OPENMP=OFF \
    -DGGML_METAL=OFF -DGGML_BLAS=OFF -DGGML_ACCELERATE=OFF -DGGML_NATIVE=OFF -DWHISPER_BUILD_EXAMPLES=OFF \
    -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF "$@" >"$dir.log" 2>&1 || { tail -30 "$dir.log" >&2; exit 1; }
  cmake --build "$dir" --target name-spotter -j 6 >>"$dir.log" 2>&1 || { tail -30 "$dir.log" >&2; exit 1; }
  mkdir -p "$to"
  # A new file, not the old one overwritten: macOS kills a signed program whose file changed under it.
  rm -f "$to/name-spotter"
  cp "$dir/name-spotter" "$to/name-spotter"
  echo "✓ $to/name-spotter"
}

build linux-arm64 -DCMAKE_SYSTEM_NAME=Linux -DCMAKE_SYSTEM_PROCESSOR=aarch64 -DCMAKE_C_COMPILER="$work/cc" \
  -DCMAKE_CXX_COMPILER="$work/c++" -DCMAKE_AR="$work/ar" -DCMAKE_RANLIB="$work/ranlib" -DGGML_CPU_ARM_ARCH=armv8-a+crc
if [ "$(uname -sm)" = 'Darwin arm64' ]; then build darwin-arm64; fi
