# Watershed — C++ / Emscripten WASM Module

This document describes the custom WebAssembly module used by Watershed for
performance-critical water simulation and physics calculations.

---

## Overview

The module lives in `emscripten/` and is compiled to
`public/watershed_native.js` + `public/watershed_native.wasm` using
[Emscripten](https://emscripten.org/).

The export surface is declared once in `emscripten/abi.def` (ABI 19; one source since ABI 18, #575); the TypeScript
binding is `src/systems/water/wasmAbi.ts` over the generated `wasmAbi.generated.ts`, and the
heap-backed helpers (`createSWEGrid`, `createWaterForceBatch`) are in `WatershedWasm.ts`.

### Why C++/WASM?

| Concern | JS/GPU approach | C++/WASM approach |
|---------|----------------|-------------------|
| Shallow water equations | Too slow in JS at 60 FPS | Near-native, ≥60 FPS |
| Buoyancy / drag physics | Float32 ops in useFrame | Tight inner loop in C++ |
| Particle sim (1 000+) | GC pressure, branch misses | SIMD, zero GC |
| Portability | Must polyfill on old hardware | Same binary, any modern browser |

---

## Directory layout

```
emscripten/
├── common.h          # Shared constants, extent caps, Vec2/Vec3, clampf, heapSpan / heapPlane — host-clean
├── forces.h          # WaterForceResult + water-force declarations — host-clean
├── forces.cpp        # Buoyancy / drag / flow / batched water forces
├── swe.h             # Shallow-water solver + heap grid declarations — host-clean
├── swe.cpp           # Nonlinear HLL stepper; SIMD lift/CFL/damping only
├── simdf32.h         # Portable f32x4 (wasm_simd128 / SSE2 / NEON / scalar)
├── chores.h          # gpu-chores (reduce/hist/downsample/blur) + packSurfaceField — host-clean
├── chores.cpp        # Generic grid helpers; not SWE
├── particles.h       # SoA waterfall / splash integrate — host-clean
├── particles.cpp     # Euler + chute recycle / age — visual only; the node renderer steps these on the GPU (#595 A, RENDERER.md *GPU particles*)
├── routing.h         # Channel routing along the campaign chain — host-clean
├── routing.cpp       # Kinematic-storage routing + edge-stage rating (ABI 10)
├── abi.def           # THE C ABI (#575): every export, its kinds/units, return, header; X-macro syntax
├── abi_generated.h   # GENERATED from abi.def (scripts/gen-abi.mjs): constants + the extern "C" ws_* wrappers
├── bindings.cpp      # Includes the generated wrappers; the only Emscripten include
├── fuzz-seeds/       # Committed libFuzzer seeds, one per finite-or-refused case (scripts/fuzz-seeds.mjs)
├── host_smoke.cpp    # Host assert runner (no Emscripten headers), sentinels included
├── fuzz_input.h      # Byte reader shared by the libFuzzer targets (host only)
├── swe_fuzz.cpp      # libFuzzer: step / inflow step / event / scroll
├── chores_fuzz.cpp   # libFuzzer: reduce / histograms / downsample / blur (#502)
├── forces_fuzz.cpp   # libFuzzer: forces (single + batch), particle SoA (#502)
├── routing_fuzz.cpp  # libFuzzer: routing, special scalars (NaN / ±inf / denormals)
├── river_voice.h/.cpp     # The river voice DSP core (granular / modal water synth) — host-clean
├── voice_abi.def          # The voice module's C ABI (same X-macro syntax as abi.def)
├── voice_abi_generated.h  # GENERATED from voice_abi.def: VOICE_* constants + the wv_* wrappers
├── voice_bindings.cpp     # The voice module's only Emscripten include
├── voice_digest.h         # The voice's golden: a fixed VoiceFrame scenario + kVoiceDigest
├── river_voice_fuzz.cpp   # libFuzzer: frames (physical / edge / raw), render counts, twin voices
├── watershed_native.symbols # `N:name` symbol map of the committed wasm (build.sh; never in public/)
├── watershed_voice.symbols  # the same for the committed voice module
├── build.sh          # Thin WASM wrapper (flags live in CMake); enforces the emcc pin
├── EMCC_VERSION      # The pinned emcc (4.0.23) — read by build.sh and scripts/emsdk-pinned.sh
└── CMakeLists.txt    # Compute static lib + WASM exe + host smoke; compile_commands ON

src/systems/water/
├── wasmAbi.generated.ts    # GENERATED from abi.def: branded export interface, WASM_ABI table, constants
├── wasmAbi.ts              # WatershedNativeModule, bindNativeModule(), heap helpers (re-exports the generated half)
├── wasmUnits.ts            # The brands: Ptr<F32>, Seconds, Metres, Cells, … (erased; a plain number passes)
├── wasmLoader.ts           # fetch once, hash once, instantiate, bind — getWasm() + the worker's loader
├── wasmTrap.ts             # name the function a trap happened in (symbol map / name section)
├── WatershedWasm.ts        # createSWEGrid / createWaterForceBatch (heap views)
├── waterForceFallback.ts   # pure-TS twin of forces.cpp
└── wasmArtifactStamp.ts    # pair stamp + wasm hash, written by build.sh

src/systems/audio/riverVoice/   # the second module: imported by Vite (`?url`), not served from public/
├── watershed_voice.wasm         # COMMITTED: the standalone voice module (no imports, fixed 256 KiB heap)
├── voiceArtifactStamp.ts        # its sha256 prefix, written by build.sh
├── voiceAbi.generated.ts        # GENERATED from voice_abi.def
└── riverVoiceEngine.ts          # bind + a heap-view engine (the worklet's and the tests' one door)

public/               # COMMITTED build artefacts — the shipped pair
├── watershed_native.js
└── watershed_native.wasm
```

`main.cpp` is gone (#354 split the module into the TUs above). Hard rules:

- `<emscripten/emscripten.h>` appears only in `bindings.cpp`, the plain C ABI (#467). Compute
  TUs build on the host too.
- Every export is `extern "C" EMSCRIPTEN_KEEPALIVE ws_<name>` (JS: `Module._ws_<name>`),
  declared in `abi.def` and generated into `abi_generated.h` (#575). Only scalars and heap byte
  offsets cross; the one struct result (`RoutedEdge`) and the particle seeds are written through a
  trailing out-pointer, and the generated header `static_assert`s the struct's packed float
  layout field by field.
- Every TU, `bindings.cpp` included, compiles with `-fno-rtti -fno-exceptions` — the wasm build
  and, since #575, the host smoke, sanitizer and fuzz builds too, so the host tests the same
  language that ships. There is no `--bind` and no RTTI anywhere in the release link.
- No target has `-pthread` / `SHARED_MEMORY`: there is one single-thread build
  (*Threads (retired)*, #533).

---

## Building

### Toolchain pin (#467)

The shipped pair must come from the emcc named in `emscripten/EMCC_VERSION` (**4.0.23**,
the same version CI's `setup-emsdk` installs). Install it once, into the repo-local
(git-ignored) `./emsdk`, without touching any system emsdk:

```bash
bash scripts/emsdk-pinned.sh                                   # → ./emsdk
WATERSHED_EMSDK_DIR=/opt/emsdk-4.0.23 bash scripts/emsdk-pinned.sh   # or anywhere else
```

`build.sh` uses an `emcc` already on `PATH` if it is at the pin; otherwise it sources the
first emsdk **at the pin** among `./emsdk`, `~/emsdk`, `/usr/local/emsdk`, `/opt/emsdk`,
`/root/emsdk`. A box whose only emsdk is 6.x therefore cannot silently rebuild the shipped
pair:

| Situation | Result |
|-----------|--------|
| emcc at the pin | Builds `public/watershed_native.{js,wasm}` and rewrites `wasmArtifactStamp.ts` |
| emcc ≠ pin | **Exits 1**; `public/` and the stamp are untouched |
| emcc ≠ pin, `WATERSHED_ALLOW_EMCC_MISMATCH=1` | Builds into `emscripten/build/out/` only — never `public/`, never the stamp |
| No emcc at all | Exits 1 and points at `scripts/emsdk-pinned.sh` |
| `--debug` | Always builds aside (`build-debug/out/`) |

Rebuilding unchanged sources at the pin reproduces the committed pair byte for byte (CI
asserts this with `git diff --exit-code`), so a matching stamp is good evidence the
toolchain is right. Since the plain C ABI (ABI 12) the pin is a **reproducibility** choice,
not a crash guard: any emcc ≥ 3.1.56 (6.x included) builds the same `_ws_*` export list, and
CI's informational *WASM exports on current emsdk* job checks that on every PR.

| Pin | Pair stamp (wasm sha) | wasm / glue bytes | Notes |
|-----|-----------------------|-------------------|-------|
| 3.1.56 | `da29e1786a1939b6` (`191f66957cab62cc`) | 38,733 / 4,764 | libc++ 17: Debug hardening spelled `_LIBCPP_ENABLE_DEBUG_MODE=1` |
| **4.0.23** (#554 C, 2026-11-11) | `1e884f8a06b365f5` (`02de0f1a8c20811e`) | 38,041 / 3,058 | Debug hardening → `_LIBCPP_HARDENING_MODE_EXTENSIVE`. Every `-s` flag passes `STRICT=1` unchanged, no warnings. The glue detects a worker with `globalThis.WorkerGlobalScope` instead of `typeof importScripts` (`smoke_test.mjs` accepts both) and still reads `wasmBinary` (named in `INCOMING_MODULE_JS_API`), so the loader's verified bytes are the ones that run. `nativeDigest.integration.test.ts` and `host_smoke` goldens unchanged: no FP flag moved a bit. |

### pnpm scripts

| Command | Description |
|---------|-------------|
| `pnpm build` | Vite only. Ships the **committed** pair; does not run emcc |
| `pnpm build:full` | `build:wasm` then Vite (the old `pnpm build`) |
| `pnpm build:wasm` | Release build → `public/` (pinned emcc required) |
| `pnpm build:wasm:debug` | Debug build (assertions, SAFE_HEAP, `-O0 -g3`) → `emscripten/build-debug/out/` |
| `pnpm native:compdb` | Configure only: pinned shipping Release WASM flags → `emscripten/build/compile_commands.json`; symlink `emscripten/compile_commands.json` to it |

To debug the debug build in a browser, copy its pair into `public/` locally and do not
commit it — the artifact stamp will not match, so `getWasm()` rejects; that is expected.

### Manual (build.sh)

`build.sh` is a thin wrapper around `CMakeLists.txt` — **all compile/link flags live in CMake**.
Do not duplicate flags in the shell script.

```bash
cd emscripten

# release — the shipped pair, into public/
./build.sh

# debug — output goes to emscripten/build-debug/out/, never public/
./build.sh --debug
```

### Compile contract (#454)

| Flag | Why |
|------|-----|
| `ENVIRONMENT='web,worker'` (Release; Debug adds `node`) | The sim worker loads the same glue (`src/sim/workerWasm.ts`, #455); the Rapier worker no longer does (Phase B — its raft force comes from the sim worker). `smoke_test.mjs` fails if the glue hard-codes the worker flag. |
| IEEE FP: `-ffp-contract=off -fno-math-errno`, no `-ffast-math` | The shipped binary computes the host build's numbers bit for bit (`native_digest.h`; see *One set of numbers* below). Fast-math's reassociation changed SWE and routing bits, and its finite-math-only folded the `chores.cpp` / sentinel `std::isfinite` guards to `true` (`gpuChores/watershedHost.integration.test.ts` still drives them). |
| `-flto` (compile + link) | Cross-TU inlining across the five compute TUs and `bindings.cpp`. |
| `--closure 1` | Minifies the glue (~5 KB with the C ABI). `_ws_*`, `HEAP*`, `createWatershedNative` are exports and survive. |
| `INCOMING_MODULE_JS_API=wasmBinary,locateFile` | The options `wasmLoader.ts` passes. Named explicitly: emcc 4.x+ dropped `wasmBinary` from the default, and a glue that ignores it fetches the wasm a second time. |
| no `--bind` | The plain C ABI (#467). No Embind invokers, no `new Function`, no RTTI. |
| `-s FILESYSTEM=0`, `-s MALLOC=emmalloc` | No file I/O; a handful of long-lived blocks, so the small allocator wins on size. |

`--debug` builds into `emscripten/build-debug/out/` and never writes `public/` or the
artifact stamp: the release pair is the only thing that ships.

### One set of numbers

Replays and ghosts (#505) re-run the sim and compare, so every backend has to compute the same
river. The contract, and how each part is held:

| Pair | Budget | Gate |
|------|--------|------|
| shipped WASM vs host build (SWE, routing) | **0 ulp** (bit for bit) | `emscripten/native_digest.h`: FNV-1a over every output float's bits for one scenario per kernel. `host_smoke.cpp` checks the host build (gcc, clang and the ASan build all agree); `nativeDigest.integration.test.ts` replays the same calls through the committed pair in `pnpm test`, and against CI's pinned rebuild in `pnpm test:wasm`. |
| terrain: sim worker vs main thread | **0 ulp** (one TypeScript module since ABI 16) | `terrainParity.test.ts` (`pnpm test:wasm`): a worker `BUILD_TILE` equals the main-thread build, every float and index. Before the C++ tile was retired, the TS tile was measured bit-identical to it on the fixtures and 200 random tiles (V8's `Math.sin` / `Math.pow` and musl are both fdlibm). Another JS engine's libm may differ by ≤ 1 ulp per call in float64, which rounds away in the float plane except at a `floor()` (the wall-shell shelf): a browser could build a slightly different wall than Node, but both threads of one session always build the same canyon. |
| WGSL SWE twin (`swe.wgsl`) vs WASM | **1e-5 absolute** per field after each scenario | `pnpm test:wgsl`. WGSL only guarantees `+ − ×` correctly rounded (division is 2.5 ulp, `sqrt` is derived), so it cannot be bitwise. Measured on SwiftShader: 25 of 29 scenarios bit-identical, worst 9.5e-7 (hull samples, ~8 ulp at unit scale). |
| TS water-force fallback vs WASM | 1e-3 relative (`waterForceParity.test.ts`) | Gameplay fallback only, never replayed against the WASM. |

Release dropped `-ffast-math` for this. Measured on the dev box (`pnpm profile:swe`, Node,
median of five 3000-step medians): 128×80 0.141 → 0.138 ms, 48×32 0.0214 → 0.0212 ms, 32×24
0.0112 → 0.0115 ms — inside run-to-run noise, since the SWE kernels are hand-vectorised in
`simdf32.h`. (The C++ terrain tile, double-precision `sin` / `pow` and not vectorised, was the
one kernel it cost: a 40×96 tile 0.35 → 0.45 ms on the sim worker. The tile is TypeScript-only
since ABI 16 — see *Terrain tiles*.)

### Host (clangd / smoke, no Emscripten)

Compute TUs (`forces.cpp`, `swe.cpp`, `chores.cpp`, `particles.cpp`, `routing.cpp`) compile with a plain host compiler (C++20) — with `-fno-exceptions -fno-rtti` like the wasm (#575), so the host smoke, sanitizers and fuzzers test the dialect that ships. `bindings.cpp` is WASM-only — never `#include <emscripten/emscripten.h>` from compute TUs. Every CMake build first runs `gen-abi --check` (target `abi_check`; needs `node`, skipped with a warning without it).

```bash
cmake -S emscripten -B emscripten/build-host
cmake --build emscripten/build-host
./emscripten/build-host/watershed_host_smoke
# or: pnpm test:native
```

Both CMake configures set `CMAKE_EXPORT_COMPILE_COMMANDS ON`:

| Configure | Database | Used by |
|-----------|----------|---------|
| Host (`emscripten/build-host`) | `emscripten/build-host/compile_commands.json` | host smoke and `pnpm lint:native`; fallback copy beside sources when no symlink exists |
| WASM (`emscripten/build`) | `emscripten/build/compile_commands.json` (`em++`) | `pnpm native:compdb` links the database beside sources |

After clone, run `bash scripts/emsdk-pinned.sh`, then `pnpm native:compdb` for the
shipping WASM database. This uses `build.sh --compdb`: the same pinned emcc selection,
`emcmake`, Release configuration and `WATERSHED_OUTPUT_DIR=public` as `pnpm build:wasm`,
with all flags owned by `CMakeLists.txt`. It resets `emscripten/build/`, configures only
(no compile/link, no changes to the shipped pair or stamp), then links
`emscripten/compile_commands.json` → `build/compile_commands.json`. Debug and mismatched
emcc are rejected, even with `WATERSHED_ALLOW_EMCC_MISMATCH=1`.

`pnpm test:native` and `pnpm lint:native` still configure the independent host tree.
Its `sync_compile_commands` target refreshes a fallback copy beside sources only when
that path is not a symlink; neither an ALL build nor the explicit lint target can
overwrite the WASM database, including when the symlink is dangling. Do not commit
generated databases or symlink them to the repo root.

All `emscripten/build*/` directories and the database beside sources are ignored.
`pnpm typecheck:native` fails (it never deletes anything) when `emscripten/build/` was configured
by another emcc than `EMCC_VERSION` (`build.sh` stamps `build/.emcc-version`) or its database
differs from what `CMakeLists.txt` asks for in Release — `-std=c++20`, `-ffp-contract=off`,
`-msimd128`, `-O3`, no `-ffast-math` (`scripts/native-compdb.mjs --verify`; `pnpm native:compdb`
runs it after configuring). The fix is printed: `rm -rf emscripten/build* && bash scripts/emsdk-pinned.sh && pnpm native:compdb`.
Plain `pnpm typecheck` still only warns, through `scripts/check-tracked-junk.mjs`, about
untracked/ignored build directories whose directory mtime predates the latest git
commit changing `EMCC_VERSION`. The reference is the commit timestamp, not the pin
file's checkout mtime; unavailable git history, including a last-change result at
the shallow boundary, simply skips this advisory.

The repo-root `.clangd` selects `emscripten/build` for shipping TUs and headers.
Warnings, SIMD and optimisation come from the actual Release database, not synthetic
WASM flags over host commands. Only target and the repo-local pinned sysroot are
explicitly added: the `em++` wrapper injects these implicitly, which clangd cannot
assume without driver discovery. They are not in the committed `.clangd`: `pnpm native:compdb`
writes them into the ignored `emscripten/.clangd` from the emsdk that configured the database
(`$EMSDK`, else `em-config CACHE`), so a pin in `WATERSHED_EMSDK_DIR` or a system emsdk works unchanged. This gives the editor the shipping SIMD branch,
wasm32's 32-bit `size_t`, and the actual Release flags.
Host-only sources (`host_smoke.cpp`, `*_fuzz.cpp`, `fuzz_input.h`, `*_goldens.h`,
`native_digest.h`) select `emscripten/build-host` instead. The pinned emsdk must be
available for the WASM database and its C++ headers. The editor sysroot is the one under
the emsdk `scripts/emsdk-pinned.sh` installed (default `./emsdk`). Host smoke pins buoyancy, one `calculateWaterForce` fixture,
and a 32×24 SWE step (CFL clamp + damping + bump golden).

### Warnings (#559 B)

One list, `WATERSHED_WARNINGS` in `CMakeLists.txt`, on every native target of both
branches: `watershed_compute`, `watershed_native` (`bindings.cpp`), `watershed_host_smoke`
and the fuzz targets.

```
-Wall -Wextra -Wpedantic -Wshadow -Wdouble-promotion -Wimplicit-float-conversion
-Wimplicit-int-conversion -Wsign-conversion -Wshorten-64-to-32 -Wcast-align
-Wnull-dereference -Werror
```

- **`-Werror` on host and wasm32 alike.** The wasm32 build is the one that ships and the one
  where `size_t` is 32-bit, so it is held to at least the host's bar. Release and Debug
  (`pnpm build:wasm`, `pnpm build:wasm:debug`) and the host smoke on clang and GCC all build
  with zero warnings.
- **GCC.** CI's host smoke (`pnpm test:native`) uses the runner's default `c++`, which is
  GCC: it has no `-Wimplicit-float-conversion` / `-Wimplicit-int-conversion` /
  `-Wshorten-64-to-32`, so on a non-Clang compiler those three are swapped for
  `-Wconversion` (their union there). emcc is clang and gets the list as written.
- **Index types.** Grid and SoA loops index spans with `std::size_t`; an `int` from the C ABI
  (an extent, a count) is converted once, after validation. Where a signed index is
  genuinely needed (the scroll shift, an event's clamped bounding box), it is cast at the
  index with a comment saying why it is in range. None of this moved a bit: the goldens,
  `native_digest.h` and the shipped pair were unchanged by the cleanup (only the symbol
  map's demangled signatures changed). One splash loop keeps an `int` bound because the
  unsigned compare is a different instruction (`particles.cpp`).
- **`-Wdouble-promotion` / `-Wimplicit-float-conversion`** guard *One set of numbers*: a
  float -> double -> float round trip in a kernel changes bits without a sound. Every
  promotion left is an explicit `static_cast<double>`, all of them in the test harnesses
  (`printf` arguments, volume sums); no kernel had one.

Refresh the host lint database with:
`cmake --build emscripten/build-host --target sync_compile_commands` re-runs the configure
when `CMakeLists.txt` changed (so `emscripten/build-host/compile_commands.json` carries the
list) and refreshes its fallback `emscripten/compile_commands.json` copy only when
there is no WASM symlink (`pnpm test:native` and `pnpm lint:native` do it too).
`pnpm native:compdb` refreshes the shipping Release database instead.

### Linear memory budget

| Flag | Value | Rationale |
|------|-------|-----------|
| `INITIAL_MEMORY` | 16 MiB | The whole heap. Live data is ~1 MB at most: the largest SWE budget (128×80 × 4 planes, 160 KiB) and its solver / scroll scratch (~0.5 MB, sized up front by `reserveShallowWaterScratch`, ABI 11), particle SoAs (36 B per particle), the routing chain and chore scratch, plus 64 KiB of stack — 16 MiB is >10× that. `smoke_test.mjs` asserts the heap byte length is unchanged across step / inflow step / scroll at 128×80. |
| `ALLOW_MEMORY_GROWTH` | **0** | The heap never grows, so its `ArrayBuffer` is never replaced and a typed view made at bind or allocation time stays valid for the module's life. Growth was the only cause of the detached-view bug class (#415): every view made before a growth silently went to `byteLength === 0`, and eight modules rebound theirs on every read. `bindNativeModule` binds `HEAPF32` / `HEAP32` / `HEAPU8` once; `heapF32(mod, ptr, count)` makes a view and takes no previous one. `scripts/check-fixed-heap.mjs` (`pnpm typecheck`) fails on growth flags in `CMakeLists.txt` or rebinding idioms in `src/`. |
| `ABORTING_MALLOC` | 0 | Without growth emcc defaults this to 1 (a failed `malloc` aborts the module). 0 keeps `malloc` returning NULL, so running out is the bound `allocateGrid`'s `WasmHeapExhaustedError`, which `nativeOwner.ts` classifies for the HUD. `wasmSentinels.test.ts` allocates past the heap through the committed binary and checks the error, an unchanged `HEAPF32.buffer`, and a working module after. |

Release builds use `-s ASSERTIONS=0` for size; Debug builds enable `ASSERTIONS=2` and `SAFE_HEAP=1`.
### Loading: once, hashed once (#467)

`wasmLoader.ts` is the only place the glue is instantiated — `getWasm()` on the main thread
(`?simWorker=0`, dev tools) and `getWorkerWasm()` in the sim worker both call
`loadWatershedNative()`:

1. `import(glue)` and `fetch(wasm)` in parallel — each file is requested **once** per session.
   Since #554 B.4 the wasm fetch is usually already done: `index.html` preloads the stamped
   URL (`<link rel="preload" as="fetch" crossorigin>`, `nativeWasmPreloadPlugin` in
   `vite.config.ts`), the entry consumes that preload with one main-thread fetch
   (`startNativeWasmPrefetch`, `src/index.tsx`), and the first owner takes the bytes
   (`takeNativeWasmBytes`) — the sim worker gets them **transferred** in `INIT.wasmBytes`, a
   main-thread owner reads them in place — and passes them as `wasmBytes`, so step 1 skips
   its fetch. The request now starts with the HTML (parser-initiated, ~70 ms into a local
   boot) instead of after the worker boots (~1.7 s). No prefetch, a failed one, or one that
   misses the deadline hands over `null` and the owner fetches by URL as before; a retry
   always fetches by URL. visual-smoke's native-once gate fails a second request
   (`fail-refetch`) and a script-initiated one (`fail-late-request`).
2. `sha256(wasm bytes)[:16]` must equal `WASM_BINARY_SHA`, and the glue's own
   `WATERSHED_WASM_SHA` export (appended by `build.sh`) must name the same wasm. Either
   mismatch rejects with `WasmProvenanceMismatchError` before anything is instantiated.
3. The same bytes go to the factory as `wasmBinary`, so the bytes hashed are the bytes that run.
4. `ws_getVersion()` must equal `WASM_ABI_VERSION` (**19**) exactly — there is no floor
   since #533 — then `bindNativeModule()` binds every `WASM_ABI` entry; a missing export
   is a `WasmAbiMismatchError`, not a later crash.

The whole sequence is bounded by an 8 s deadline (`WASM_INIT_TIMEOUT_MS`, `?wasmInitTimeout=`).
The deadline aborts the wasm fetch if it is still in flight, and a timeout or a network
failure is retried once (`loadWatershedNativeWithRetry`, #502 C); a provenance / ABI
mismatch or a trap is deterministic and goes straight to the fallback. The sim worker gets
the page's resolved deadline in its INIT message — the worker is created with no query
string, so it cannot read `?wasmInitTimeout=` itself — and the proxy's handshake allows
two deadlines plus slack for the retry.
Any failure rejects `getWasm()` / resolves the worker's loader to `null`, the GameHUD
`wasm-init-banner` fires, and the TypeScript water-force fallback remains the gameplay path.
`WASM_ARTIFACT_STAMP` (`sha256(glue || wasm)[:16]`) stays the pair's identity for the
cache-busting `?v=` query, `BUILD_ID`, and `scripts/check-build-manifest.mjs`.

The glue is imported by URL, never evaluated from a string or blob, so the module needs only
`script-src 'self' 'wasm-unsafe-eval'`. `public/.htaccess` sends that policy as
**Report-Only** until #485 removes the runtime ajv compiler, which still needs `new Function`.

### Untrusted-input sentinels (#467, #502)

Every pointer and extent arrives from JavaScript. In wasm, address 0 is **writable**, so a
null out-pointer is silent corruption of low memory, not a crash (SAFE_HEAP is Debug only).
Every `ws_*` entry point therefore returns early on bad input; `std::span` views
(`heapSpan` / `heapPlane` in `common.h`, the only pointer → view path) carry the bounds so
`-D_GLIBCXX_ASSERTIONS` checks indexing in the sanitizer and fuzz builds. The solver's own
scratch is grow-only, so its views are cut to the grid being stepped (`.first(N)`, a row's
`subspan(row, width)`, the ghost and face rows `.first(width)`; #575): after a larger grid has
been stepped, an overrun on a smaller one is a hardening / assertion trap instead of a silent
read of the larger grid's leftovers. The bounds moved no bit (`native_digest.h`).

| TU | Rejected (no write) | Sentinel |
|----|---------------------|----------|
| `swe.cpp` | null `h`/`u`/`w`; `width`/`height` ≤ 0 or > `SWE_MAX_GRID_EXTENT` (4096); step: `dt`/`g`/`dx`/`H` not finite and > 0 (+inf `dt` included since ABI 17); event: non-finite placement, `strength` or `dt`; event radius / strength / dt past `SWE_EVENT_MAX_*` (80 m, 200, 1 s; ABI 18) | step → 0 s integrated; event / scroll → `WS_REJECTED` (past the maxima: `WS_BAD_ARG`); a non-finite edge stage or scroll inflow is rest (0), a non-finite η/u/w is read as 0 by the lift; `allocateGrid(≤ 0)` and `allocateGrid(> WS_MAX_ELEMENTS)` → 0 |
| `chores.cpp` | null src / out; count < 0 or > `WS_MAX_ELEMENTS` (4096²); src/blur extents ≤ 0 or > 4096; destination extent > 4096; `packSurfaceField`: a bad extent, a null plane, non-finite `H`, `dx` not finite and > 0 | `WS_REJECTED`. Count 0 is a valid empty grid (zeros / an all-zero histogram); a non-positive *destination* extent of `downsampleF32` is 1 (the `cpuMath.ts` contract) |
| `forces.cpp` | null buffers; count ≤ 0 or > `WATER_FORCE_MAX_SAMPLES` (65536); a non-finite config scalar (ABI 18) | `WS_REJECTED`; a row with a non-finite input or result is zeros, flagged, and the call returns `WS_PARTIAL` (ABI 18) |
| `routing.cpp` | null planes; `nSeg` ≤ 0 or > `ROUTING_MAX_SEGMENTS` (65536); `dt` < `ROUTING_MIN_DT` (1 µs), NaN or inf | `WS_REJECTED`; a non-finite head discharge, length or width takes its floor (`atLeast`: 0, 1 mm, 0.5 m); `routedEdgeState` → `{0, 0}` on non-finite / non-positive input |
| `particles.cpp` | null base (or, for the waterfall, a null `seedOut`); capacity ≤ 0 or > `PARTICLE_MAX_CAPACITY` (2²⁰); `dt` ≤ 0 or non-finite; any non-finite shape / gravity / damping scalar | alloc → 0; everything else `WS_REJECTED` (since ABI 18 the waterfall exports return a status and write the seed through `seedOut`; before, a rejection returned the input seed, which read like success) |

Scalar guards are written `!(x > 0)` or go through `std::isfinite`: `x <= 0` is false for NaN,
and `std::max(x, lo)` returns its first operand when that is NaN, so a NaN `dt` used to reach
the CFL clamp and write NaN into every cell for the session, and a NaN head discharge did the
same to the routed chain. `sweSim.ts` / `WgslSweSim.ts` also skip the solver for a non-finite
`dt`, and `riverRouter.ts` advances nothing on one.

**Statuses (ABI 17, #533; ABI 18, #575).** Every export that can refuse its arguments says so:
an int `WS_OK` (1) / `WS_REJECTED` (0) / `WS_PARTIAL` (2) / `WS_BAD_ARG` (3) (declared in
`abi.def`, generated into `abi_generated.h` and `wasmAbi.generated.ts`) from
`computeWaterForcesBatch`, `applySWEEvent`, `scrollShallowWater`, `routeReach` /
`routeReachLateral` / `routeReachSteady` / `routeReachTravelTime`, the five chores,
`packSurfaceField`, the three particle steps; the two SWE steps return the time integrated
instead (0 = rejected). Every status-returning function is `[[nodiscard]]`, so ignoring one is
a compile error (the harnesses assert theirs: `requireOk` / `requireRejected` in
`host_smoke.cpp`). Before ABI 17 a rejected call
was a silent no-op and the caller read its output buffer as if fresh. A rejected call writes
nothing; the TS caller warns once per export in dev (`warnRejected`, `wasmAbi.ts`) and never
reads the untouched buffer as fresh: the SWE field and the packed flow plane keep their last
good state, and the force batch zeroes the rejected samples rather than hand back the previous
call's forces.

`host_smoke.cpp` asserts each row on the host (ASan in `test:native:sanitize`);
`src/systems/water/wasmSentinels.test.ts` asserts it through the committed wasm — a canary
plane and the first KiB of the heap must be unchanged — in plain `pnpm test`.

Both allocators size their block with `allocBytes<size_t>()` (`common.h`): the count is capped
at `WS_MAX_ELEMENTS` and multiplied with `__builtin_mul_overflow` before `calloc` sees a byte
count. emmalloc's `calloc` multiplies in wasm32's 32-bit `size_t` with no overflow check, so
`allocateGrid(2³⁰)` used to wrap to a zero-byte block that came back as success. The host
ASan / fuzz builds are LP64 with glibc, whose `calloc` does check, so `host_smoke.cpp` checks
`allocBytes<uint32_t>` (the wasm32 width) directly and `wasmSentinels.test.ts` asserts
`allocateGrid(2 ** 30)` throws through the committed binary.

On the TS side, the bound `allocateGrid(count > 0)` throws `WasmHeapExhaustedError`
(`"heap exhausted"`, banner-classified by `nativeOwner.ts`) instead of handing 0 to a writer,
`allocateGrids(wasm, counts)` allocates several blocks all or nothing (a throw frees the ones
already made; the SWE grid, force batches and router use it), and in dev builds
`bindNativeModule` rejects an export whose `fn.length` disagrees with the
`WASM_ABI` arity (the release glue wraps each export with its exact C arity).

### Traps and the symbol map (#502)

A release binary ships no name section, so a trap reads `wasm-function[57]:0x1a2b`. The link
passes `--emit-symbol-map`; `build.sh` moves the shipped pair's map out of `public/` to
`emscripten/watershed_native.symbols` (committed with the pair — rebuilt, it is reproduced
byte for byte like the pair), and Vite copies it into `build-sourcemaps/` as
`watershed_native.<stamp>.symbols` next to the JS maps (#465 B).

```bash
node scripts/wasm-symbolicate.mjs '<stack from a field report>'   # rewrites wasm-function[N]
node scripts/wasm-symbolicate.mjs 30                              # → ws_stepShallowWater
```

At runtime `wasmTrap.ts` names the innermost wasm frame (symbol map, else the engine's own
name, else the index). A trap inside a sim-worker command is reported as
`watershed_native wasm trap in <fn>`, and the HUD native-status row shows `TRAP <fn>`.
The Debug build adds `ws_trapTest()` (a `__builtin_trap()`, `WATERSHED_TRAP_TEST`; never in
the shipped pair, the table or the version). With a Debug pair in `public/` (not committed),
`?wasmTrapTest=1` calls it right after bind; `wasmTrap.test.ts` runs that path against
`emscripten/build-debug/out/` whenever `pnpm build:wasm:debug` has been run.

### Flags (#502 B)

| Variant | Flags |
|---------|-------|
| Release | `-s STACK_SIZE=64KB` (the emcc 3.1.56 default, named), `-s STRICT=1` (+ `--no-entry`: STRICT stops assuming a `main`), `--emit-symbol-map` |
| Debug | `-s STACK_SIZE=256KB -s STACK_OVERFLOW_CHECK=2`, `-fno-exceptions -fno-rtti` at compile as in Release, `--emit-symbol-map`, `ENVIRONMENT='web,worker,node'` (so vitest can load it), `WATERSHED_TRAP_TEST`, libc++ hardening (`_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_EXTENSIVE`: every `std::span` / `std::vector` index and subspan checked; until emcc 3.1.56 / libc++ 17 this was `_LIBCPP_ENABLE_DEBUG_MODE=1`, switched with the 4.0.23 pin, #554 C) |
| Both | `-s DYNAMIC_EXECUTION=0` (the glue may not `eval` / `new Function`: the CSP claim, enforced at link), `-s SUPPORT_LONGJMP=0`. Both are byte-for-byte no-ops on today's pair; they turn a future need for either into a link error. (`SUPPORT_ERRNO` was deprecated and a no-op from 3.1.56; it is not passed.) |

CI's `wasm-debug` job builds the Debug pair aside and runs `smoke_test.mjs`, `pnpm test:wasm`,
`pnpm test:wasm:parity`, `wasmSentinels.test.ts` and `wasmTrap.test.ts` against it, with
`WATERSHED_NATIVE_DIR=emscripten/build-debug/out` (read by `src/testing/nativeFromDisk.ts` and
`smoke_test.mjs`; default `public/`). That is bounds checking in real wasm32 — 32-bit `size_t`,
SAFE_HEAP on every load and store — which the LP64 host sanitizer builds cannot give. Locally:
`pnpm build:wasm:debug && WATERSHED_NATIVE_DIR=emscripten/build-debug/out pnpm test:wasm`.

The SWE solver scratch (`swe.cpp` `Scratch`) only grows, so a session stepping two grids of
different sizes no longer reallocates on every alternation.

### Fuzzing (#467, #502)

`pnpm test:native:fuzz` (`scripts/native-fuzz.sh`) builds and runs four libFuzzer targets
under ASan + UBSan, `FUZZ_SECONDS` (60) each: `swe`, `chores`, `forces` (forces +
particles) and `routing`. They feed any float bit pattern and out-of-range or
null arguments, and check that rejected calls write nothing. Scalars are also drawn from
`fuzz::Input::special()` (NaN, ±inf, denormals, ±0) one time in four; with only those and
physical values, the SWE field, the routed chain and the particle SoA must stay finite.
`FUZZ_TARGETS="chores routing"`
runs a subset. Needs clang with compiler-rt (`libclang-rt-18-dev` on Ubuntu).

**Finite or refused, checked (#575).** `forces_fuzz.cpp` has the finiteness oracle the other
three targets had: whatever bit pattern the 8 inputs and the config hold, a `WS_OK` /
`WS_PARTIAL` batch is finite, every refused row is zeros and flagged, every other row is
bit-identical to `calculateWaterForce`, and a rejected call writes nothing. `swe_fuzz.cpp` draws
huge-but-finite event scalars (radius, strength, placement up to ±3e38) and fails on a `WS_OK`
past `SWE_EVENT_MAX_*`; the particle half checks the waterfall statuses and that a refusal leaves
the seed alone.

**A corpus that grows (#575).** Each target's corpus lives in
`emscripten/build-fuzz/corpus/<target>`; CI (`native-sanitizers`) restores that directory from
an `actions/cache` keyed by ISO week (the newest run of the week, else the newest of any week)
and saves it after the run, so a run starts where the last one finished rather than from
nothing. `native-fuzz.sh` also passes the committed seeds in `emscripten/fuzz-seeds/<target>`
(one per finite-or-refused case, written by `scripts/fuzz-seeds.mjs`, `--check`ed in
`pnpm typecheck`) read-only, then minimises the corpus with `-merge=1` before it is saved. Its
summary prints, per target, the inputs restored and the edges covered at start and at the end:
measured locally at 10 s, `forces` went 148 → 361 edges from cold and started at 361 warm.

`pnpm lint:native` runs `clang-format --dry-run --Werror` (`emscripten/.clang-format`; the
generated `abi_generated.h` is gen-abi's) and clang-tidy over every TU, `bindings.cpp` and the
fuzz targets included (a host fallback for `EMSCRIPTEN_KEEPALIVE` keeps `bindings.cpp`
parseable without the Emscripten sysroot). Formatting the tree was whitespace only: the
formatted HEAD rebuilds to the same wasm bytes.
`pnpm format:native` applies the same style in place (`CLANG_FORMAT=clang-format-18` to match CI);
run it before pushing a native change.

---

## API reference

Every function below is a `ws_<name>` C export, declared once in
[`emscripten/abi.def`](emscripten/abi.def) (#575): its parameters with their kinds (and so
their units), its return, and the header of the implementation it forwards to.
`node scripts/gen-abi.mjs` (`pnpm gen:abi`) generates the rest from it — the `extern "C"`
wrappers and constants in `emscripten/abi_generated.h`, the branded TS interface, the
`WASM_ABI` arity table and the mirrored constants in `src/systems/water/wasmAbi.generated.ts`,
and the table below. `gen-abi --check` runs in `pnpm typecheck` and as a step of every CMake
build (target `abi_check`): it fails when a generated file drifted, or when an
implementation's prototype in its header does not take abi.def's parameters with the same C
types, names and order. TS parameters are branded by kind (`wasmUnits.ts`: `Ptr<F32>`,
`Seconds`, `Metres`, `Cells`, …): the brands are erased and a plain `number` still passes, but
passing `Seconds` where a `Metres` is declared is a `tsc` error, so a swap between two branded
locals fails at the call site.

`bindNativeModule()` binds the table onto `WatershedNativeModule`: scalar exports are the raw
functions themselves; the out-pointer results are read back from a scratch block the binding
reserves once. `wasmLoader.test.ts` asserts the glue exposes exactly the table's exports with
the declared arities, and `node scripts/wasm-exports.mjs public <other-dir>` diffs two builds'
export lists.

<!-- gen-abi:begin (scripts/gen-abi.mjs from emscripten/abi.def; do not edit) -->

ABI **19**: 27 exports.

| Export | Parameters (kind) | Returns | Implementation |
|---|---|---|---|
| `ws_getVersion` | — | I32 | — |
| `ws_computeWaterForcesBatch` | inputPtr: PtrF32, outputPtr: PtrF32, refusedPtr: PtrF32, sampleCount: Count, flowSpeed: MetresPerSecond, waterLevel: Metres, raftMass: Kilograms, raftVolume: CubicMetres, dragCoefficient: F32, frontalArea: SquareMetres, sideArea: SquareMetres, timeSeconds: Seconds, turbulenceStrength: F32, turbulenceFrequency: PerSecond | Status | `forces.h` |
| `ws_stepShallowWater` | hPtr: PtrF32, uPtr: PtrF32, wPtr: PtrF32, bPtr: PtrF32, width: Cells, height: Cells, dt: Seconds, g: MetresPerSecondSquared, dx: Metres, H: Metres | Seconds | `swe.h` |
| `ws_stepShallowWaterInflow` | hPtr: PtrF32, uPtr: PtrF32, wPtr: PtrF32, bPtr: PtrF32, width: Cells, height: Cells, dt: Seconds, g: MetresPerSecondSquared, dx: Metres, H: Metres, edgeEta: Metres | Seconds | `swe.h` |
| `ws_stepShallowWaterTidal` | hPtr: PtrF32, uPtr: PtrF32, wPtr: PtrF32, bPtr: PtrF32, width: Cells, height: Cells, dt: Seconds, g: MetresPerSecondSquared, dx: Metres, H: Metres, edgeEta: Metres, downEta: Metres | Seconds | `swe.h` |
| `ws_applySWEEvent` | hPtr: PtrF32, uPtr: PtrF32, wPtr: PtrF32, bPtr: PtrF32, width: Cells, height: Cells, dx: Metres, originX: Metres, originZ: Metres, H: Metres, kind: Index, cx: Metres, cz: Metres, radius: Metres, strength: F32, dt: Seconds | Status | `swe.h` |
| `ws_scrollShallowWater` | hPtr: PtrF32, uPtr: PtrF32, wPtr: PtrF32, bPtr: PtrF32, width: Cells, height: Cells, shiftX: Cells, shiftZ: Cells, inflowEta: Metres, inflowU: MetresPerSecond, inflowW: MetresPerSecond | Status | `swe.h` |
| `ws_reserveShallowWaterScratch` | width: Cells, height: Cells | void | `swe.h` |
| `ws_allocateGrid` | count: Count | PtrF32 | `swe.h` |
| `ws_freeGrid` | ptr: PtrF32 | void | `swe.h` |
| `ws_routeReach` | lengthsPtr: PtrF32, slopesPtr: PtrF32, widthsPtr: PtrF32, nSeg: Count, inflowQ: CubicMetresPerSecond, dt: Seconds, storagePtr: PtrF32, outflowPtr: PtrF32 | Status | `routing.h` |
| `ws_routeReachLateral` | lengthsPtr: PtrF32, slopesPtr: PtrF32, widthsPtr: PtrF32, nSeg: Count, inflowQ: CubicMetresPerSecond, lateralPtr: PtrF32, dt: Seconds, storagePtr: PtrF32, outflowPtr: PtrF32 | Status | `routing.h` |
| `ws_routeReachSteady` | lengthsPtr: PtrF32, slopesPtr: PtrF32, widthsPtr: PtrF32, nSeg: Count, Q: CubicMetresPerSecond, storagePtr: PtrF32, outflowPtr: PtrF32 | Status | `routing.h` |
| `ws_routeReachTravelTime` | lengthsPtr: PtrF32, slopesPtr: PtrF32, widthsPtr: PtrF32, nSeg: Count, Q: CubicMetresPerSecond, lagPtr: PtrF32 | Status | `routing.h` |
| `ws_routedEdgeState` | Q: CubicMetresPerSecond, Qref: CubicMetresPerSecond, H: Metres, g: MetresPerSecondSquared | void (writes `RoutedEdge`) | `routing.h` |
| `ws_routingDownstreamStage` | hourOfDay: F32, amplitude: Metres, periodHours: F32, phaseHour: F32 | Metres | `routing.h` |
| `ws_reduceF32Grid` | src: PtrF32, count: Count, out3: PtrF32 | Status | `chores.h` |
| `ws_histogramF32` | src: PtrF32, count: Count, rangeMin: F32, rangeMax: F32, binsPtr: PtrU32 | Status | `chores.h` |
| `ws_lumaHistogramU8` | rgba: PtrU8, pixelCount: Count, binsPtr: PtrU32 | Status | `chores.h` |
| `ws_downsampleF32` | src: PtrF32, srcW: Cells, srcH: Cells, dst: PtrF32, dstW: Cells, dstH: Cells | Status | `chores.h` |
| `ws_blurSeparableF32` | src: PtrF32, dst: PtrF32, width: Cells, height: Cells | Status | `chores.h` |
| `ws_packSurfaceField` | hPtr: PtrF32, uPtr: PtrF32, wPtr: PtrF32, bPtr: PtrF32, width: Cells, height: Cells, H: Metres, dx: Metres, outRgba: PtrF32 | Status | `chores.h` |
| `ws_allocateParticleSoA` | capacity: Count | PtrSoA | `particles.h` |
| `ws_freeParticleSoA` | ptr: PtrSoA | void | `particles.h` |
| `ws_initWaterfallParticles` | base: PtrSoA, capacity: Count, active: Count, width: Metres, height: Metres, depthZ: Metres, fanSpreadRad: Radians, seed: U32, seedOut: OutU32 | Status | `particles.h` |
| `ws_stepWaterfallParticles` | base: PtrSoA, capacity: Count, active: Count, dt: Seconds, width: Metres, height: Metres, depthZ: Metres, seed: U32, seedOut: OutU32 | Status | `particles.h` |
| `ws_stepSplashParticles` | base: PtrSoA, capacity: Count, count: Count, dt: Seconds, gravityY: MetresPerSecondSquared, damp: F32 | Status | `particles.h` |

<!-- gen-abi:end -->

### `getVersion(): number`

Returns the module ABI version integer. The loader requires it to equal
`WASM_ABI_VERSION` (**19**) exactly. Bump `WS_ABI_VERSION` in `abi.def` and run
`pnpm gen:abi` whenever the exported surface, an export's contract or a batch stride
changes; the C++ and TS numbers are both generated from that one line, and
`wasmAbi.generated.test.ts` fails `pnpm test` when this file states another version.

| Version | Change |
|---------|--------|
| 1 | Initial buoyancy / drag / flow surface |
| 2 | Batched `computeWaterForcesBatch` + SWE grid helpers |
| 3 | Split into `forces.cpp` / `swe.cpp` / `bindings.cpp` (no signature changes) |
| 4 | Split shared header into `common.h` / `forces.h` / `swe.h`; Embind quarantined in `bindings.cpp`; reordered Embind `value_object` registration ahead of the functions that use them; added `static_assert` non-polymorphic guards (no signature changes) |
| 5 | Optional gpu-chores (`reduceF32Grid`, `histogramF32`, `lumaHistogramU8`, `downsampleF32`, `blurSeparableF32`). Additive. TS did not require 5; the wasm chore lane declined when exports were missing. |
| 6 | **Breaking.** Nonlinear well-balanced SWE with wetting/drying; `stepShallowWater` gained a bed pointer as its 4th argument. |
| 7 | Particle SoA (`allocateParticleSoA`, `initWaterfallParticles`, `stepWaterfallParticles`, `stepSplashParticles`). Additive; `MIN_WASM_ABI_VERSION` stays 6. |
| 8 | `applySWEEvent` hydro source terms. Additive; `MIN_WASM_ABI_VERSION` stays 6 at the time (raised to 8 later, once particle SoA + `applySWEEvent` became guaranteed exports). |
| 9 | `scrollShallowWater` — whole-cell scroll of `h`/`u`/`w`/`b` so the moving SWE window stays world-stable. Additive; `stepShallowWater` is unchanged, so `MIN_WASM_ABI_VERSION` stays 8 and the export is typed optional. |
| 10 | Channel routing (`routeReach`, `routeReachSteady`, `routeReachTravelTime`, `routedEdgeState`) and `stepShallowWaterInflow`, the step whose upstream edge takes the routed stage. Additive; `MIN_WASM_ABI_VERSION` stays 8 and the exports are typed optional. |
| 11 | `reserveShallowWaterScratch(width, height)` — pre-size the solver scratch (step, upstream-edge ghosts, scroll temp) so a step never allocates mid-call. Additive; `MIN_WASM_ABI_VERSION` stays 8. Same release: glue built for `web,worker`, emmalloc, `FILESYSTEM=0`, 16 MiB heap (#454). |
| 12 | **Breaking (#467).** Plain C ABI: Embind and `--bind` are gone; every export is `extern "C" ws_<name>`. `calculateWaterForce` / `computeFlowForce` / `routedEdgeState` take a trailing out-pointer (8 / 3 / 2 floats). The duplicate `calculateBuoyancyAndDrag` C export is gone. `MIN_WASM_ABI_VERSION` moves to 12 — the binding table cannot drive an Embind binary — and every export is required (the exact stamp check already guaranteed it). |
| 13 | Terrain tiles (#487): `buildTerrainTile`, `buildWallShell`. Additive in shape, but `MIN_WASM_ABI_VERSION` moves to 13 with it — `bindNativeModule` requires every `WASM_ABI` entry, so an ABI 12 binary is rejected at bind anyway. |
| 14 | Weather on the river: `routeReachLateral` (lateral inflow per segment) and `applySWEEvent` kind 4 (surge front). Additive; `MIN_WASM_ABI_VERSION` moves to 14 for the same bind-every-entry reason. |
| 15 | **Breaking.** The single-body force exports are gone: `calculateBuoyancyAndDrag`, `calculateWaterForce`, `computeBuoyancy`, `computeDragForce`, `computeFlowForce` had no game caller left — the sim worker and the main thread both go through `computeWaterForcesBatch`, whose per-sample math is forces.cpp's `calculateWaterForce` (still the function the host smoke and the fuzzer drive). `routedEdgeState` is the one out-pointer result left. `MIN_WASM_ABI_VERSION` moves to 15. |
| 16 | **Breaking.** `buildTerrainTile` / `buildWallShell` are gone with `terrain.cpp`: the sim worker builds the tile with the same TypeScript as the main thread (`terrainTile.ts`; see *Terrain tiles*). `MIN_WASM_ABI_VERSION` moves to 16. |
| 18 | **Breaking (#575).** Finite or refused, one ABI source. Every export is declared once in `abi.def`; the C wrappers, constants, branded TS interface, `WASM_ABI` table and the export table below are generated (`scripts/gen-abi.mjs`), and `gen-abi --check` holds each implementation's header prototype to it by type, name and order. `computeWaterForcesBatch` takes a refused-row plane (3rd argument): a row with a non-finite input or result is zeros, flagged, and the call returns `WS_PARTIAL`; a non-finite config is `WS_REJECTED`. `applySWEEvent` returns `WS_BAD_ARG` for a radius / strength / dt past `SWE_EVENT_MAX_*`. `initWaterfallParticles` / `stepWaterfallParticles` return a status and write the seed through a trailing `seedOut`. |
| 19 | The tide (#624 B). `routingDownstreamStage(hourOfDay, amplitude, periodHours, phaseHour)` — the mouth's tide stage, a libm-free cosine (exactly 0 with no tide), and `stepShallowWaterTidal`, `stepShallowWaterInflow` with the downstream (row-0) edge held at that stage by a level ghost (`downstreamGhost`, swe.cpp): a high tide backs the river up and slows it, a low tide drains it. Constants `ROUTING_TIDE_MAX_AMPLITUDE` (3 m), `ROUTING_TIDE_MIN_PERIOD_HOURS` (1 h). Additive in behaviour: the other steps, the SWE and routing digests are unchanged, and a map without a tide never calls the tidal step (`kTideDigest` is new). The loader requires the exact version, as always. |
| 17 | **Breaking (#533).** One set of numbers, round two. `stepShallowWater` / `stepShallowWaterInflow` sub-cycle (≤ 4 CFL steps) and return the time integrated as a float (0 = rejected; +inf `dt` is rejected); damping is `exp(−k·dt)`. Every export that can refuse its arguments returns an int status (`WS_OK` 1 / `WS_REJECTED` 0) instead of being a silent no-op: `computeWaterForcesBatch`, `applySWEEvent`, `scrollShallowWater`, the four `routeReach*`, the five chores, `stepSplashParticles`. New: `packSurfaceField` (the SWE flow texture's bytes, `chores.cpp`). The floor is gone: the loader requires an exact version match. |

TypeScript (`wasmLoader.ts`, both owners) requires `ws_getVersion()` === `WASM_ABI_VERSION` (**19**).
Through ABI 16 it asserted a floor, `MIN_WASM_ABI_VERSION`, so additive bumps (1–5, 7–11)
could lag behind it. Since ABI 12 `bindNativeModule` requires every `WASM_ABI` entry, so a
floor below the current version only admitted binaries the bind rejected anyway — and ABI 17
changed contracts (the step's return, int statuses) without changing every arity, which a floor
cannot see. One number, checked for equality, says what the table says. Chore kernels live in
`emscripten/chores.cpp` and are **not** SWE.

> **`public/watershed_native.{js,wasm}` are committed build artifacts.** Rebuild
> both from the same pinned emcc (**4.0.23**, matching CI) via `pnpm build:wasm`
> (`build.sh` refuses any other emcc)
> and commit the pair together plus `src/systems/water/wasmArtifactStamp.ts`.
> Under Embind (ABI ≤ 11), mixing glue and wasm from different emcc versions threw at
> `__embind_register_value_object_field`. The C ABI removed that coupling — 3.1.56 and 6.x
> build the same export list — but closure still minifies the wasm's import/export names per
> build, so a glue and wasm from different builds still cannot run together. The loader
> rejects such a pair by hash before instantiating it.
>
> CI instantiates the **committed** pair with `node emscripten/smoke_test.mjs`
> (including the no-emcc job) and, after rebuild, `git diff --exit-code`s the
> pair. `getWasm()` rejects on factory/ABI failure; GameHUD banners that error
> and does **not** display the TypeScript smoke number as a health signal.
> `WaterForceSystem` still falls back to TypeScript force math so play continues
> (visual SWE off) — degraded, not broken.

### Adding a translation unit

Add the `.cpp` to `COMPUTE_SOURCES` in `CMakeLists.txt` (the source of truth;
`build.sh` wraps CMake). Declare its functions in a host-clean header
(`common.h`, or a new `<unit>.h` that includes it, and that `bindings.cpp`
includes). Declare each export in `abi.def` — kinds, return, that header — bump
`WS_ABI_VERSION`, and run `pnpm gen:abi`: the wrapper, the TS interface and
table entry and the reference table are generated. Never put compile or link
flags in a shell script.

### `computeWaterForcesBatch(inputPtr, outputPtr, refusedPtr, sampleCount, flowSpeed, waterLevel, raftMass, raftVolume, dragCoefficient, frontalArea, sideArea, timeSeconds, turbulenceStrength, turbulenceFrequency): int`

The water-force export (single-body forms removed in ABI 15). Returns `WS_OK`, or
`WS_REJECTED` with the output untouched (ABI 17; a null buffer, a bad count, a non-finite
config scalar since 18); the batch helpers then zero the rejected samples, so a stale force is
never applied as fresh. **Finite or refused (ABI 18, #575):** a row whose 8 inputs are not all
finite, or whose 8 results would not be (a finite velocity of 3e19 squares to +inf at float32),
is written as zeros — a body out of the water — flagged 1 in the optional `refusedPtr` plane (one
float per sample; 0 = no plane), and the call returns `WS_PARTIAL`. Before ABI 18 a NaN `posY`
walked through `clampf` and came out as NaN forces under `WS_OK`. `waterForceFallback.ts` applies
the same rule at float32, `simForces.ts` marks the row `FORCE_FLAG_REFUSED` and the main thread
skips it, and `forces_fuzz.cpp` checks the claim for any bit pattern. `sampleCount` bodies
share one config; each sample is 8 input floats and 8 output floats
(`WATER_FORCE_INPUT_STRIDE` / `WATER_FORCE_OUTPUT_STRIDE`):

| | Floats |
|---|---|
| input | `posX posY posZ velX velY velZ flowDirX flowDirZ` |
| output | `forceX forceY forceZ buoyancy drag flow turbulence submergedRatio` (N; ratio 0–1) |

Per sample: Archimedes buoyancy **F_b = ρ · V_displaced · g** on the submerged
fraction, relative-velocity current drag along the flow, velocity drag
**½ · ρ · \|v\|² · C_d · A**, and turbulence. Apply the result as a Rapier impulse.
`createWaterForceBatch(wasm, n)` (`WatershedWasm.ts`) owns the three blocks (`isRefused(i)` reads the flag):

```typescript
const batch = createWaterForceBatch(wasm, 1);
batch.setSample(0, { position: pos, velocity: vel, flowDirection: { x: 0, z: -1 } });
batch.compute(config);                     // NativeWaterForceConfig
const force = batch.readResult(0);         // NativeWaterForceResult
rigidBody.applyImpulse({ x: force.forceX * dt, y: force.forceY * dt, z: force.forceZ * dt }, true);
batch.dispose();
```

### `stepShallowWater(hPtr, uPtr, wPtr, bPtr, width, height, dt, g, dx, H): float`

Advances the nonlinear Shallow Water Equations one time step on a Cartesian
grid. All grid arrays must be WASM heap pointers returned by `allocateGrid()`;
`bPtr` may be `0` for a flat bed.

Conservative finite volume (HLL flux + Audusse hydrostatic reconstruction), so
the scheme is **well-balanced** — a flat free surface over an uneven bed stays at
rest instead of generating spurious current — and supports **wetting/drying**,
where a bank above the free surface is simply a dry cell.

Field conventions (part of the ABI):

| Field | Meaning |
|-------|---------|
| `h` | Free-surface **perturbation** η (m), 0 at rest — *not* an absolute depth |
| `u`, `w` | Velocity components (m/s) |
| `b` | Bed elevation above the channel floor datum (m); total depth is `H + h − b` |

`b` is filled from the canyon (#374 Phase 2): `src/systems/water/bathymetrySampler.ts`
rasterizes the live track segments' U-profile onto the player-centred grid and
`WaterForceSystem` uploads it through `grid.b` before each step, so slot canyons run a
narrow wet thalweg between dry banks while a delta stays wet across the same grid. Passing
`0` still means a flat channel, and the host golden in `host_smoke.cpp` covers the sampled
U-channel shape. Writing `grid.b` uses the existing heap view — it is **not** an ABI change.

`h` stays a perturbation because `FlowingWater` displaces vertices by it
directly. Boundaries are transmissive, so a wave reaching the edge leaves rather than
reflecting — but that only sheds waves from a *fixed* grid. The grid is a player-centred
window that moves, and `stepShallowWater` does not shift `h` / `u` / `w`; keeping the field
world-stable is `scrollShallowWater` (ABI 9, below).

**Time contract (ABI 17, #533).** The call integrates `dt` in up to four CFL sub-steps
(each `≤ 0.4 · dx / max(|v| + √(g d))`, each re-lifted from the state the previous one wrote
back) and **returns the time it integrated**: `dt` exactly unless the cap was hit, in which
case the caller carries the rest (`sweHost.ts` puts it back in its step accumulator). Before
ABI 17 the step integrated `min(dt, CFL)` and said nothing, so the caller's clocks ran ahead of
the field. 0 means rejected, nothing written: an extent outside [1, 4096], a null plane, or a
`dt` / `g` / `dx` / `H` that is not finite and > 0 — `+inf` included, which used to be
CFL-clamped. Four sub-steps cover the TS caller's 0.05 s cap down to a 0.0125 s CFL limit.

- **Damping** is `exp(−DAMPING_COEFF · dt)` per sub-step (`sweExpNeg`, `common.h`: libm-free,
  so host and wasm agree bit for bit), always in (0, 1], and N sub-steps damp like one step of
  their sum. The linear `1 − k·dt` went negative past `dt = 1/k`.
- **Non-finite state heals.** The lift reads a NaN or ±inf η, u or w as 0. Before, a NaN
  velocity lifted into `qx = d·NaN`, took the HLL branch (every comparison false) and spread two
  cells per step.
- **The bed is finite before the solver sees it (#575).** The lift does not purge `b`: a NaN bed
  cell lifted to depth `max(0, NaN) = 0` and wrote `η = 0 + NaN − H`, a NaN `h` on every step.
  The bed is written in TypeScript and published through `SweSim.commitBed()` on every backend,
  so it is repaired once there (`sweBedGuard.ts`: a non-finite cell becomes the dry bank the
  rasterizer writes, `SWE_DRY_BANK_BED`), not re-checked per cell per step; the repairs are
  counted (`sweBedRepairCount()`, and `repairedCells` in the HUD bed snapshot).
- `stepShallowWaterInflow` (ABI 10, below) has the same contract.

#### Dry fronts, measured (#575 D)

The CFL scan bounds a sub-step by `|v| + √(g d)` per cell while an HLL dry front runs at
`|v| + 2√(g d)` (`hllFlux`), so the 0.4 Courant number is an effective 0.8 there, and the update
clamps a new depth at `max(0, d)`, which would create whatever mass a face flux took below zero.
The question was whether that clamp leaks mass. `host_smoke.cpp` measures it on two closed basins
(a rim of dry bank all round, so the transmissive edges carry nothing out and every volume
change is the scheme's), 80 × 24 cells at `dx` 0.5 m, `H` 1 m, 10,000 steps each, with two
host-only probes compiled into the host library only (`WATERSHED_SWE_DIAGNOSTICS`; the wasm is
byte-identical without them): the largest depth the clamp ever added, and the film the dry pin
zeroes (a cell left with depth in (0, `SWE_DRY_DEPTH`] is written back exactly dry).

| Case | Volume drift | Dry-pin film | Largest clamp |
|------|-------------:|-------------:|--------------:|
| Dam break onto a dry bed, `dt` 1/60 s (the CFL limit, ~0.07 s, never binds) | −0.139 % (worst −0.142 %) | 0.141 % | 0 |
| Basin sloshing on a beach, `dt` 1/60 s | −0.093 % | 0.094 % | 0 |
| Dam break, `dt` 0.2 s (every sub-step at the Courant limit) | −0.036 % | 0.036 % | 0 |
| Beach, `dt` 0.2 s | −0.006 % | 0.006 % | 0 |

So: **the clamp never fires** — the hydrostatically reconstructed HLL update keeps every depth
non-negative at these Courant numbers, dry fronts included — and the CFL scan does not need
`|v| + 2c`: doubling the celerity term changed none of the numbers above (at 1/60 s the limit
never binds; at the limit there was nothing to clamp). What drift there is is **mass lost, not
created**, and all of it is the dry pin's film (drift + film < 1e-4 in every case). In the
game's regime that is 0.14 % over 10,000 steps of a dam break — just above the 0.1 % line this
investigation set — and under 0.1 % for a beach. The probe pins all three facts (no clamp, the
drift is the film, under 0.2 %) on every `pnpm test:native`. Conserving the film (keep its depth,
zero its momentum) would move `swe_goldens.h`, the digest and the WGSL twin, so it is left as a
decision, not folded into this measurement.

Use the `createSWEGrid()` helper to manage allocations:

```typescript
const wasm = await getWasm();
const grid = createSWEGrid(wasm, 32, 32, 0.5);  // 32×32 cells, 0.5 m each

// Initialise with a Gaussian splash
const cx = grid.width / 2, cz = grid.height / 2;
for (let z = 0; z < grid.height; z++)
  for (let x = 0; x < grid.width; x++) {
    const d = Math.hypot(x - cx, z - cz);
    grid.h[z * grid.width + x] = 1 + 0.4 * Math.exp(-d * d / 10);
  }

// Per-frame in useFrame:
useFrame((_, delta) => {
  const integrated = wasm.stepShallowWater(
    grid.hPtr, grid.uPtr, grid.wPtr, grid.bPtr,
    grid.width, grid.height,
    delta, 9.8, grid.dx, 1.0   // H=1 m still-water depth
  );
  // integrated < delta only past the sub-step cap; 0 = rejected (nothing written).
  // Read grid.h for mesh displacement. Feed grid.u / grid.w through
  // sampleSWEFlow into the force batch (dry cells: speed 0).
});

// On unmount:
grid.dispose();
```

### `scrollShallowWater(hPtr, uPtr, wPtr, bPtr, width, height, shiftX, shiftZ, inflowEta, inflowU, inflowW): int`  (ABI 9; status since 17)

The live grid is a player-centred **window over the world** (`sweQuality.ts`: 48×32 cells at
0.5 m on High), and its origin follows the vehicle every frame. `stepShallowWater` is
origin-blind and does not move `h` / `u` / `w`, and the bed rasterizer only rewrites `b` — so
without a scroll, η and velocity stay in their old index slots while the canyon moves
underneath them and a splash rides the camera. Transmissive boundaries do **not** fix this:
they let waves leave a *fixed* grid, not a moving one. `scrollShallowWater` is what makes the
window world-stable.

- **Sign.** `shift` is how far the *content* moves through the index frame:
  `dst[x, z] = src[x − shiftX, z − shiftZ]`, i.e. `(oldOrigin − newOrigin) / dx`. A window
  travelling downstream (−Z, gameplay-forward) has a **positive** `shiftZ`: the field slides
  toward higher rows, water leaves off the high-row (upstream) edge, and the low-row
  (downstream) edge is filled. A surviving cell keeps its world position,
  `originZ + row · dx`.
- **Leaving / entering.** Cells that leave are dropped — nothing wraps. Cells that enter take
  the inflow state `(h, u, w) = (inflowEta, inflowU, inflowW)`; pass zeros for rest. Those are
  the ABI's own fields (a perturbation and velocities), not a depth and a flux: total depth needs
  the bed, and an entering cell's bed is only known once the rasterizer has run. The bed plane
  extends its nearest surviving edge, a placeholder for the one frame before the rasterizer
  overwrites it. `bPtr == 0` leaves the bed alone.
- **Whole cells only.** `WaterForceSystem` keeps the window origin on the world's cell lattice
  (`advanceSweWindow`, `sweScroll.ts`) and moves it only once it has drifted a full cell —
  the same gate the bed refresh always used — so sub-cell motion neither scrolls nor
  re-rasterizes. |shift| ≥ the grid extent saturates: a respawn restarts the field at rest.
- **Order, every frame:** `scroll` (previous step's `h/u/w/b` into the new index frame) →
  `refreshBed()` (rewrites `b` with the world-correct floor) → disturbances → `step`.
- **Additive.** Pure data movement — bit-exact, no arithmetic. `getVersion()` is 9, but
  `stepShallowWater` was unchanged, so `MIN_WASM_ABI_VERSION` stayed **8** at the time. Since
  ABI 12 the export is required; the TypeScript twin (`scrollField`) remains the reference for
  the WGSL and sim-worker mirrors.
- **Backends.** The WGSL twin is the `scroll` entry point of `swe.wgsl` (gather into scratch,
  copy back over the field). `WgslSweSim.scroll` shifts its CPU mirror in the same call and drops
  a readback that was taken before the scroll, so readers never pair a stale-frame field with the
  new window origin. One backend per session is unchanged.
- **Pinned by:** `host_smoke.cpp` §7 (kernel semantics, lake-at-rest across scroll + bed rewrite
  on a sloped bed and a U-channel, a scrolled window tracking a fixed one), `smoke_test.mjs`
  (real binary vs a JS reference), `sweScroll.integration.test.ts` (TS against the export;
  `pnpm test:wasm`), and `pnpm test:wgsl` (WGSL vs WASM at 1e-5; the pure scroll is bit-exact).

### `applySWEEvent(hPtr, uPtr, wPtr, bPtr, width, height, dx, originX, originZ, H, kind, cx, cz, radius, strength, dt): int`  (ABI 8; status since 17)

An authored hydro event as a source term, in world XZ on the player-centred grid; it visits
only the event's bounding box. Kinds **0–4**: 0 inflow pulse (raises η), 1 vortex (lowers η
and swirls), 2 braid (raises `b`), 3 roughness (damps u, w), 4 surge (ABI 14: a stage-step
front across the whole window, `|z − cz| ≤ radius`, `cx` unused, that raises η toward
`strength` metres with the downstream speed a bore of that height carries). Returns `WS_OK`, or
`WS_REJECTED` with nothing written for a bad extent, a null plane, `dx` ≤ 0, or a non-finite
placement / strength / dt. **Finite or refused (ABI 18, #575):** a radius, strength or dt past
`SWE_EVENT_MAX_RADIUS` (80 m) / `SWE_EVENT_MAX_STRENGTH` (200) / `SWE_EVENT_MAX_DT` (1 s) returns
`WS_BAD_ARG` and writes nothing — before, a finite radius of 3e38 overflowed `r*r` and left every
cell non-finite under `WS_OK`. The maxima are the authored ranges: `level.schema.json` (so the
validator, and with it a `#river=` share link, refuses the same numbers) and `parseHydroEvents`
take the same values, pinned by `hydroEventRange.drift.test.ts`, so a shared river fails at load,
never in the solver. `swe.wgsl` twins every kind.

### `packSurfaceField(hPtr, uPtr, wPtr, bPtr, width, height, H, dx, outRgbaPtr): int`  (ABI 17, `chores.cpp`)

The bytes of the SWE flow texture (`sweFlowMap`) the water shaders sample: RGBA float32 per
cell, row-major like `h`, into `4 · width · height` floats that must not alias the inputs.

| Channel | Value |
|---|---|
| R | `u` (m/s) |
| G | `w` (m/s) |
| B | depth `max(0, (H + h) − b)` (m) |
| A | div `∂u/∂x + ∂w/∂z` (1/s): central differences, one-sided (half span) on the border, 0 on a dry cell or along an axis of extent 1 |

`bPtr` 0 is a flat bed. Returns `WS_OK`, or `WS_REJECTED` (nothing written). On
`wasm-worker` the sim worker packs it after each step and ships it as a frame plane
(`SimFrame.surface`, after η | u | w | b); on `wasm-main` it is packed on the main thread's heap;
on WebGPU `swe.wgsl`'s `pack_surface` does the same. The main thread only points the texture at
the bytes: it runs no per-cell loop (the TS packer it replaces ran every step). Every operation
is a float32 op in a fixed order, so `sweSurfaceField.drift.test.ts` pins the native bytes
against an fround-exact TypeScript statement of the stencil.

### Channel routing + the routed upstream edge  (ABI 10)

`flowForecast.ts` turns hour / snowpack / dam release into a `flowRate`. Until ABI 10 that
number only reshaped the authored segment (`applyForecastToSegmentParams`) and reached the
solver as authored `hydroEvents` disks. Now it is a **discharge at the head of the campaign
chain** (`glacial → lumber → meander → hydro → delta`), routed downstream with a travel time,
and the routed discharge at the player's segment drives the SWE window's **upstream edge**.

**`routing.cpp`** (host-clean, same `-fno-rtti -fno-exceptions` as the other compute TUs) —
one number per segment, not a second 2D grid. Each segment is `ROUTING_SUBREACHES` (4)
reservoirs holding their real water volume `S = l·B·y`, `y` from Manning on a wide rectangle
(`n = 0.035`, slope clamped to [0.002, 0.25]). Each step linearises `Q(S)` about the current
state with `Kc = dS/dQ = l / c(Q)`, `c = 5/3 V` the kinematic celerity, and integrates that
reservoir exactly — so a disturbance travels at the kinematic celerity, any `dt` is stable,
and `outflow volume = I·dt − ΔS` conserves volume to round-off (it may diffuse a pulse; it never
gains volume). Arrays are caller-owned `allocateGrid` floats:

| Export | |
|---|---|
| `routeReachSteady(lengths, slopes, widths, nSeg, Q, storage, outflow)` | Steady state carrying `Q` (m³/s) everywhere. |
| `routeReach(lengths, slopes, widths, nSeg, inflowQ, dt, storage, outflow)` | Advance `dt` s with `inflowQ` at the head; `outflow[k]` is segment k's mean outflow over the step. `storage` is `nSeg × 4`. |
| `routeReachTravelTime(lengths, slopes, widths, nSeg, Q, lag)` | Cumulative kinematic travel time (s) from the head to each segment's outflow. |
| `routedEdgeState(Q, Qref, H, g) → { eta, speed }` | Manning rating: `eta = H((Q/Qref)^0.6 − 1)` (clamped to [−0.9H, 2H]), `speed = 2(√(g(H+eta)) − √(gH))`. `Q == Qref` is exactly `(0, 0)`. |

**`stepShallowWaterInflow(hPtr, uPtr, wPtr, bPtr, width, height, dt, g, dx, H, edgeEta)`** —
`stepShallowWater` with the upstream edge driven by the routed stage. Downstream is −Z, so the
upstream edge is the face above the **last row** (+Z): the side the player is leaving, the side
`scrollShallowWater` drops cells off when the window travels downstream. Its ghost is a
characteristic inflow: the outgoing invariant `R− = v − 2c` comes from the interior cell, the
incoming one from still water at stage `edgeEta` entering as a simple wave, so the stage flows
in while waves leaving the window still leave. Supercritical inflow takes both invariants from
outside; supercritical outflow is transmissive; a dry column is transmissive. Lateral and
downstream edges stay transmissive, so the window does not reflect. The ghost is written as
the interior plus the jump in the incoming invariant, so `edgeEta = 0` over still water is
**exactly** the interior state, whatever the compiler reassociates — lake-at-rest holds at
the reference discharge. The ghost's wave speed joins the CFL max.

- **Runtime.** `riverRouter.ts` owns the heap arrays and the clock: head discharge =
  `computeFlowRate(hour) × ROUTING_NOMINAL_DISCHARGE` (40 m³/s — also the reference `Qref`, so a
  flowRate-1 hour is rest at the edge), spun up over `ROUTING_SPINUP_HOURS` (2 h) before launch,
  then advanced in real seconds with each SWE step. `routingReach.ts` builds the chain's
  `(length, slope, width)` from the treadmill's own generator. `WaterForceSystem` passes
  `edgeEta` into the step and uses the same routed state `(eta, 0, −speed)` as the scroll fill
  and to seed a freshly placed window. A binary without the exports (ABI < 10) steps
  transmissive, as before.
- **Additive.** `stepShallowWater` / `applySWEEvent` / `scrollShallowWater` keep their
  signatures, so `MIN_WASM_ABI_VERSION` stayed **8** at the time (since ABI 12 every export is required).
- **FP contract (#404).** Host and WASM both build IEEE with `-ffp-contract=off`; the routing
  scenario in `native_digest.h` is bit-identical across them (the 1e-4 goldens in
  `host_smoke.cpp` §8 / `smoke_test.mjs` stay as physics checks).
- **WGSL.** `swe.wgsl` carries the same ghost (`upstreamGhost`), switched by the `edgeActive` /
  `edgeEta` params; the routing itself stays in C++ (the WGSL session still loads the WASM module
  for forces and routing).
- **Pinned by:** `host_smoke.cpp` §8 (steady state, a step release reaching the far segment only
  after the lag, volume balance, rating, lake-at-rest at `Qref`, a raised stage entering, the
  routed edge lagging), `smoke_test.mjs` (same goldens against the WASM build),
  `hydroContrast.test.ts` (`pnpm test:wasm`: hydro 06:00 vs 14:00 through the edge alone, every
  chain map, the release lag to the hydro basin, spin-up covering the chain), and
  `pnpm test:wgsl` (edge scenarios + the hydro edge contrast, WGSL vs WASM at 1e-5).

### Terrain tiles  (ABI 13–15, retired at 16; #487)

The canyon floor used to be an analytic U-profile that TypeScript evaluated three times (visual
floor, Rapier hull, SWE bed). #487 made it one pure function over a grid: the floor height, the
channel-shape sampler, `applyTubeProfile` and the wall-shell height, as SoA planes. From ABI 13
to 15 that function existed twice — `terrain.cpp` (exported as `buildTerrainTile` /
`buildWallShell`, used by the sim worker) and `src/terrain/terrainTile.ts` (the main thread, and
any session without the module) — held together by C++ goldens, a TS copy of them, a terrain
fuzzer and a native-vs-mirror parity test.

**ABI 16 keeps only `terrainTile.ts`.** Measured before the decision (Node, median of 60 builds
of the three golden segments through `buildSegmentMeshBuffers`):

| | summer meander | slot canyon | ice tube |
|---|---|---|---|
| sim-worker segment build, native tile | 2.35–2.48 ms | 2.01–2.31 ms | 1.84–1.89 ms |
| … of which the tile (incl. heap copy) | 0.55–0.60 ms | 0.62–0.66 ms | 0.63 ms |
| … of which the TS mesh build | 1.80–1.88 ms | 1.39–1.66 ms | 1.21–1.26 ms |
| same build on the TS tile | 2.37–2.66 ms | 2.43–2.52 ms | 2.22–2.28 ms |

and `pnpm profile:spawn` (Medium, SwiftShader): a treadmill segment costs the main thread
`segment-build` ≈ 0.1 ms, because the worker already builds its meshes; the ~100 ms
`segment-mount` is rasterisation, Rapier and decorations, not geometry. So the C++ tile saved
~0.4 ms per appended segment, on a worker, about once every five seconds of riding. Moving the
whole mesh build into C++ (the other option) could save ~1 ms more on that worker and nothing on
the main thread — and the no-WASM boot must still build terrain, so C++ end to end would leave two
full builders rather than one. One TypeScript source is the only option that ends with one
canyon geometry.

- **One module, two threads.** `segmentMeshBuild.ts` (three-free) builds the canyon, collision,
  wall-shell and water meshes and the SWE bed grid from `buildTerrainTile` /
  `buildWallShellHeights`; the main thread runs it for the boot / restart pools and sessions
  without a sim worker, the worker for every treadmill append (`BUILD_TILE`, see SYSTEMS.md, Sim
  Worker). Grid and plane conventions are documented in `terrainTile.ts`.
- **Pinned by:** `terrainTile.test.ts` (the three golden segments — summer meander, slot canyon
  on the collision grid, glacial ice tube — whose sums the C++ host build produced and the TS
  tile matched bit for bit; the overhang, uv / bank invariants and the input guards, including
  `TERRAIN_MIN_EXTENT`) and `terrainParity.test.ts` (`pnpm test:wasm`: a worker `BUILD_TILE`
  equals the main-thread build, every float and index).

### `allocateGrid(count): number` / `freeGrid(ptr): void`

Low-level heap allocation for custom grids.  Returns a byte-offset pointer
usable as `new Float32Array(module.HEAPF32.buffer, ptr, count)`.

Prefer `createSWEGrid()` which wraps these with automatic live views.

---

## watershed_voice — the river voice

The river has its own voice: `river_voice.cpp`, a granular / modal water synth driven by the SWE
field, built into a **second, standalone wasm module** (`watershed_voice.wasm`, ~16 kB) that runs
in an `AudioWorkletGlobalScope`. The main thread never touches a sample.

**The chain.**

```
sim worker (SWE step)                 audio thread (AudioWorklet)
  computeVoiceFrame (riverVoiceFrame.ts) ──MessagePort──▶ riverVoice.worklet.ts
     64 floats per step, by copy                          pushVoiceFrame → renderVoice (128-frame quanta)
                                                           │
main thread: THREE.Audio(node) → audioMix River × caption duck → canyon reverb (acousticRouting 'rapids')
```

- `linkVoiceToSim` makes a `MessageChannel`, gives one end to the sim worker (`CONNECT_VOICE`) and
  the other to the worklet (`{type: 'frames', port}`). After that, frames go worker → worklet
  directly; the main thread only sends the listener pose with each `STEP` (`sweHost.ts`,
  `voiceListener.ts`) and the gain. There is no `SharedArrayBuffer`, so no COOP/COEP (the web build
  is single-threaded; `public/.htaccess`).
- The voice is fed only on the `wasm-worker` SWE backend (the default). Under `?simWorker=0` or
  `?swe=wgsl` there is no worker step to read, so the river voice stays silent and the rest of the
  audio is unchanged. The same goes when `AudioWorklet` is missing or the module's hash doesn't match
  its stamp (`fetchRiverVoiceWasm` resolves `null`, never rejects).
- **Loading.** `riverVoiceWorklet.ts` fetches the module once (`?url`, precached), checks its
  sha256 against `voiceArtifactStamp.ts`, and passes the bytes to the processor as
  `processorOptions.wasm`. The processor compiles them synchronously (an `AudioWorkletGlobalScope`
  has no `fetch`). The module has **zero imports**
  (`-s STANDALONE_WASM=1 --no-entry`, `ASSERTIONS=0` even in Debug), so `new WebAssembly.Instance(module, {})`
  is the whole loader; `riverVoiceDigest.integration.test.ts` pins that.

**The VoiceFrame** (`VOICE_FRAME_FLOATS` = 64, layout in `voice_abi.def`): an 8-float header (dt,
routed discharge and its nominal, splash energy left / right, listener height over the sheet, wet
share under the listener, listener speed relative to the water), then 8 bands (2 sides × 4 distance
rings of 0–4 / 4–10 / 10–20 / 20–40 m) × 7 stats: wet coverage, depth, speed, Froude number,
breaking share, surface relief, convergence. `computeVoiceFrame` samples at most
`VOICE_MAX_SAMPLES` cells (strided) in the worker, from the field it just stepped. Every field has a
documented range. A non-finite value refuses the frame (`WS_REJECTED`), a finite out-of-range one
refuses it too (`WS_BAD_ARG`), and a refused frame changes nothing. The worker side clamps first, so
neither happens in play.

**Synthesis.** From each frame the voice sets targets and ramps to them over the frame's dt (16-sample
sub-blocks), so the audio interpolates between sim steps:

| Layer | Driven by |
|---|---|
| Turbulence: white noise through a 4-band TPT state-variable filter bank per side | level ∝ coverage × speed^1.5 per ring; spectral tilt by Froude number (subcritical murmurs low, supercritical hisses bright) |
| Grains: amplitude grains on the turbulence | sparse and deep in subcritical flow, dense and shallow in rapids |
| Bubbles: ≤ `VOICE_MAX_BUBBLES` (64) modal resonators | spawned by breaking share, convergence and splash energy; Minnaert f0 = 3.28 / r Hz, radii from an r⁻³ law in [0.35, 9] mm, van den Doel damping and rising chirp |
| Rumble: low-passed noise | √(routed / nominal discharge) × (0.3 + 0.7 × agitation): a full river over a still pond hums, it doesn't roar |
| Stereo | left bands → left, right bands → right (light cross-feed); bubbles pan within their side |

With no frame for 0.4 s (the worker stopped stepping: paused, backgrounded) the voice fades out over
0.3 s rather than holding the last texture. The result: pond, rapids and plunge pool sound
different because of the field (`riverVoiceFrame.test.ts` drives synthetic fields of each through
the committed module and compares RMS / zero-crossing rate), not because of a biome switch.

**Build rules** (CMake `watershed_voice`, same `build.sh` and emcc pin): emmalloc,
`ALLOW_MEMORY_GROWTH=0`, `INITIAL_MEMORY=256KB`, `STACK_SIZE=16KB`, `ABORTING_MALLOC=0`, `-msimd128`,
`-ffp-contract=off`, `-fno-exceptions -fno-rtti`. A fixed heap means a heap view made at bind stays
valid: `riverVoiceEngine.ts` allocates its two 128-sample channel buffers and one frame buffer
once, and `render` / `push` allocate nothing. The exports are declared in `voice_abi.def` and
generated by the same `gen-abi.mjs` (prefix `wv_`; the `PtrVoice` kind brands `Ptr<RiverVoice>`),
with the native module's finite-or-refused statuses.

**Determinism and tests.** Only `+ - * / sqrt floor ldexp`, the TU's polynomial sin / cos,
`common.h`'s `sweExpNeg`, and one xorshift stream per voice. So a VoiceFrame sequence renders the
same bits on the host, in the Release wasm and in the Debug (-O0) wasm:

- `voice_digest.h` / `src/testing/voiceDigestScenario.ts`: 140 frames (pool, rapids with a left
  splash, plunge with a right one, then silence) rendered in 128-sample blocks. The FNV-1a digest
  of every output float is `kVoiceDigest`. `host_smoke.cpp` checks it on the host,
  `riverVoiceDigest.integration.test.ts` in the wasm (under `WATERSHED_NATIVE_DIR`, the Debug one).
  After an intended change, `WATERSHED_PRINT_DIGESTS=1 emscripten/build-host/watershed_host_smoke`.
- `river_voice_fuzz.cpp` (`pnpm test:native:fuzz`, target `voice`) and the persisted seeds in
  `fuzz-seeds/voice/` (`scripts/fuzz-seeds.mjs`): two same-seed voices, frames physical / edge /
  raw. Statuses follow the contract, a refused frame leaves the output bit-identical to the twin's,
  every sample is finite and in [−1, 1], and the bubble pool stays ≤ 64.
- `riverVoice.perf.test.ts` (`pnpm test:perf`): a worst-case frame (every band supercritical and
  breaking, both splashes at the cap) must render a 128-frame quantum in < 0.3 ms. When written it measured about
  20 µs mean and 70 µs worst in Node.
- `riverVoiceProcessor.integration.test.ts`: the real processor under a stubbed
  `AudioWorkletGlobalScope` — frames over a `MessagePort`, NaN frames ignored, reset, dispose,
  bad bytes → `failed` and silence.

**Mix.** Options → Audio → **River** (`riverVolume`, default 0.8) × master. The voice ducks to
0.45 under a caption (1.6 s hold, 3 s for a hazard caption; `riverVoiceDuck.ts`). Reduced motion
doesn't touch it. Its `THREE.Audio` is routed as the `rapids` stem through the canyon reverb.

<!-- gen-abi:voice:begin (scripts/gen-abi.mjs from emscripten/voice_abi.def; do not edit) -->

Voice ABI **1**: 8 exports.

| Export | Parameters (kind) | Returns | Implementation |
|---|---|---|---|
| `wv_getVersion` | — | I32 | — |
| `wv_createVoice` | sampleRate: PerSecond, seed: U32 | PtrVoice | `river_voice.h` |
| `wv_destroyVoice` | voice: PtrVoice | void | `river_voice.h` |
| `wv_allocateVoiceBuffer` | count: Count | PtrF32 | `river_voice.h` |
| `wv_freeVoiceBuffer` | ptr: PtrF32 | void | `river_voice.h` |
| `wv_pushVoiceFrame` | voice: PtrVoice, framePtr: PtrF32 | Status | `river_voice.h` |
| `wv_renderVoice` | voice: PtrVoice, leftPtr: PtrF32, rightPtr: PtrF32, frames: Count | Status | `river_voice.h` |
| `wv_resetVoice` | voice: PtrVoice | Status | `river_voice.h` |

<!-- gen-abi:voice:end -->

---

## TypeScript usage

```typescript
import { getWasm } from './systems/water/wasmLoader';
import { createSWEGrid } from './systems/water/WatershedWasm';
import { sampleSWEFlow } from './systems/water/sampleSWEFlow';

// In a React component or game-init function:
const wasm = await getWasm();

// SWE grid — always pass bPtr (ABI 6). Dry banks are H + η − b ≤ SWE_DRY_DEPTH.
const grid = createSWEGrid(wasm, 32, 32, 0.5);
wasm.stepShallowWater(
  grid.hPtr, grid.uPtr, grid.wPtr, grid.bPtr,
  grid.width, grid.height, delta, 9.8, grid.dx, 1.0,
);

// Gameplay current: sample u,w (not a second impulse model). Authored
// segment flowSpeed caps ||(u,w)|| · SWE_FLOW_SPEED_SCALE. Dry cells
// return speed 0 (a zero flowDir would otherwise become (0, −1) in C++).
const flow = sampleSWEFlow({
  worldX: pos.x, worldZ: pos.z, flowSpeed: 1.2,
  grid: { ...grid, cellSize: grid.dx, originX, originZ },
  enabled: true,
});
batch.setSample(0, { position: pos, velocity: vel, flowDirection: { x: flow.dirX, z: flow.dirZ } });
const force = batch.compute({ ...config, flowSpeed: flow.speed });  // createWaterForceBatch(wasm, 1)

grid.dispose();
```

Pure-TypeScript fallbacks (`buoyancyFallback`, `dragForceFallback`,
`calculateWaterForceFallback`, in `waterForceFallback.ts`) match the C++
implementations — they are what runs when `watershed_native.wasm` fails to load,
so the two must stay in lockstep.

### Parity + integration tests

```bash
pnpm test                 # includes the TS-side fixture pins (no WASM needed)
pnpm test:native          # host C++ smoke (cmake + watershed_host_smoke)
pnpm test:wasm            # WATERSHED_WASM_INTEGRATION=1 — loads the built module
pnpm test:wasm:parity     # native vs TypeScript force math, per fixture
```

`pnpm test:wasm` and `pnpm test:wasm:parity` require `pnpm build:wasm` to have
produced `public/watershed_native.{js,wasm}` first; without the env var the
native blocks are skipped so CI stays green on a machine with no Emscripten.
Fixtures live in `src/physics/__tests__/waterForceFixtures.ts`.

---

## Threads (retired)

The `--threads` variant (`WATERSHED_THREADS`, `pnpm build:wasm:threads`) was removed in #533.
It had no consumer: nothing outside tests uses `SharedArrayBuffer` or checks
`crossOriginIsolated`, production sends no COOP/COEP, and the off-main-thread path is the sim
worker (#455) — a plain `Worker` with its own module instance, which needs neither. Keeping
the variant buildable cost the single-thread binary too: the `thread_local` solver scratch
registered `__cxa_thread_atexit` destructors there for nothing. The scratch is plain statics
now, and the symbol map no longer lists `__cxa_thread_atexit`. `pnpm dev` still sends COOP/COEP
on request (`?isolated=1`, `devIsolationOptInPlugin` in `vite.config.ts`, #502 E) for a local
`SharedArrayBuffer` experiment; nothing that ships needs it.

---

## Running tests

```bash
npm test -- --testPathPattern=WatershedWasm
```

The tests use a mock `WatershedNativeModule` backed by a real `ArrayBuffer`,
so all Float32Array memory semantics are exercised without requiring Emscripten
at test time.

---

## Performance notes

- **Cold load:** The `.wasm` is ~34 KB and the glue ~5 KB (uncompressed), each fetched
  once per session (`wasmLoader.ts`).
- **No GC pressure:** All simulation memory is in WASM heap (`allocateGrid`).
- **CFL safety:** `stepShallowWater` sub-cycles up to four CFL steps and returns the time
  it integrated (ABI 17) — no instability at low frame rates, and no clock running ahead of
  the field.
- **SIMD stepper (#467):** the whole step is 4-wide (`simdf32.h`):
  1. **lift** (depth clamp, dry-mask momentum, cell velocities) and the **CFL max**;
  2. **faces, row by row** — x-faces four adjacent at a time, z-faces a row at a time
     (no `width` stride), through a **branchless HLL + hydrostatic reconstruction**:
     both dry-front speed estimates and all three HLL outcomes are computed and
     selected per lane (`f32x4_select`). The face fluxes live in O(width) row buffers;
  3. **gather** `F[in] − F[out]` per cell, write back (η, u, w) with damping fused.
  Each lane evaluates the scalar expression in the same order, and `f32x4_max/min` are
  `std::max/min` on every backend (wasm `pmax/pmin`, SSE `_mm_max_ps(b, a)`), so on the
  host the vector step is **bit-identical** to the scalar one — `swe_goldens.h` did not
  move. (The WASM build was `-ffast-math` then and reassociated differently, ~1e-5 of
  WASM-vs-WASM drift after hundreds of chaotic steps; it is IEEE now and matches the
  host bit for bit.) The WGSL twin stays within its 1e-5 parity gate (`pnpm test:wgsl`). A NaN in one lane no longer poisons the WASM
  CFL max (`wasm_f32x4_max` propagated it; `pmax` ignores it, like SSE).
- **Measured** (`pnpm profile:swe`, median of 1000 steps, release build, Node on the
  8-core dev box): 64×40 0.178 → **0.057 ms (3.1×)**; 128×80 ~0.235 ms. Every enabled
  preset is gated at `SWE_STEP_BUDGET_MS` (0.3 ms) by `profile:swe` / `profile:physics`.
- **Also:** a missing bed reads a zero plane (no per-cell branch), `applySWEEvent` visits
  only the event's bounding box, and `scrollShallowWater` moves rows with copies instead
  of a bounds test per element. `particles.cpp` uses 4-wide Euler; chores autovectorize.
- **Host checks:** `pnpm test:native:sanitize` (host smoke under ASan + UBSan, span
  bounds via `_GLIBCXX_ASSERTIONS`), `pnpm test:native:fuzz` (libFuzzer over
  step / inflow step / events / scroll with random-but-valid grids; clang), and
  `pnpm lint:native` (clang-tidy `bugprone-*`, `performance-*`,
  `cppcoreguidelines-init-variables` / `-pro-bounds-pointer-arithmetic` / `-macro-usage` /
  `-narrowing-conversions`, and `readability-implicit-bool-conversion`). CI runs all three.
  The compiler side is *Warnings* above.

---

## Roadmap

| Phase | Status | Description |
|-------|--------|-------------|
| 1 — Build system | ✅ Done | `build.sh`, `CMakeLists.txt`, Vite config, npm scripts; `compile_commands` + host smoke (#372) |
| 2 — Core physics | ✅ Done | Buoyancy, drag, flow force; nonlinear SWE ABI 6 (wetting/drying, bed pointer) |
| 3 — Integration | ✅ Done | Default-on Rapier+WASM worker; `WaterForceSystem` + TS fallback |
| 4 — Bed + force coupling | ✅ Done | Canyon → `b` ([#385](https://github.com/ford442/Watershed/issues/385)); SWE `u,w` → `calculateWaterForce` via `sampleSWEFlow` ([#386](https://github.com/ford442/Watershed/issues/386)) |
| 5 — Source terms / events | ✅ Done | `hydroEvents[]` + `applySWEEvent` (ABI 8, additive) ([#389](https://github.com/ford442/Watershed/issues/389)) |
| 6 — SIMD + particles | ✅ Done | SIMD lift/CFL/damping + particle SoA ([#390](https://github.com/ford442/Watershed/issues/390)); the HLL faces went 4-wide in [#467](https://github.com/ford442/Watershed/issues/467) (3.1× at 64×40, Ultra → 128×80) |
| 7 — pthreads / compute SWE | 🟡 WGSL done, sim worker Phases A–B | **[#435](https://github.com/ford442/Watershed/issues/435)**: `src/systems/water/swe.wgsl` twins `stepShallowWater` + `applySWEEvent` on native-WebGPU boots, one backend per session (`sweBackend.ts`); `pnpm test:wgsl` pins parity at 1e-5. **[#455](https://github.com/ford442/Watershed/issues/455)**: the SWE step moved off the main thread into one plain `Worker` (`src/sim/`, `wasm-worker` backend, default on WebGL2; `?simWorker=0` kill switch) — no pthreads, no SharedArrayBuffer, no COOP/COEP; field bit-identical to the main-thread stepper. Phase B moved the river router and the water forces (hull + debris, `simForces.ts`; the Rapier worker's raft over a `MessageChannel`) into the same worker — two module instances per session (main + sim worker), bit-identical forces. Phases C–D (particles/chores, SAB fast path) follow. No Electron. No default-on COOP-COEP / pthreads; the `--threads` build variant was retired in #533 (*Threads (retired)*). |
