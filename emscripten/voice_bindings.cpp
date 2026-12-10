/**
 * voice_bindings.cpp — the ONLY export surface of watershed_voice.wasm.
 *
 * The river voice's wasm is its own module (CMake target watershed_voice): a
 * standalone wasm with no Emscripten glue, instantiated in the AudioWorklet
 * (riverVoice.worklet.ts) with no imports. The exports are declared once in
 * voice_abi.def and generated into voice_abi_generated.h (scripts/gen-abi.mjs):
 * one `extern "C" wv_<name>` wrapper per export that forwards, argument by
 * argument, to river_voice.h. `gen-abi --check` (pnpm typecheck and every CMake
 * build) holds the header to the .def by type, name and order.
 *
 * Version history
 *   1 — the river voice: createVoice / destroyVoice, allocateVoiceBuffer /
 *       freeVoiceBuffer, pushVoiceFrame (VoiceFrame v1, 64 floats),
 *       renderVoice, resetVoice.
 */

#include "river_voice.h"

// lint:native runs clang-tidy over this TU with the host compile database,
// which has no Emscripten sysroot; the fallback keeps it parseable there.
#if __has_include(<emscripten/emscripten.h>)
#include <emscripten/emscripten.h>
#else
#define EMSCRIPTEN_KEEPALIVE __attribute__((used))
#endif
#include <cstdint>

#define WS_EXPORT extern "C" EMSCRIPTEN_KEEPALIVE

// The generated exports (voice_abi.def → voice_abi_generated.h).
#define WATERSHED_VOICE_ABI_EXPORTS
#include "voice_abi_generated.h"
