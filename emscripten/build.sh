#!/bin/bash
# Build script for Watershed Emscripten WASM module
#
# Usage:
#   ./build.sh              # single-threaded release build → ../public/ (the shipped pair)
#   ./build.sh --debug      # debug build (assertions, SAFE_HEAP, -O0) → build-debug/out/
#   ./build.sh --compdb     # configure shipping Release flags only; symlink the editor DB
#
# Output of the default build (written to ../public/ so Vite serves them):
#   watershed_native.js          — Emscripten glue
#   watershed_native.wasm        — WASM binary
# plus src/systems/water/wasmArtifactStamp.ts, and the river voice — a second,
# standalone module for the AudioWorklet (WASM.md, watershed_voice):
#   src/systems/audio/riverVoice/watershed_voice.wasm   (Vite hashes it into assets/)
#   src/systems/audio/riverVoice/voiceArtifactStamp.ts
#
# Only the default build ever writes public/, the voice module or the stamps. --debug always
# builds aside: the committed single-thread pair is the only shipped build,
# and production sends no COOP/COEP (#454, #461). There is no threads
# variant (retired in #533, WASM.md).
#
# Toolchain pin (#467): the shipped pair must come from the emcc named in
# emscripten/EMCC_VERSION. This script builds with the first emsdk whose emcc
# matches the pin (<repo>/emsdk first — see scripts/emsdk-pinned.sh). A
# mismatch is fatal. WATERSHED_ALLOW_EMCC_MISMATCH=1 builds anyway, but into
# build/out/ — never public/, never the stamp.
#
# Flag reconciliation: this script is a thin wrapper around emscripten/CMakeLists.txt.
# Do not duplicate compile/link flags here — edit CMakeLists.txt instead.

set -euo pipefail

DEBUG_BUILD=0
COMPDB_ONLY=0

for arg in "$@"; do
    case "$arg" in
        --debug) DEBUG_BUILD=1 ;;
        --compdb) COMPDB_ONLY=1 ;;
        *) echo "[build:wasm] unknown argument: $arg" >&2; exit 2 ;;
    esac
done
if [ "$COMPDB_ONLY" -eq 1 ] && [ "$DEBUG_BUILD" -eq 1 ]; then
    echo "[build:wasm] --compdb requires the shipping Release configuration, not --debug." >&2
    exit 2
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
PUBLIC_DIR="$REPO_ROOT/public"
VOICE_DIR="$REPO_ROOT/src/systems/audio/riverVoice"
PINNED_EMCC_VERSION="$(tr -d '[:space:]' < "$SCRIPT_DIR/EMCC_VERSION")"

emcc_version() {
    emcc --version 2>/dev/null | head -n1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n1 || true
}

# Version an emsdk_env.sh would activate, without touching this shell.
emsdk_version() {
    bash -c 'source "$1" >/dev/null 2>&1; emcc --version 2>/dev/null' _ "$1" \
        | head -n1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n1 || true
}

CANDIDATES=(
    "$REPO_ROOT/emsdk/emsdk_env.sh"
    /content/build*/emsdk/emsdk_env.sh
    "$HOME/emsdk/emsdk_env.sh"
    "/usr/local/emsdk/emsdk_env.sh"
    "/opt/emsdk/emsdk_env.sh"
    "/root/emsdk/emsdk_env.sh"
)

# An emcc already on PATH at the pin wins (CI's setup-emsdk). Otherwise use
# the first emsdk at the pin. With none at the pin, keep a PATH emcc if there
# is one, else the first emsdk found, so the mismatch below names a real
# version instead of "not found".
if [ "$(emcc_version)" != "$PINNED_EMCC_VERSION" ]; then
    FIRST_FOUND=""
    PINNED_FOUND=""
    for f in "${CANDIDATES[@]}"; do
        [ -f "$f" ] || continue
        [ -n "$FIRST_FOUND" ] || FIRST_FOUND="$f"
        if [ "$(emsdk_version "$f")" = "$PINNED_EMCC_VERSION" ]; then
            PINNED_FOUND="$f"
            break
        fi
    done
    if [ -n "$PINNED_FOUND" ]; then
        # shellcheck source=/dev/null
        source "$PINNED_FOUND" >/dev/null 2>&1
    elif ! command -v emcc &>/dev/null && [ -n "$FIRST_FOUND" ]; then
        # shellcheck source=/dev/null
        source "$FIRST_FOUND" >/dev/null 2>&1
    fi
fi

if ! command -v emcmake &>/dev/null; then
    echo "[build:wasm] Emscripten not found. Install the pinned toolchain with:" >&2
    echo "[build:wasm]   bash scripts/emsdk-pinned.sh" >&2
    exit 1
fi

EMCC_VER="$(emcc_version)"
EMCC_MISMATCH=0
if [ "$EMCC_VER" != "$PINNED_EMCC_VERSION" ]; then
    EMCC_MISMATCH=1
    echo "[build:wasm] emcc ${EMCC_VER:-unknown} != pinned ${PINNED_EMCC_VERSION}." >&2
    if [ "$COMPDB_ONLY" -eq 1 ]; then
        echo "[native:compdb] The shipping database requires the pinned compiler; the mismatch override is only for aside builds." >&2
        exit 1
    fi
    if [ "${WATERSHED_ALLOW_EMCC_MISMATCH:-}" != "1" ]; then
        echo "[build:wasm] The shipped public/watershed_native.{js,wasm} must come from ${PINNED_EMCC_VERSION}." >&2
        echo "[build:wasm] Run 'bash scripts/emsdk-pinned.sh', or set WATERSHED_ALLOW_EMCC_MISMATCH=1" >&2
        echo "[build:wasm] to build aside into emscripten/build/out/ (public/ is left alone)." >&2
        exit 1
    fi
fi

BUILD_DIR="$SCRIPT_DIR/build"
if [ "$DEBUG_BUILD" -eq 1 ]; then
    BUILD_DIR="$SCRIPT_DIR/build-debug"
fi
OUTPUT_DIR="$PUBLIC_DIR"
VOICE_OUTPUT_DIR="$VOICE_DIR"
SHIPPED=1
if [ "$DEBUG_BUILD" -eq 1 ] || [ "$EMCC_MISMATCH" -eq 1 ]; then
    OUTPUT_DIR="$BUILD_DIR/out"
    VOICE_OUTPUT_DIR="$BUILD_DIR/out"
    SHIPPED=0
fi

if [ "$DEBUG_BUILD" -eq 1 ]; then
    echo "Building watershed_native.js (debug via CMake, emcc $EMCC_VER)..."
else
    echo "Building watershed_native.js (single-threaded, optimised via CMake, emcc $EMCC_VER)..."
fi

CMAKE_BUILD_TYPE=Release
if [ "$DEBUG_BUILD" -eq 1 ]; then
    CMAKE_BUILD_TYPE=Debug
fi

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR" "$OUTPUT_DIR"

pushd "$BUILD_DIR" >/dev/null
emcmake cmake .. \
  -DCMAKE_BUILD_TYPE="$CMAKE_BUILD_TYPE" \
  -DWATERSHED_OUTPUT_DIR="$OUTPUT_DIR" \
  -DWATERSHED_VOICE_OUTPUT_DIR="$VOICE_OUTPUT_DIR"
# Which compiler configured this tree: scripts/native-compdb.mjs --verify (pnpm
# typecheck:native) compares it with the pin, so a tree left over from another emcc fails.
printf '%s\n' "$EMCC_VER" > "$BUILD_DIR/.emcc-version"
if [ "$COMPDB_ONLY" -eq 1 ]; then
    # The editor sysroot comes from the emsdk that just configured the database
    # ($EMSDK after emsdk_env.sh, else the emcc's own cache), never a relative guess.
    if [ -n "${EMSDK:-}" ] && [ -d "$EMSDK/upstream/emscripten/cache/sysroot" ]; then
        SYSROOT="$EMSDK/upstream/emscripten/cache/sysroot"
    else
        SYSROOT="$(em-config CACHE)/sysroot"
    fi
    node "$REPO_ROOT/scripts/native-compdb.mjs" --clangd "$SYSROOT"
    node "$REPO_ROOT/scripts/native-compdb.mjs" --verify
    ln -sfn build/compile_commands.json "$SCRIPT_DIR/compile_commands.json"
    popd >/dev/null
    echo "[native:compdb] emscripten/compile_commands.json → build/compile_commands.json (Release, emcc $EMCC_VER)."
    exit 0
fi
cmake --build . --config "$CMAKE_BUILD_TYPE"
popd >/dev/null

OUTPUT_JS="$OUTPUT_DIR/watershed_native.js"
OUTPUT_WASM="$OUTPUT_DIR/watershed_native.wasm"
if [ ! -f "$OUTPUT_JS" ] || [ ! -f "$OUTPUT_WASM" ]; then
    echo "Build failed — no output produced." >&2
    exit 1
fi

echo ""
echo "Build successful!"
echo "  → $OUTPUT_JS"
echo "  WASM size: $(wc -c < "$OUTPUT_WASM") bytes"

# The glue names the wasm it was linked with (#467). The loader fetches the
# wasm once, hashes those bytes, hands them to the factory as wasmBinary, and
# checks both the bytes and this export against WASM_BINARY_SHA — so neither
# file is fetched twice and a glue from another build is still caught.
WASM_SHA=$(sha256sum < "$OUTPUT_WASM" | cut -c1-16)
printf '\nexport const WATERSHED_WASM_SHA = "%s";\n' "$WASM_SHA" >> "$OUTPUT_JS"

# Symbol map (#502): `N:name` per wasm function index, emitted next to the glue.
# It must not ship (it names every internal function), so move it out of the
# output dir. The shipped pair's map is committed with it as
# emscripten/watershed_native.symbols — Vite copies it into build-sourcemaps/
# and scripts/wasm-symbolicate.mjs reads it; aside builds keep theirs in
# $BUILD_DIR.
SYMBOLS_EMITTED="$OUTPUT_DIR/watershed_native.js.symbols"
if [ -f "$SYMBOLS_EMITTED" ]; then
    if [ "$SHIPPED" -eq 1 ]; then
        mv "$SYMBOLS_EMITTED" "$SCRIPT_DIR/watershed_native.symbols"
        echo "  Symbol map: $SCRIPT_DIR/watershed_native.symbols"
    else
        mv "$SYMBOLS_EMITTED" "$BUILD_DIR/watershed_native.symbols"
        echo "  Symbol map: $BUILD_DIR/watershed_native.symbols"
    fi
fi

# sha256(glue || wasm)[:16]: the pair's identity for cache-busting URLs,
# deploy manifests and verify:deploy (scripts/check-build-manifest.mjs).
STAMP=$(cat "$OUTPUT_JS" "$OUTPUT_WASM" | sha256sum | cut -c1-16)
if [ "$SHIPPED" -eq 1 ]; then
    STAMP_FILE="$REPO_ROOT/src/systems/water/wasmArtifactStamp.ts"
    cat > "$STAMP_FILE" <<EOF
/** Generated by emscripten/build.sh — do not edit by hand. */
/** sha256(glue || wasm)[:16] — the shipped pair's identity. */
export const WASM_ARTIFACT_STAMP = '${STAMP}';
/** sha256(wasm)[:16] — the loader checks the fetched bytes and the glue's WATERSHED_WASM_SHA against it. */
export const WASM_BINARY_SHA = '${WASM_SHA}';
EOF
    echo "  Artifact stamp: ${STAMP} (wasm ${WASM_SHA})"
else
    echo "  Built aside in $OUTPUT_DIR (stamp ${STAMP}, not written)."
    echo "  public/ and wasmArtifactStamp.ts are untouched."
fi

# The river voice (watershed_voice.wasm): no glue, so its identity is the
# wasm alone. The worklet loader checks the fetched bytes against
# VOICE_WASM_SHA before it hands them to the AudioWorklet.
OUTPUT_VOICE="$VOICE_OUTPUT_DIR/watershed_voice.wasm"
if [ ! -f "$OUTPUT_VOICE" ]; then
    echo "Build failed — no watershed_voice.wasm produced." >&2
    exit 1
fi
VOICE_SHA=$(sha256sum < "$OUTPUT_VOICE" | cut -c1-16)
echo "  → $OUTPUT_VOICE ($(wc -c < "$OUTPUT_VOICE") bytes)"
# Its symbol map (#502), like the pair's: committed next to the sources, never shipped.
for VOICE_SYMBOLS in "$OUTPUT_VOICE.symbols" "$VOICE_OUTPUT_DIR/watershed_voice.symbols"; do
    [ -f "$VOICE_SYMBOLS" ] || continue
    if [ "$SHIPPED" -eq 1 ]; then
        mv "$VOICE_SYMBOLS" "$SCRIPT_DIR/watershed_voice.symbols"
    else
        mv "$VOICE_SYMBOLS" "$BUILD_DIR/watershed_voice.symbols"
    fi
    break
done
if [ "$SHIPPED" -eq 1 ]; then
    cat > "$VOICE_DIR/voiceArtifactStamp.ts" <<EOF
/** Generated by emscripten/build.sh — do not edit by hand. */
/** sha256(watershed_voice.wasm)[:16] — the worklet loader checks the fetched bytes against it. */
export const VOICE_WASM_SHA = '${VOICE_SHA}';
EOF
    echo "  Voice stamp: ${VOICE_SHA}"
else
    echo "  Voice built aside in $VOICE_OUTPUT_DIR (sha ${VOICE_SHA}, stamp not written)."
fi
