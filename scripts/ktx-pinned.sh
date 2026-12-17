#!/bin/bash
# Install the pinned KTX-Software CLI (textures/KTX_VERSION) into ./ktx-sdk (#597 C.3 A).
#
#   bash scripts/ktx-pinned.sh              # → <repo>/ktx-sdk (git-ignored)
#   WATERSHED_KTX_DIR=/opt/ktx-pin bash scripts/ktx-pinned.sh
#
# The texture twin of scripts/emsdk-pinned.sh: scripts/build-textures.mjs looks in
# <repo>/ktx-sdk first and refuses any `ktx` whose version is not the pin, so
# `pnpm build:textures` / `pnpm check:textures` encode with the same binary as CI
# on every machine (Basis output is byte-stable for one encoder version, not across
# versions). Each release archive is checked against the SHA256 below before it is
# unpacked; a pin bump updates KTX_VERSION and these hashes together. Nothing here
# touches a system-wide install.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
PIN="$(tr -d '[:space:]' < "$REPO_ROOT/textures/KTX_VERSION")"
KTX_DIR="${WATERSHED_KTX_DIR:-$REPO_ROOT/ktx-sdk}"
BASE_URL="https://github.com/KhronosGroup/KTX-Software/releases/download/v$PIN"

# Release asset → sha256, for the pin above (KTX-Software v4.4.2).
case "$PIN" in
    4.4.2) ;;
    *) echo "[ktx-pinned] no hashes recorded for $PIN: update scripts/ktx-pinned.sh with the pin" >&2; exit 1 ;;
esac
case "$(uname -s)-$(uname -m)" in
    Linux-x86_64)  ASSET="KTX-Software-$PIN-Linux-x86_64.tar.bz2"; SHA="a8781bad05f9624edbf910b7f258cd0a4ba7d3e63b49ecc0a0ab440bf6a0a245" ;;
    Linux-aarch64) ASSET="KTX-Software-$PIN-Linux-arm64.tar.bz2";  SHA="60382e7b842177b8048bd58ccdc770383f8ef65b94452a25d3afdb55f2405c5a" ;;
    Darwin-arm64)  ASSET="KTX-Software-$PIN-Darwin-arm64.pkg";     SHA="500bd8f9d63358c3f3a0d83b724c8574436a72c37dc0e4bad90ec1ca38032c3c" ;;
    Darwin-x86_64) ASSET="KTX-Software-$PIN-Darwin-x86_64.pkg";    SHA="efecc685ab891a6e119a9fdc8cbe038e135f9a367eb2f5d8a059553f947f1fea" ;;
    *) echo "[ktx-pinned] no KTX-Software $PIN build for $(uname -s)-$(uname -m); install it by hand and set KTX_BIN" >&2; exit 1 ;;
esac

if [ -x "$KTX_DIR/bin/ktx" ] && [ "$(cat "$KTX_DIR/.pin" 2>/dev/null)" = "$PIN" ]; then
    echo "[ktx-pinned] ktx $PIN already in $KTX_DIR"
    exit 0
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
echo "[ktx-pinned] downloading $ASSET"
curl -fsSL --retry 4 -o "$TMP/$ASSET" "$BASE_URL/$ASSET"
GOT="$( (sha256sum "$TMP/$ASSET" 2>/dev/null || shasum -a 256 "$TMP/$ASSET") | cut -d' ' -f1)"
if [ "$GOT" != "$SHA" ]; then
    echo "[ktx-pinned] $ASSET sha256 is $GOT, expected $SHA" >&2
    exit 1
fi

rm -rf "$KTX_DIR"
mkdir -p "$KTX_DIR"
case "$ASSET" in
    *.tar.bz2)
        tar -xjf "$TMP/$ASSET" -C "$TMP"
        cp -R "$TMP/KTX-Software-$PIN-"*/. "$KTX_DIR/"
        ;;
    *.pkg)
        pkgutil --expand-full "$TMP/$ASSET" "$TMP/pkg"
        # The tools component carries bin/ and lib/ under its Payload.
        PAYLOAD="$(find "$TMP/pkg" -type d -name Payload | while read -r p; do [ -x "$p/bin/ktx" ] || [ -x "$p/usr/local/bin/ktx" ] && echo "$p"; done | head -n1)"
        [ -n "$PAYLOAD" ] || { echo "[ktx-pinned] no ktx binary in $ASSET" >&2; exit 1; }
        [ -d "$PAYLOAD/usr/local" ] && PAYLOAD="$PAYLOAD/usr/local"
        cp -R "$PAYLOAD/." "$KTX_DIR/"
        # libktx sits beside the tools; the payload names it by its install path.
        LIBS="$(find "$TMP/pkg" -name 'libktx*.dylib' -print -quit | xargs dirname)"
        mkdir -p "$KTX_DIR/lib" && cp -R "$LIBS/." "$KTX_DIR/lib/"
        ;;
esac
echo "$PIN" > "$KTX_DIR/.pin"

VERSION="$(LD_LIBRARY_PATH="$KTX_DIR/lib" DYLD_LIBRARY_PATH="$KTX_DIR/lib" "$KTX_DIR/bin/ktx" --version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n1)"
if [ "$VERSION" != "$PIN" ]; then
    echo "[ktx-pinned] installed ktx is $VERSION, expected $PIN" >&2
    exit 1
fi
echo "[ktx-pinned] ktx $PIN ready in $KTX_DIR"
