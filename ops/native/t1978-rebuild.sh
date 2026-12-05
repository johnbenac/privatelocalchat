#!/bin/bash
# T1978 / T1161 stage 2: rebuild the compat wasm from UPSTREAM sources as new variants.
# Usage: t1978-rebuild.sh fetch | build <variant> [patch-file ...]
# Runs on Boiler. emsdk 4.0.20 only. Work tree: $T1978_DIR (default /var/tmp/t1978-build).
# The pinned fork source is not retained, so every variant here is an approximation:
# see docs/evidence/t1978/REBUILD.md for every deviation from the pinned base.
set -euo pipefail
D=${T1978_DIR:-/var/tmp/t1978-build}
WLLAMA_TAG=3.5.1                       # upstream tag; the vendored worker names wllama-compat@3.5.1
WLLAMA_COMMIT=766d28e03eeac044fe055327d06b83d3f9b84544
LLAMA_COMMIT=dd4623a74f0c85e6b1dd9ee99a92b9c67cac3708   # submodule of the tag; same as the model quant note
DAWN_TAG=v20260317.182325               # the package upstream 3.5.1 itself downloads (scripts/docker-compose.yml)
NICE="nice -n 15 ionice -c3"
mkdir -p "$D"; cd "$D"
src=$D/wllama
case "${1:-}" in
fetch)
  [ -d "$src" ] || $NICE git clone --quiet --branch "$WLLAMA_TAG" --depth 1 https://github.com/ngxson/wllama "$src"
  [ "$(git -C "$src" rev-parse HEAD)" = "$WLLAMA_COMMIT" ] || { echo "wllama commit mismatch"; exit 1; }
  $NICE git -C "$src" submodule update --init --depth 1
  [ "$(git -C "$src/llama.cpp" rev-parse HEAD)" = "$LLAMA_COMMIT" ] || { echo "llama.cpp commit mismatch"; exit 1; }
  mkdir -p "$D/dawn"
  if [ ! -d "$D/dawn/emdawnwebgpu_pkg" ]; then
    curl -fsSL -o "$D/dawn/pkg.zip" "https://github.com/google/dawn/releases/download/$DAWN_TAG/emdawnwebgpu_pkg-$DAWN_TAG.zip"
    python3 -c "import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])" "$D/dawn/pkg.zip" "$D/dawn"
  fi
  sha256sum "$D/dawn/pkg.zip"
  ;;
build)
  variant=$2; shift 2
  # shellcheck disable=SC1091
  source /var/lib/cosmoshot/emsdk-4.0.20/emsdk_env.sh >/dev/null 2>&1
  emcc --version | head -1 | grep -q ' 4\.0\.20 ' || { echo "need emcc 4.0.20"; exit 1; }
  export EM_CACHE=$D/em-cache
  tree=$D/tree-$variant
  [ ! -e "$tree" ] || { echo "$tree exists; use a new variant name"; exit 1; }
  mkdir -p "$tree"
  $NICE cp -a "$src/." "$tree/"
  for p in "$@"; do ( cd "$tree" && patch --batch --forward -p1 -i "$p" ) ; done
  $NICE emcmake cmake -S "$tree" -B "$tree/build-compat" -DCMAKE_BUILD_TYPE=Release -DWLLAMA_COMPAT=ON \
    -DLLAMA_WASM_MEM64=OFF -DGGML_WEBGPU=ON -DGGML_WEBGPU_JSPI=OFF -DWLLAMA_TEST_BACKEND=OFF \
    -DEMDAWNWEBGPU_DIR="$D/dawn/emdawnwebgpu_pkg" -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_TOOLS=OFF \
    -DLLAMA_BUILD_SERVER=OFF -DLLAMA_BUILD_EXAMPLES=OFF -DGGML_NATIVE=OFF
  $NICE cmake --build "$tree/build-compat" --target wllama --parallel 6
  mkdir -p "$D/out/$variant"
  cp "$tree/build-compat/wllama.wasm" "$tree/build-compat/wllama.js" "$D/out/$variant/"
  ls -l "$D/out/$variant"; sha256sum "$D/out/$variant"/*
  ;;
*) echo "usage: $0 fetch | build <variant> [patch...]"; exit 2;;
esac
