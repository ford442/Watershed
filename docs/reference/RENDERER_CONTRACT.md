# Watershed Renderer ↔ Material Contract

## Current Invariant (#609)

**On the default material backend (`tsl`), `createGameRenderer()` returns three's `WebGPURenderer`.** One creation path: native WebGPU where `decideRendererApi` (`src/rendering/rendererApi.ts`) picks it, its WebGL2 backend (`forceWebGL: true`, with the context the boot probe proved) otherwise.

| `?renderer=` | Graphics API |
|---|---|
| `auto` (default) | Native WebGPU when the previous boot of the tab did not fail (`bootCrashGuard`), no device was lost earlier in the session, this is not a capture run, and `navigator.gpu.requestAdapter()` answers within 1.5 s with a hardware adapter (`isFallbackAdapter` false). WebGL2 otherwise. |
| `webgpu` | Native WebGPU whenever `navigator.gpu` exists (three still falls back to WebGL2 with no adapter). |
| `webgl` | WebGL2 backend. |

The fallback ladder runs one rung at a time, each only when the one above cannot start: **native WebGPU → `WebGPURenderer` on WebGL2 → `THREE.WebGLRenderer` + GLSL.** The last rung pins the session to `glsl` (`renderer-fallback`) before any material host resolves, and remounts if a host already built TSL (`MaterialBackendFallbackError`).

Native WebGPU renders with **reversed-Z** (`reversedDepthBuffer: true`, `reversedDepthFor('webgpu')`). The WebGL2 backend does not: three's `getViewPosition` (GTAO, denoise) still unprojects WebGL depth as `depth * 2 - 1`, which is wrong under `EXT_clip_control`'s `ZERO_TO_ONE`.

Gameplay does not read the graphics API: the SWE solver is the WASM worker on every renderer (#594 D.2b), so the choice cannot move a split or a replay checksum.

### The escape hatch: `?material=glsl` (one release)

`?material=glsl` or the debug panel's GLSL button (stored) return `THREE.WebGLRenderer` with the legacy GLSL hosts and the `setEffects` post chain, whatever `?renderer=` says (`webgpu` is ignored there and no longer persisted as `webgl`). Every game boot that lands on GLSL — by query, stored choice, an unsupported browser or the renderer fallback — is counted once per session in `glslEscapeHatch.ts` (debug panel: *GLSL boots (device)*; `window.__watershed.glslEscapeHatch()`). The Workshop Canvas asks for GLSL on purpose (`surface: 'tool'`: drei's `<Grid>` is a `ShaderMaterial`) and is not counted.

GLSL materials still must never meet `WebGPURenderer`. Routing them through it produces crashes such as:

- `"c is not a constructor"` inside `setupLightsNode`.
- `"Cannot read properties of undefined (reading 'replace')"` during shader compile.

That is what emergency hot-fixes **PR #252** and **PR #253** fixed, and it is why the material backend decides the renderer class, never the other way round.

The leftover-GLSL allowlist (`scripts/check-glsl-hosts.mjs`) still tracks the 11 dual hosts until the escape hatch is deleted; a new `residual` entry closes the native WebGPU gate (`nativeWebgpuGate.ts`) and pins the node renderer to WebGL2 (`gate-closed`).

## Material ↔ Renderer Compatibility Matrix

| Material | Production renderer | Works with `WebGLRenderer` | Works with `WebGPURenderer` | Notes |
|---|---|---|---|---|
| GLSL river/canyon/water factories | Escape hatch (`?material=glsl`) | **Yes** | **No** | Selected only when `materialBackend` is `glsl`. |
| Post-processing `setEffects` chain (JSM passes) | Escape hatch | **Yes** | **No** | Driver for `WebGLRenderer` only. |
| Post-processing node `RenderPipeline` | **Default** | **No** | **Yes** | Same pass set, same per-frame params (`postFrameParams.ts`). |
| `WaterNodeMaterial` / `RiverNodeMaterial` / `CanyonNodeMaterial` | **Default** | **No** | **Yes** (native WebGPU on `auto`, or WebGL2) | Path A hosts. |
| Sky / weather / VFX / foliage / critter NodeMaterials | **Default** | **No** | **Yes** (native WebGPU on `auto`, or WebGL2) | Dual-path hosts; GLSL twins remain one release. |

## Single Rule (#256, still in force until GLSL is deleted)

> **Do not route legacy GLSL materials through `WebGPURenderer`.**
>
> A host returns a material valid for the backend it was given; the backend decides the renderer class.

The material-host pattern is how that rule is enforced in code rather than by convention: each host (`materials/water/createWaterMaterial.ts`, `materials/river/createRiverSurfaceMaterial.ts`, `materials/canyon/createCanyonSurfaceMaterial.ts`) takes the backend as an argument and can only ever return a material valid for it. Adding a new material to the scene means adding a host, not a branch at the call site.

A change that lets a GLSL host or the `setEffects` chain run under `WebGPURenderer` will reintroduce the crashes that PRs #252 and #253 fixed.

> **Note on gpu-chores (#369) device sharing:** Chores **adopt** the renderer-owned session `GPUDevice` when Three's backend is native WebGPU. They never call `requestAdapter`/`requestDevice`. A WebGL2 session registers no compute device, so a GL context and a WebGPU device cannot both be live for HUD analysis. See [`GPU_CHORES.md`](./GPU_CHORES.md). gpu-chores are **not** part of the renderer backend and do not change the GLSL vs TSL contract above.

## Context attributes and live quality

`createGameRenderer()` no longer takes only `antialias` + `powerPreference`: when a caller passes `contextOptions`, `toContextAttributes()` supplies the full creation-time attribute set (`antialias`, `alpha`, `premultipliedAlpha`, `depth`, `stencil`, `failIfMajorPerformanceCaveat`, `powerPreference`). There is no logarithmic depth; reversed-Z is a renderer parameter decided with the graphics API (`reversedDepthFor`), not a context attribute. Those attributes are spread **after** `canvasProps`, so the contract wins over R3F defaults while the caller's `preserveDrawingBuffer` (capture mode) survives.

On the node renderer the same attributes are honored, not merely spread: with `forceWebGL` the WebGL2 context is created by `createGameRenderer` from `webGLContextAttributesFor()` (identical to the `THREE.WebGLRenderer` request and the boot probe) and passed as `context`; native WebGPU takes `nativeWebGPURendererParameters()` (premultiplied `alpha: true`, adapter `powerPreference`, no stencil, no caveat flag, `reversedDepthBuffer: true`). See RENDERER.md, *Boot-time graphics negotiation*.

Two rules follow, and both are locked by tests:

1. **Creation-time attributes are the only reason to remount the Canvas, and no quality preset can move one.** `rendererContextCreationKey()` serializes exactly that set; `buildCanvasIdentityKey()` composes the Canvas `key` from it plus renderer preference, material backend, and the context-loss epoch. The quality preset is not in the key, and since boot-time negotiation neither are `antialias`, `powerPreference`, or `failIfMajorPerformanceCaveat` — they come from the session's frozen `GraphicsEnvelope`. **Every** quality transition, `low` ↔ `ultra` included, keeps Physics, `TrackManager`, and the vehicle mounted.
2. **Everything else is applied live, including the recompile.** `applyRendererQualityUpdate()` re-applies tone mapping, color space, and shadow configuration on the existing renderer, and marks scene materials `needsUpdate` when the shadow configuration changed — THREE's `needsProgramChange` does not track `shadowMap.type`, so without that the old programs keep drawing. `SceneLighting` disposes the sun's shadow render target so a new `mapSize` takes effect.

`failIfMajorPerformanceCaveat` is decided by the boot probe, not by the preset: on when the strict probe attempt succeeded (a real GPU), off when only the relaxed attempt did. The probe requests the *same* attribute object `THREE.WebGLRenderer` will (`rendererContextAttributesFor()`), so a green probe means a green renderer. Headless CI and the visual-smoke harness run on SwiftShader and skip the probe entirely through `isSoftwareRendererAllowed()` (`?screenshot=1` / `?capture=1` / `?softwareGl=1`), pinning `CAPTURE_ENVELOPE`; production never does. See [`RENDERER.md`](./RENDERER.md#boot-time-graphics-negotiation).

Every Canvas consumes this contract, including the Level Editor (`deriveEditorContextOptions()`). A new Canvas that hand-rolls its `gl` prop is a contract violation, not a shortcut.

## Enforcement

The regression guard in `src/rendering/createRenderer.test.ts` locks this contract:

- Asserts that omitting `materialBackend` builds `WebGPURenderer`, that `auto` goes native on a hardware adapter, and that it stays on WebGL2 with no `navigator.gpu`, a fallback adapter, no adapter, a failed previous boot, or a capture run (each with its reason).
- Asserts `materialBackend: 'glsl'` returns a `WebGLRenderer` for `auto`, `webgl` and `webgpu`, that `webgpu` is not persisted as `webgl`, and that a game GLSL boot is counted once per session while a `tool` Canvas is not.
- Constructs `RiverShader`, `CanyonMaterial`, and `RiverNodeMaterial`, and verifies the legacy materials can be prepared against the escape-hatch renderer without a NodeMaterial-incompatibility error.
- `rendererApi.test.ts` covers the adapter probe (hardware / fallback / none / timeout), every preference, the device-lost session pin and `reversedDepthFor`.

A third block locks the context-attribute and live-quality contract:

- `createRenderer.test.ts` spies on `getContext` and asserts the derived attributes reach the context request, that the degraded and capture envelopes both request `failIfMajorPerformanceCaveat: false`, that the renderer's request matches `rendererContextAttributesFor()` attribute for attribute, and that `preserveDrawingBuffer` from the caller is not clobbered.
- `probeGraphicsCapability.test.ts` covers the three tiers with a stubbed `getContext`, asserts every probe context is released, and asserts capture mode pins its envelope without probing.
- `App.graphicsBoot.test.tsx` asserts the Canvas and the world mount exactly once across `low` ↔ `ultra`, that an unsupported tier mounts neither, and that the boot-crash guard clamps to `low`.
- `deriveRendererContextOptions.test.ts` asserts the pinned attributes per preset, that `toContextAttributes()` contains no live-applicable property, that the creation attributes are identical for all four presets given an envelope, and that `buildCanvasIdentityKey()` is identical across every preset but differs for a renderer/material change and for the epoch.
- `applyRendererContextOptions.test.ts` asserts materials are invalidated on a shadow-configuration change and left alone when only DPR moves.

A second block locks the gate: with `canEnableNativeWebgpu()` false, `preference: 'webgpu'` yields a `WebGPURenderer` with `backend.isWebGPUBackend === false`.

Host-level guards live in `src/materials/water/createWaterMaterial.test.ts` and `src/materials/materialHosts.test.ts`: identical uniform key sets across backends, `.value`-writability of every uniform, and GLSL fallback when the node module is missing or throws.

## References

- `src/rendering/createRenderer.ts` — the factory and its fallback ladder.
- `src/rendering/rendererApi.ts` — native WebGPU vs WebGL2 (`auto`), reversed-Z.
- `src/rendering/glslEscapeHatch.ts` — the GLSL boot counter.
- `src/rendering/nativeWebgpuGate.ts` — native WebGPU gate: open while no residual GLSL host remains and post is ported.
- `scripts/check-glsl-hosts.mjs` — residual GLSL construction budget.
- Issue **#256** / **#355** — TSL material path A (shipped); **#609** — TSL default, WebGPU auto, reversed-Z.
- Issue **#369** — gpu-chores (HUD helpers). Independent of this renderer contract.
- `src/rendering/deriveRendererContextOptions.ts` — context attributes, creation key, Canvas identity key.
- `src/rendering/RendererQualitySync.tsx` — live quality apply inside the Canvas.
- `docs/reference/RENDERER.md` — the quality matrix and the live-vs-remount table.

There is still **no WebGPU-required boot**: every machine without a usable adapter gets WebGPURenderer's WebGL2 backend, and the GLSL `WebGLRenderer` remains the last rescue rung until the escape hatch is deleted.
