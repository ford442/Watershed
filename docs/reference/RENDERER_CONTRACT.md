# Watershed Renderer ↔ Material Contract

## Current Invariant (#609)

**`createGameRenderer()` returns three's `WebGPURenderer`, always, with NodeMaterial / TSL materials.** There is one material language and one creation path: native WebGPU where `decideRendererApi` (`src/rendering/rendererApi.ts`) picks it, its WebGL2 backend (`forceWebGL: true`, with the context the boot probe proved) otherwise.

| `?renderer=` | Graphics API |
|---|---|
| `auto` (default) | Native WebGPU when the previous boot of the tab did not fail (`bootCrashGuard`), no device was lost earlier in the session, this is not a capture run, and `navigator.gpu.requestAdapter()` answers within 1.5 s with a hardware adapter (`isFallbackAdapter` false). WebGL2 otherwise. |
| `webgpu` | Native WebGPU whenever `navigator.gpu` exists (three still falls back to WebGL2 with no adapter). |
| `webgl` | WebGL2 backend. |

The ladder runs one rung at a time, each only when the one above cannot start: **native WebGPU → `WebGPURenderer` on WebGL2 → `RendererUnavailableError`.** There is no `THREE.WebGLRenderer` / GLSL rung: when neither node backend starts, `createGameRenderer` throws, the error reaches the `ErrorBoundary`, and the boot-crash guard records `renderer-throw` so the next boot of the tab keeps `auto` on WebGL2. `?material=` is not read.

Native WebGPU renders with **reversed-Z** (`reversedDepthBuffer: true`, `reversedDepthFor('webgpu')`). The WebGL2 backend does not: three's `getViewPosition` (GTAO, denoise) still unprojects WebGL depth as `depth * 2 - 1`, which is wrong under `EXT_clip_control`'s `ZERO_TO_ONE`.

Gameplay does not read the graphics API: the SWE solver is the WASM worker on every renderer (#594 D.2b), so the choice cannot move a split or a replay checksum.

### Why there is no GLSL rung

GLSL materials must never meet `WebGPURenderer`: routing them through it produced crashes such as `"c is not a constructor"` inside `setupLightsNode` and `"Cannot read properties of undefined (reading 'replace')"` during shader compile (the emergency hot-fixes **PR #252** and **PR #253**). The one-release escape hatch that kept GLSL on `THREE.WebGLRenderer` (`?material=glsl`, a stored preference, a device-local boot counter) has been deleted, together with every GLSL host and the `setEffects` post chain. `scripts/check-no-glsl.mjs` (in `pnpm typecheck`) keeps it that way: no `ShaderMaterial`, `RawShaderMaterial` or `onBeforeCompile` in non-test `src/`, with an empty `ALLOWED` list. The Workshop's Canvas (`surface: 'tool'`) runs on the same node renderer (`preference: 'webgl'`, so its WebGL2 backend); its grid is two `<gridHelper>`s because drei's `<Grid>` is a `ShaderMaterial`. The deletion was made on the issue's instruction without field counts — the counter was device-local, with no telemetry.

## Materials and the renderer

| Material | Renderer | Notes |
|---|---|---|
| Post-processing node `RenderPipeline` | `WebGPURenderer` (native WebGPU or WebGL2 backend) | The one post chain; per-frame params in `postFrameParams.ts`. |
| `WaterNodeMaterial` / `RiverNodeMaterial` / `CanyonNodeMaterial` | `WebGPURenderer` | Path A hosts. |
| Sky / weather / VFX / foliage / critter NodeMaterials | `WebGPURenderer` | Hosts under `src/materials/`. |

## Single Rule (#256)

> **Every material is a NodeMaterial. Nothing builds a `ShaderMaterial` or patches a material through `onBeforeCompile`.**

The material-host pattern is how the scene reaches materials: each host (`materials/water/createWaterMaterial.ts`, `materials/river/createRiverSurfaceMaterial.ts`, `materials/canyon/createCanyonSurfaceMaterial.ts`, and the sky / weather / VFX / foliage / critter hosts) calls `requireNodeMaterials()` (`src/materials/nodeMaterials.ts`) and returns the node material. Hosts take no `backend` argument. `requireNodeMaterials()` throws if `loadNodeMaterials()` has not resolved — the renderer factory awaits it before the scene builds — and a TSL build error propagates to the caller; nothing falls back to another material. Adding a new material to the scene means adding a host, not a branch at the call site.

> **Note on gpu-chores (#369) device sharing:** Chores **adopt** the renderer-owned session `GPUDevice` when Three's backend is native WebGPU. They never call `requestAdapter`/`requestDevice`. A WebGL2 session registers no compute device, so a GL context and a WebGPU device cannot both be live for HUD analysis. See [`GPU_CHORES.md`](./GPU_CHORES.md). gpu-chores are **not** part of the renderer backend and do not change the material contract above.

## Context attributes and live quality

Every creation-time attribute has one owner:

| Attributes | Owner |
|---|---|
| `powerPreference`, `failIfMajorPerformanceCaveat` | The boot `GraphicsEnvelope` (`probeGraphicsCapability.ts`), carried as `contextOptions.envelope` |
| `antialias` | `nodeRendererAntialias(surface)` (`contextAttributes.ts`): off for the game, on for a `tool` Canvas |
| `alpha`, `premultipliedAlpha`, `depth`, `stencil` | `SHARED_CONTEXT_ATTRIBUTES` (`contextAttributes.ts`) |

`createGameRenderer()` requires `contextOptions` and takes no attribute of its own; `toContextAttributes()` assembles the set from the three owners. There is no logarithmic depth; reversed-Z is a renderer parameter decided with the graphics API (`reversedDepthFor`), not a context attribute. On the WebGL2 backend they are spread **after** `canvasProps`, so the contract wins over R3F defaults while the caller's `preserveDrawingBuffer` (capture mode) survives.

On the node renderer the same attributes are honored, not merely spread: with `forceWebGL` the WebGL2 context is created by `createGameRenderer` from `webGLContextAttributesFor()` (identical to the boot probe's request) and passed as `context`; native WebGPU takes `nativeWebGPURendererParameters()` (premultiplied `alpha: true`, adapter `powerPreference`, no stencil, no caveat flag, `reversedDepthBuffer: true`). See RENDERER.md, *Boot-time graphics negotiation*.

Two rules follow, and both are locked by tests:

1. **Creation-time attributes are the only reason to remount the Canvas, and no quality preset can move one.** `rendererContextCreationKey()` serializes the envelope, the only part of that set that can differ between boots; `buildCanvasIdentityKey()` composes the Canvas `key` from it plus renderer preference and the context-loss epoch. The quality preset is not in the key, and since boot-time negotiation neither are `powerPreference` or `failIfMajorPerformanceCaveat` — they come from the session's frozen `GraphicsEnvelope`. **Every** quality transition, `low` ↔ `ultra` included, keeps Physics, `TrackManager`, and the vehicle mounted.
2. **Everything else is applied live, including the recompile.** `applyRendererQualityUpdate()` re-applies tone mapping, color space, and shadow configuration on the existing renderer, and marks scene materials `needsUpdate` when the shadow configuration changed — THREE's `needsProgramChange` does not track `shadowMap.type`, so without that the old programs keep drawing. `SceneLighting` disposes the sun's shadow render target so a new `mapSize` takes effect.

`failIfMajorPerformanceCaveat` is decided by the boot probe, not by the preset: on when the strict probe attempt succeeded (a real GPU), off when only the relaxed attempt did. The probe requests the *same* attribute object the renderer's context gets (`rendererContextAttributesFor()`), so a green probe means a green renderer. Headless CI and the visual-smoke harness run on SwiftShader and skip the probe entirely through `isSoftwareRendererAllowed()` (`?screenshot=1` / `?capture=1` / `?softwareGl=1`), pinning `CAPTURE_ENVELOPE`; production never does. See [`RENDERER.md`](./RENDERER.md#boot-time-graphics-negotiation).

Every Canvas consumes this contract, including the Level Editor (`deriveEditorContextOptions()`). A new Canvas that hand-rolls its `gl` prop is a contract violation, not a shortcut.

## Enforcement

The regression guard in `src/rendering/createRenderer.test.ts` locks this contract:

- Asserts that `createGameRenderer` builds `WebGPURenderer`, that `auto` goes native on a hardware adapter, and that it stays on WebGL2 with no `navigator.gpu`, a fallback adapter, no adapter, a failed previous boot, or a capture run (each with its reason).
- Asserts the ladder: native WebGPU drops to the WebGL2 backend on the probed context when native init fails, and `RendererUnavailableError` is thrown (no renderer built) when the WebGL2 context is refused, when the node renderer fails to init, or when native WebGPU and its WebGL2 fallback both fail.
- Asserts `surface: 'tool'` leaves the game's renderer diagnostics and the shared GPU device alone, while a game Canvas records the API decision and registers the device.
- `rendererApi.test.ts` covers the adapter probe (hardware / fallback / none / timeout), every preference, the device-lost session pin and `reversedDepthFor`.

A third block locks the context-attribute and live-quality contract:

- `createRenderer.test.ts` spies on `getContext` and asserts the derived attributes reach the context request, that the degraded and capture envelopes both request `failIfMajorPerformanceCaveat: false`, that the renderer's request matches `rendererContextAttributesFor()` attribute for attribute, and that `preserveDrawingBuffer` from the caller is not clobbered.
- `probeGraphicsCapability.test.ts` covers the three tiers with a stubbed `getContext`, asserts every probe context is released, and asserts capture mode pins its envelope without probing.
- `App.graphicsBoot.test.tsx` asserts the Canvas and the world mount exactly once across `low` ↔ `ultra`, that an unsupported tier mounts neither, and that the boot-crash guard clamps to `low`.
- `deriveRendererContextOptions.test.ts` asserts the pinned attributes per preset, that `toContextAttributes()` contains no live-applicable property, that the creation attributes are identical for all four presets given an envelope, and that `buildCanvasIdentityKey()` is identical across every preset but differs for a renderer-preference change and for the epoch.
- `applyRendererContextOptions.test.ts` asserts materials are invalidated on a shadow-configuration change and left alone when only DPR moves.

Host-level guards live in `src/materials/water/createWaterMaterial.test.ts`, `src/materials/materialHosts.test.ts` and `src/materials/leftoverHosts.test.ts`: the spec's uniform key set, `.value`-writability of every uniform, every host building a `…NodeMaterial`, and a host called before `loadNodeMaterials()` resolves throwing rather than building something else. `scripts/check-no-glsl.mjs` guards the source tree (above).

## References

- `src/rendering/createRenderer.ts` — the factory and its fallback ladder.
- `src/rendering/rendererApi.ts` — native WebGPU vs WebGL2 (`auto`), reversed-Z.
- `src/materials/nodeMaterials.ts` — `loadNodeMaterials()` / `requireNodeMaterials()`.
- `scripts/check-no-glsl.mjs` — no `ShaderMaterial` / `onBeforeCompile` in non-test `src/`.
- Issue **#256** / **#355** — TSL material path A (shipped); **#609** — TSL default, WebGPU auto, reversed-Z.
- Issue **#369** — gpu-chores (HUD helpers). Independent of this renderer contract.
- `src/rendering/deriveRendererContextOptions.ts` — context attributes, creation key, Canvas identity key.
- `src/rendering/RendererQualitySync.tsx` — live quality apply inside the Canvas.
- `docs/reference/RENDERER.md` — the quality matrix and the live-vs-remount table.

There is still **no WebGPU-required boot**: every machine without a usable adapter gets WebGPURenderer's WebGL2 backend, and there is no rescue rung below that: a machine where WebGPURenderer cannot start at all gets `RendererUnavailableError`.
