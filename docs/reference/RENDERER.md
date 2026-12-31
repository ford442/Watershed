# Renderer — node materials on WebGPURenderer (WebGPU auto, WebGL2 fallback) with adaptive quality presets

Since #609 Watershed's renderer is three's `WebGPURenderer` with NodeMaterial/TSL materials, and nothing else: there is no GLSL material, no `THREE.WebGLRenderer` and no second post chain (`?material=` is ignored). It runs on **native WebGPU** where `rendererApi.ts` finds a hardware adapter and the previous boot did not fail (`?renderer=auto`, the default), and on its **WebGL2 backend** otherwise or with `?renderer=webgl`. If neither starts, `createGameRenderer` throws `RendererUnavailableError`, which reaches the `ErrorBoundary` and is recorded by the boot-crash guard as `renderer-throw`. See [Materials](#materials-256-path-a) and [Graphics API: WebGPU auto](#graphics-api-webgpu-auto-609).

The one-release GLSL escape hatch (`?material=glsl`, the debug panel's Materials buttons, a stored preference, a device-local boot counter) was deleted without field counts: the counter lived only on each device, with no telemetry, so there was nothing to read before removing it. The failure that used to land on the GLSL rung is now `RendererUnavailableError`.

Graphics quality presets (`low` / `medium` / `high` / `ultra` from `sessionStore.settings.quality`, synced via `SettingsSync` → `LODManager`) drive the most expensive WebGL context knobs: device pixel ratio, shadow mode, shadow map size, tone mapping, and output color space. Antialiasing is **not** a preset knob — the context's `antialias` comes from `nodeRendererAntialias()` (`contextAttributes.ts`), off for every game Canvas, so a quality change never remounts it.

Most of that now applies **live**. The Canvas `key` carries only what genuinely needs a fresh WebGL context — renderer preference, the creation-only context attributes, and the context-loss epoch — so `medium` ↔ `high` ↔ `ultra` mid-run keeps Rapier, the 7-segment treadmill, the WASM SWE grids, audio, and the vehicle body alive. See [Live quality apply](#live-quality-apply).

## Quality → renderer context matrix

Derived by the pure function `deriveRendererContextOptions()` in `src/rendering/deriveRendererContextOptions.ts` and applied at Canvas creation in `App.tsx` + `createGameRenderer()`.

| Preset | DPR ceiling `[1, max]` | Shadows | Shadow map size | Notes |
|--------|------------------------|---------|-----------------|-------|
| `low` | `1.0` | soft (PCF) | 512 | Minimal GPU cost — shadows stay on at the smallest map (#574 E.2) |
| `medium` | `1.25` | soft (PCF) | 1024 | |
| `high` | `2` | soft (PCF) | 2048 | **Default look** — matches pre-contract Canvas defaults (`dpr [1,2]`, `shadows="soft"`) |
| `ultra` | `min(devicePixelRatio, 2.0)` | soft (PCF) | 2048 (1×) / 4096 (≥2×) | Native DPR up to the `ULTRA_DPR_CEILING` |

The DPR column is the **ceiling**. The live `dprMax` is that ceiling times the
adaptive **render scale** (0.5–1.0) — see [Adaptive render scale](#adaptive-render-scale).

**One shadow type (#574 E.2).** Every preset draws `PCFShadowMap`; tiers differ
by map size only. `USE_SHADOWMAP` and `SHADOWMAP_TYPE_*` are baked into every lit
program, so `low`'s old "off" and `medium`'s old `BasicShadowMap` each meant a
recompile of the scene on the frame the preset moved (21–24 programs on High →
Medium, below). A preset change now reallocates one shadow map and links nothing
for the shadow configuration; `applyRendererQualityUpdate` still handles a
shadowless context for surfaces that are not a preset.

Antialias, `powerPreference`, and `failIfMajorPerformanceCaveat` are deliberately **not** in this table. They are creation-time attributes: fixed (antialias) or negotiated once at boot and frozen for the session, identical for every preset — see [Boot-time graphics negotiation](#boot-time-graphics-negotiation).

**`ultra` DPR ceiling.** `ULTRA_DPR_CEILING = 2.0` (`deriveRendererContextOptions.ts`). `ultra` used to render at the display's native `devicePixelRatio`, uncapped — on a 3× phone or a 4× external panel that is 9–16× the pixel work of DPR 1, enough to miss the 60 FPS / 16.67 ms budget on hardware that is otherwise comfortably an `ultra` machine. 2.0 is shipping practice (≤2.0 desktop, 1.5–2.0 mobile): DPR 2 is the full retina win, and 3–4× panels are a fill-rate trap rather than a quality tier. Raising it is a performance decision, not a tuning nit: move the constant, this row, and the test that pins it together. The shadow-map step still keys off the *raw* `devicePixelRatio`, so a 3× display keeps its 4096 map.

**DPR cap ≠ render scale.** Two different knobs, and Watershed has both since #419 phase C. The **cap** is a static ceiling: the most pixels a preset will ever ask for. The **render scale** is a valve: it moves with measured frame time and trades resolution for headroom while the game runs. Do not raise the cap as a substitute — a machine that is dropping frames needs resolution to come *down* under load, not the ceiling to move up. See [Adaptive render scale](#adaptive-render-scale).

All presets set `outputColorSpace = SRGBColorSpace`, `toneMapping = ACESFilmicToneMapping`, and `toneMappingExposure = 1.0` at renderer setup via `applyRendererContextOptions()`, and re-apply them on every preset change via `applyRendererQualityUpdate()`.

**One output transform, at the end of the post chain (#466 Phase A).** three applies `toneMapping` / `outputColorSpace` only when a material renders to the screen and includes the tonemapping/colorspace chunks — never into a render target. So on a post-processed frame these settings reach the image only through the chain's last step: the node `RenderPipeline`'s output transform (`renderOutput`, with `outputColorTransform` off while SMAA runs after it, so there is still exactly one). Every pass upstream — GTAO, god rays, bloom, hue/saturation, chromatic, vignette, rainbow — works on linear HDR. Two corrections keep the look the one tuned by eye:
- The vignette's `darkness` is decoded to linear (`linearVignetteDarkness`), so the grey it mixes toward stays the one tuned by eye.
- The chain scales bloom strength by `UNREAL_BLOOM_STRENGTH_SCALE` (3). The strengths were tuned on `UnrealBloomPass`, which multiplies by 3.0 internally; `BloomNode` doesn't.

### Pinned context attributes

These do not vary by preset (`SHARED_CONTEXT_ATTRIBUTES`, in `src/rendering/contextAttributes.ts` so the probe and the renderer can share them without an import cycle), but they are pinned rather than left to THREE's defaults so a version bump cannot move them silently:

| Attribute | Value | Why |
|-----------|-------|-----|
| `alpha` | `false` | Opaque game view. THREE r185 (as r168 and r178) always *requests* the GL context with `alpha: true`, so this drives `WebGLBackground` — the drawing buffer is cleared fully opaque instead of letting the page show through. |
| `premultipliedAlpha` | `true` | Not just compositing: `WebGLState.setBlending` picks premultiplied blend functions from this flag, so every transparent material in the game (splash, water, weather, VFX) is authored against `true`. Flipping it would change how all of them blend. |
| `depth` | `true` | Required by every 3D pass and by SSAO. THREE default. |
| `stencil` | `false` | THREE's default since r163. The post chain has no mask/outline pass, its targets are `stencilBuffer: false`, and the renderer asks `stencil: false` too; the default framebuffer only receives a fullscreen blit (#466 audit A). |
| `failIfMajorPerformanceCaveat` | boot-negotiated | Whatever the successful probe attempt asked for, replayed on the real context. `true` on a hardware machine (software GL must not silently boot and read as a shipped GPU), `false` on a degraded one and for the capture harness. Never preset-dependent. |
| `antialias` / `powerPreference` | fixed / boot-negotiated | `antialias` is `nodeRendererAntialias()` (`contextAttributes.ts`): `false` on every game Canvas, because every frame is drawn into the post chain's targets and the backbuffer only receives the final blit, so backbuffer MSAA bought no edge AA (#466 audit A). AA lives in the post chain (`aaTierFor`). `powerPreference` comes from the frozen envelope: `high-performance` on hardware, `default` in safe mode. Only a `tool` Canvas (the Level Editor, no post chain) keeps backbuffer MSAA. |
| `logarithmicDepthBuffer` | `false` (three's default; no longer set) | See *Depth precision* below. |
| `desynchronized` | not set | THREE r185's `WebGLRenderer` (as r168's and r178's) never forwards it to `getContext`, so setting it would be decoration. It is also the wrong trade here: it can tear and reorders readback, which `?screenshot=1` depends on. |

**Software-GL opt-out.** Visual smoke and CI run headless Chromium on SwiftShader, which *is* a major performance caveat — with the check on, the context request fails and the harness captures a black canvas. `isSoftwareRendererAllowed()` turns the check off for `?screenshot=1` / `?capture=1` (every visual-smoke shot already carries one) and for an explicit `?softwareGl=1`. Production never sets it.

## Boot-time graphics negotiation

**The context envelope is negotiated once, before R3F and Rapier mount, and frozen for the session.** `negotiateBootGraphics()` (`src/rendering/probeGraphicsCapability.ts`) runs in `App` before `<Canvas>` is rendered and returns a tier, an envelope, and the browser's own `statusMessage` if it gave one.

| Tier | How it is reached | Envelope | What the player sees |
|------|-------------------|----------|----------------------|
| `hardware` | the strict request succeeded (`failIfMajorPerformanceCaveat: true`, `high-performance`) | no backbuffer MSAA (the post chain owns AA), `high-performance`, caveat check on | Nothing — normal boot |
| `degraded` | that failed; the relaxed request (`failIfMajorPerformanceCaveat: false`, `powerPreference: 'default'`) succeeded | `default` adapter, caveat check off | Persistent **Safe Graphics Mode** badge |
| `unsupported` | neither produced a context | — | Static DOM screen; **no Canvas, no Rapier, no game** |

**The probe asks exactly what the renderer will ask.** `rendererContextAttributesFor(envelope)` reproduces three r185's own attribute object (unchanged since r168) — `alpha: true` (three hardcodes it), `depth`, `stencil`, `antialias`, `premultipliedAlpha`, `preserveDrawingBuffer`, `powerPreference`, `failIfMajorPerformanceCaveat` — and asks for `webgl2` only. This is load-bearing: a probe that requests *less* than the renderer can pass and then let the real request throw out of the `gl` factory, which is the original bug with extra latency. A test in `createRenderer.test.ts` pins the two attribute sets together.

On the node renderer's WebGL2 backend (the default whenever native WebGPU is not picked), three would build a smaller object of its own: r185 requests `antialias` (as `currentSamples > 0`, which is 0 whenever output needs its sRGB/tone-mapping frame-buffer target, i.e. always), `alpha: true`, `depth` and `stencil`, and drops `powerPreference`, `failIfMajorPerformanceCaveat` and `preserveDrawingBuffer` (r168 requested no attributes at all). So `createGameRenderer` does not let it ask: it calls `getContext('webgl2', webGLContextAttributesFor(params))` once, with the very object `THREE.WebGLRenderer` would build from the same parameters (`contextAttributes.ts`), and passes the result as `context`. Same antialias, stencil, power preference, caveat bit and capture-mode `preserveDrawingBuffer` as the probe. If the node renderer then fails to start on that context, `createGameRenderer` throws `RendererUnavailableError` (there is no classic-renderer rung to hand the context to). Tests in `createRenderer.test.ts` pin the TSL request to `rendererContextAttributesFor` for the hardware, safe and capture envelopes.

Native WebGPU (`auto` on a hardware adapter, or `?renderer=webgpu`) gets explicit parameters, `nativeWebGPURendererParameters()`, not WebGL attributes: `alpha: true` (WebGPUBackend's `alphaMode: 'premultiplied'`, the convention the materials are authored against; the clear is pinned opaque after `init()`), `powerPreference` for `requestAdapter` only (`'default'` → unspecified), `antialias` as renderer MSAA state, `stencil: false` (no node post pass uses it), no caveat flag, and `reversedDepthBuffer: true`. The renderer is the session's only `requestDevice()` caller; `gpuChores/noRequestDevice.test.ts` fails on any other call under `src/`. If WebGPU is unavailable, three's internal WebGL2 fallback builds its own context; that path is not probe-matched.

Each attempt runs on a throwaway `<canvas>` and releases its context immediately with `WEBGL_lose_context` — browsers cap live contexts per origin (8–16) and a leaked probe costs the game a slot for the whole session. The `webglcontextcreationerror` listener is attached before `getContext`, because `statusMessage` is the only real diagnostic the platform hands out.

When both attempts fail, one more bare `getContext('webgl2')` runs purely to classify the failure — the same distinction three draws between *"Error creating WebGL context with your selected attributes."* and *"Error creating WebGL context."*. It changes what the unsupported screen says (`attributes-rejected` vs `no-context`), not what happens next.

### Why not retry-and-remount

The obvious alternative ("catch the constructor throw, retry once at `low`") is rejected:

1. **A retry cannot know why it failed.** THREE wraps context creation in a generic `Error`. Hardware acceleration disabled, a blocklisted driver, a dead GPU process, headless, and the per-origin context limit are indistinguishable from an actual performance caveat, and only one of those is fixed by retrying at `low`.
2. **A retry *is* a remount**, and a remount unmounts `<PhysicsStage>` and re-initialises the Rapier WASM world — the exact failure mode live quality apply exists to remove.
3. **Relaxing the caveat check is not a software-rendering fallback on modern Chrome.** Chrome no longer hands out SwiftShader automatically; it is behind `--enable-unsafe-swiftshader` (this repo's own visual-smoke harness passes that flag). The second probe attempt is therefore understood as *"any context at all"*, not *"a software context"*. **Not yet confirmed on a real desktop Chrome with a live GPU** — see the open item in the PR.

### The preset no longer touches the context

`powerPreference` and `failIfMajorPerformanceCaveat` come from the frozen envelope and `antialias` is fixed, so `rendererContextCreationKey()` is **identical for all four presets** and a quality change cannot remount the Canvas. That is pinned by a test. The remount machinery stays for the cases that genuinely need it: a different envelope (capture harness / `?softwareGl=1`), a renderer-preference change, and the context-loss epoch.

The visible trade: `low` no longer turns MSAA off, because MSAA cannot be toggled on a live context. `low` still drops DPR to 1.0 and the shadow map to 512, which is the larger share of its cost. The honest fix for MSAA cost on a weak machine is a render scale, not a context teardown.

### Capture harness

Visual smoke, `?screenshot=1`, `?capture=1`, and `?softwareGl=1` **skip the probe entirely** and pin `CAPTURE_ENVELOPE`: `high-performance`, caveat check off. Headless Chromium on SwiftShader would otherwise probe as `degraded` and land on a different envelope from run to run. `isSoftwareRendererAllowed()` is still the single gate.

### `unsupported` renders a screen, not a game

When every attempt fails, `App` returns `<GraphicsUnsupported>` and never mounts the Canvas. R3F, Rapier's WASM world, the treadmill, and the audio graph all assume a renderer exists; mounting them anyway produced an infinite loader with no explanation. The screen states what failed, quotes `statusMessage`, and lists the two things a player can act on (enable hardware acceleration, update the driver).

### Safe Graphics Mode badge

`degraded` shows a persistent, dismissible badge (`SafeGraphicsBadge`), not a toast — the machine that triggers this is the least able to afford an animated overlay during boot, and a 4-second toast fired during a slow boot is a notification nobody sees. It reuses the `wasm-init-banner` visual language rather than adding a second notification system; the WASM banner's own logic is untouched. The badge is hidden in clean-test and capture runs.

**Acknowledgement persists, the tier does not.** Dismissal is stored in the device store (`watershed:safe-graphics-ack`; IndexedDB, `localStorage` as fallback — [`OFFLINE.md`](./OFFLINE.md)), so a player who has seen the explanation does not see it every load; the *tier* is re-probed every load, so a one-off driver hiccup does not downgrade anyone permanently.

### Boot-crash guard

`beginBootAttempt()` arms a `sessionStorage` record (`watershed:boot-failure`) before the Canvas mounts; `BootHealthSentinel`, inside the Canvas, clears it on the **first rendered frame**.

One frame, not sixty. A cold boot on a slow-but-healthy machine spends real time in shader compilation, WASM instantiation, and asset decode — gating on a frame *count* would clamp exactly those machines for being slow rather than broken. One drawn frame proves the context exists and the GPU drew, which is the only question this guard asks.

The record carries *why*, and only ever from evidence:

| Reason | Written by |
|--------|-----------|
| `no-frame` | armed at boot; never cleared, so the previous session mounted the Canvas and never drew |
| `context-lost` | `App`'s `webglcontextlost` handler |
| `renderer-throw` | the `gl` factory's catch, around `createGameRenderer` (including `RendererUnavailableError`, when neither node backend starts) |

A boot that starts with a record present skips the optimistic probe attempt, clamps quality to `low` after settings hydration (earlier and rehydration would put the persisted preset straight back), and the badge names the specific failure. Self-healing is tied to the record, not a timer: the next boot that draws a frame clears it. `sessionStorage`, not `localStorage`, because this is about the tab in front of the player; and no `beforeunload` clear, because a reload during a wedged boot is exactly the case it exists to catch.

## Live quality apply

Changing quality used to remount the Canvas, which tore down Rapier, the track treadmill, WASM SWE grids, audio, and the vehicle body just to flip DPR or shadow filtering. Now the split is by *what the attribute actually is*:

| Knob | Changes live? | Applied by |
|------|---------------|------------|
| DPR (`dprMax`) | Yes | R3F `dpr` Canvas prop + `RendererQualitySync` |
| Render scale (0.5–1.0 × `dprMax`) | Yes | `LODManager` frame-time valve → same `dpr` path |
| `shadowMap.enabled` / `.type` | Yes | R3F `shadows` Canvas prop + `applyRendererQualityUpdate()` |
| Per-light `shadow.mapSize` | Yes | `SceneLighting` (disposes the old shadow render target so it reallocates) |
| Tone mapping / exposure / color space | Yes | `applyRendererQualityUpdate()` |
| SWE grid/step budget | Yes | `sweQuality.ts` via `useQualityPreset()` |
| Post-processing intensity | Yes | already quality-gated |
| `antialias` / `powerPreference` / `failIfMajorPerformanceCaveat` | **No** | Context attributes — fixed or boot-negotiated once, so no preset can move them |
| `alpha` / `depth` / `stencil` / `premultipliedAlpha` | **No** | Context attributes, pinned |

**Consequence:** **every** quality transition applies live — `low` ↔ `ultra` included. No spawn pop, no WASM reload, no lost wipeout/ghost state, no context teardown. The player's only performance lever no longer costs them their run, which is the whole point.

**Adaptive LOD** (`systems/lod/adaptiveQuality.ts` / `stepAdaptiveQuality`) still stays inside the `medium` / `high` / `ultra` band and never auto-selects `low`, but the reason has changed. It used to be a hard constraint: auto-dropping to `low` remounted the Canvas during the start menu, fired `webglcontextlost` without a restore on the new element, and left the UI stuck on “Graphics paused — recovering…”. That cannot happen any more. What remains is a design call — `low` drops DPR to 1.0 and the shadow map to 512 (and LOD to its smallest budgets), a visible change of look rather than a tuning step, and the game should not choose it for the player during a rough patch. Widening the band is now a decision, not a repair.

The knob adaptive quality *does* get to move freely is the render scale, because it trades sharpness rather than lighting. The preset ladder now defers to it: it steps down only once the valve is floored, and up only once the valve is back at its ceiling.

`rendererContextCreationKey()` is the single place that decides this: it serializes exactly the creation-only attributes, and `buildCanvasIdentityKey()` composes the Canvas `key` from that plus renderer preference and the context-loss epoch. The quality preset is deliberately absent from the key.

### Why a scene walk on shadow changes

`RendererQualitySync` does more than assign `shadowMap.type`. THREE bakes the `SHADOWMAP_TYPE_*` define into each compiled program, and its `needsProgramChange` check in `setProgram` does **not** include the shadow map type — so flipping shadows on ↔ off (or, before #574 E.2, `basic` ↔ `soft`) keeps rendering the old programs. `shadowMap.needsUpdate` only re-renders the shadow *maps*; it recompiles nothing. `applyRendererQualityUpdate()` therefore walks the scene and marks every material `needsUpdate` when the shadow configuration (or tone mapping) actually changed — and skips the walk when only DPR moved.

Per-light shadow map size has the same class of problem: `light.shadow.mapSize` is inert once the render target exists, because THREE allocates it on the first shadow pass and never reallocates. `SceneLighting` disposes the old map so the next pass rebuilds it at the new size.

Per-light shadow map sizes in `SceneLighting` follow the same contract: `deriveRendererContextOptions(quality)` drives `castShadow` and `shadow-mapSize`, with `LODManager.QUALITY_SETTINGS.shadowMapSize` kept as an aligned static fallback (ultra table stores the 4096 retina max; live path is DPR-aware). The configured size is also stored via `getRendererShadowMapSize()` for diagnostics and tests.

### Changing preset keeps what it compiled (#668 B)

A preset change used to throw away the previous preset's graphs and GPU resources, so going back compiled them again: 18–30 programs on the second walk through `medium → low → ultra → high`, depending on the map. Each family now keeps what it built, and `pnpm test:perf-trace` gates the second walk at **0** (`presetMaxCompiles`, `verification/perf-baselines/tolerance.json`).

| What changed with the preset | What was compiled again | Now |
|---|---|---|
| Post structure (bloom, AA tier, AO, god rays) | bloom, SMAA, render-to-texture, GTAO and output programs: `NodePostPipeline` rebuilt one graph in place | One graph and `RenderPipeline` per structure, built once; the one left behind parks its targets at `PARKED_SIZE` (32²) |
| The scene pass itself (0 ↔ 4 samples; with or without motion) | the whole pipeline (`nodeDriver.ts`) | One `NodePostPipeline` per kind; the one that writes motion also serves `none` and `smaa` |
| Splash particle budget | the splash and mist kernels and materials | One field per `maxInstances` (`useKeyedResources`); emptied (`reset`) when it comes back, so nothing hangs mid-air from before |
| Waterfall density | the spray kernel and material: an effect disposed it while it was still drawn | One field per size; a density change only rescales the droplets |
| Visual water field size / driver | the field's kernel, the spray field | One per `size:driver` and per spray capacity; a field coming back starts from cleared history |

The cost is memory that is small beside the scene: parked post targets, and one particle buffer or water field per size the session has used. Two harness details matter when reading the count. `__watershed.rendererPrograms` numbers each pipeline object, so a program released and compiled again is counted even though its name is unchanged. And three 0.185 finishes BloomNode's high-pass and composite materials on a graph's second frame, so the walk draws two frames at each preset.

## Adaptive render scale

**A 0.5–1.0 multiplier on the preset's DPR ceiling, driven by measured frame time, applied live.** Pure valve math in [`src/rendering/renderScale.ts`](../../src/rendering/renderScale.ts); driven once per sampling tick by `LODManager`; stored on `GameState.renderScale`; applied through the R3F `dpr` prop (`App`) and `setDpr` (`RendererQualitySync`).

This is the honest answer to MSAA cost on a weak machine. `antialias` is a context-creation attribute, fixed for the session since boot negotiation (#405), so `low` cannot turn MSAA on or off — and it should not, because doing so would mean a Canvas remount and a Rapier teardown mid-run. Rendering fewer pixels costs no context and no run.

| | DPR ceiling (`dprMax`) | Render scale |
|---|---|---|
| What it is | static per-preset ceiling | live multiplier on that ceiling |
| Who moves it | the quality preset | measured frame time |
| Range | 1.0 – 2.0 | 0.5 – 1.0, in 0.1 steps |
| In the Canvas key? | no | **no** — pinned by a test |

### The ladder

One condition, two stages. Both thresholds are the frame-time form of the lines the preset ladder already draws at `targetFPS - 10` (50 FPS = 20 ms) and `targetFPS + 5` (65 FPS ≈ 15.3 ms):

| Stage | Trigger | Hysteresis | Effect |
|-------|---------|-----------|--------|
| Valve closes | frame time > `1.2 × budget` | 2 ticks | `renderScale -= 0.1`, down to 0.5 |
| Preset steps down | same, **and** valve at 0.5 | 3 ticks | `high → medium` (never to `low`) |
| Valve opens | frame time < `0.92 × budget` | 3 ticks | `renderScale += 0.1`, up to 1.0 |
| Preset steps up | same, **and** valve at 1.0 | 2 ticks | `medium → high → ultra` |

### What "frame time" means (#466 Phase B)

Not rAF time. On a vsync-capped 60 Hz display rAF sits at ≈16.7 ms however light the frame is, and that never gets under the 15.3 ms open line. Before #466 a closed valve stayed closed, and the preset ladder could never step up either. Each tick now reads one window from `summarizeFrameWindow` ([`frameWork.ts`](../../src/rendering/frameWork.ts)):

| Source | When | Valve reads |
|--------|------|-------------|
| `gpu` | a GPU timer exists ([`gpuTimer.ts`](../../src/rendering/gpuTimer.ts): three's `trackTimestamp` on the node renderer — the WebGL2 backend resolves it through `EXT_disjoint_timer_query_webgl2`, native WebGPU needs `timestamp-query`) | mean of `max(gpuMs, cpuWorkMs)` |
| `cpu` | no GPU timer (Safari, many Android GPUs) | mean CPU work: from R3F's `addEffect` to its `addAfterEffect`, so post is included and vsync idle is not |
| `raf` | no GPU timer **and** rAF misses the slow line, or `FrameWorkTimer` not mounted | mean rAF interval, the pre-#466 behaviour. CPU work can't see a GPU-bound frame, but a missed vsync can |

`FrameWorkTimer` is always mounted (`Experience.tsx`). The `?debug=1` panel shows both "CPU work / frame" and the GPU row, which is labelled with its source; without a timer it reads "CPU fallback — no GPU timer". FPS on the HUD and panel stays rAF-based, because that is what the player sees.

**The valve shrinks the scene render, not just the blit.** `setDpr` → `renderer.setPixelRatio` resizes the drawing buffer, and the node post chain draws its scene pass into a viewport of `renderScale` of that target (`renderScaleViewport.ts`, `setRenderScale` on the pipeline), so GTAO, god rays and bloom read the shrunken region too. What comes back up is not a plain bilinear upscale: High and Ultra resolve it against a full-size history, and every tier sharpens it ([Temporal AA](#temporal-aa-and-upscaling-669-a)). A step keeps that history.

Resolution gives first because it is the cheap, reversible trade; the preset changes shadow filtering and map size, which is a change of *look* and should stay rare. Opening the valve is slower than closing it (3 ticks vs 2) — giving pixels back is what re-loads the GPU, so an eager open is how a valve starts oscillating. Between the two thresholds is a dead band where nothing moves.

`stepAdaptiveQuality` treats an **omitted** `renderScale` as "this system has no valve" and keeps the pre-#419 preset-only ladder; passing `RENDER_SCALE_MAX` is the opposite statement — a valve that is currently wide open, i.e. the one with the most room to close — and does defer the preset. Two different claims, deliberately not collapsed into one default.

### What the valve does not touch

- **Shadow map size.** Keyed off the raw `devicePixelRatio`, never the valve: closing it for a rough patch must not reallocate every shadow map.
- **`rendererContextCreationKey()`.** The valve moves several times a minute on a struggling machine. A key that moved with it would remount the Canvas — and re-initialise Rapier — every time frame time wobbled. Pinned by `deriveRendererContextOptions.test.ts`.
- **`ULTRA_DPR_CEILING`.** Raising the ceiling is not a substitute for the valve, and the valve is not a licence to raise the ceiling.
- **The persisted settings.** `renderScale` is runtime state on `sessionStore`, not a `GameSettings` field: the player never picks it, and a rough patch on one session must not follow them onto a machine, a driver, or a map that no longer needs it. It does survive `resetGameState()` — the valve describes the machine, not the run.

### Where it is pinned open

- **Capture harness** (`?screenshot=1` / `?capture=1`), for the same reason it pins `CAPTURE_ENVELOPE` rather than probing: headless Chromium on SwiftShader is slow by construction, and a valve that closed mid-run would re-render every visual-smoke shot at a different resolution and move every baseline. There the scale is passed to `stepAdaptiveQuality` as `undefined`, so the preset ladder keeps the pre-valve behaviour those baselines were taken against instead of deferring to a valve that can never close.
- **Adaptive scaling off** (`enableAdaptive={false}`, debug panel, tests) — the valve is an adaptive instrument, so switching adaptive off hands full resolution back rather than freezing the last measurement.
- **The Level Editor** (`deriveEditorContextOptions`), which never mounts `LODProvider` and pins `high`. An authoring tool wants the default look.

The current position is visible in the `?debug=1` panel's Renderer section (`0.80x · DPR ≤ 1.6 (high)`), amber whenever the valve is closed.

## Benchmark (#683 A)

CI draws on a software renderer, so no job can say how fast a real GPU is. The game can: Options → Graphics →
**Run benchmark** reloads the page as `?bench=1`, which runs by itself (60 to 90 s where every preset holds; longer
where the scale has to close), ends in a report to copy, and offers a preset. Code in `src/bench/`, a lazy chunk that is
not precached; `pnpm test:bench-smoke` walks it in CI as `?bench=quick`, whose numbers mean nothing.

For a report from each backend, open `?bench=1&renderer=webgpu` and `?bench=1&renderer=webgl`.

**What is drawn.** `benchPlan.ts`: the waterfall seen from its splash pool, a storm over the pond, the slot canyon and
the delta's open water. The camera flies the centreline out and back at 12 m/s, by the clock, so every preset and build
meets the same view. Map, seed, launch hour, weather, vehicle and field of view are fixed; the camera shake is left out.
A change to any of this makes old reports incomparable: bump `BENCH_VERSION`.

**It is an ordinary run**, not a scripted one (which steps the water on the main thread and would report a CPU cost no
player pays) and not `?screenshot=1` (which pins the backend and turns temporal AA off). Only the body and the camera are
held (`benchStage.ts`). The player's own comfort settings stay: reduced motion turns temporal AA off, and the AA column
shows it.

**What is measured**, per pose and preset (`benchRun.ts`):

| Column | |
|--------|--|
| FPS, 1% low, Frame ms | Frames as shown, at render scale 1.0. Never above the display's rate, so compare GPU ms between builds |
| GPU ms | The renderer's own timestamps (`gpuTimer.ts`); `n/a` where the browser gives none |
| CPU ms | Main-thread work per frame (`frameWork.ts`) |
| Scale held | The render scale at which the valve would come to rest, by the valve's own reading of a frame window (*What "frame time" means*); `<0.5`: not even at its floor, and the presets above are then skipped at that pose |
| AA, Size | The tier the post chain committed to, and the drawing buffer |

Frames count only once the preset has stopped compiling programs; a cell during which the tab was hidden is taken again.

**The recommendation** is the best of Low / Medium / High that holds a render scale of at least 0.8 in every pose. Ultra
is measured and never recommended: it is the ladder's, not a setting.

**The report stays with the player.** Nothing is sent; it names the graphics adapter and the size of the picture and
nothing else of the machine. The page saves nothing its runs do (`holdStoreWrites`), only the preset if it is accepted.

**The waterfall's frame rate** on a real GPU is still to be filled in here from a report; the target is ≥ 55 FPS.

## Depth precision: reversed-Z on native WebGPU (#609)

**Logarithmic depth stays off** — it needs log-depth chunks in every material and defeats early-Z. The `LOGARITHMIC_DEPTH_BUFFER_ENABLED` constant is gone; nothing sets the flag.

**Native WebGPU renders reversed-Z** (`reversedDepthBuffer: true`, `reversedDepthFor('webgpu')` in `rendererApi.ts`): near maps to 1 and far to 0 in a float depth buffer, so precision is spent at range rather than in the first metre. three flips the projection matrix, the depth compare, the clear value, frustum culling, render-list sorting and the shadow compare with it; `perspectiveDepthToViewZ` (the node AO fade) reads the renderer flag. The god-ray march compares `abs(depth − depth)`, which a flip leaves unchanged.

**The WebGL2 backend stays forward-Z.** three's WebGL2 node backend can reverse depth through `EXT_clip_control` (`ZERO_TO_ONE`), but r185's `getViewPosition` — used by GTAO and `denoise()` — still unprojects WebGL depth as `depth * 2 − 1`, so the AO would reconstruct wrong positions. Revisit when three handles the reversed WebGL case there.

What reversed-Z buys (shadow near/far retune, removing coplanar-surface offsets) needs a GPU capture to confirm before any of those offsets go; none was changed here.

## Quick Start

| URL param | Actual backend | Use case |
|-----------|----------------|----------|
| (none) / `?renderer=auto` | `WebGPURenderer`: native WebGPU on a hardware adapter, WebGL2 backend otherwise | Production path (#609) |
| `?renderer=webgl` | `WebGPURenderer` (WebGL2 backend) | Force the WebGL2 backend |
| `?renderer=webgpu` | `WebGPURenderer` (native WebGPU) | Skip the `auto` heuristics (crash guard, capture, fallback adapter); three still falls back to WebGL2 with no adapter |
| `?screenshot=1` or `?capture=1` | (any) | Enables `preserveDrawingBuffer` and allows software GL, for the visual-smoke harness only |
| `?softwareGl=1` | (any) | Allows software GL (SwiftShader) without enabling capture mode |

Examples:

```
http://localhost:3000/?renderer=webgl
http://localhost:3000/?debug=1&renderer=webgl&wireframe=1&physicsDebug=1
http://localhost:3000/?screenshot=1
```

## GPU loss recovery (WebGL context, WebGPU device)

`App.tsx` routes every renderer through [`gpuLossRecovery.ts`](../../src/rendering/gpuLossRecovery.ts) (`attachGpuLossHandlers`), and detaches the previous canvas's handlers when the next renderer comes up:

- **WebGL2** (the node renderer's WebGL2 backend): `webglcontextlost` (with `preventDefault`) and `webglcontextrestored` on the canvas. On loss a minimal "Graphics paused — recovering…" toast appears and `bootCrashGuard` records `context-lost`. On restore the Canvas remounts via an epoch counter in its React `key`.
- **Native WebGPU** (#466 Phase C): three's `renderer.onDeviceLost`. A lost `GPUDevice` never comes back, so `device-lost` is recorded and the epoch bumps at once; the new renderer requests a new device. three's default handler still runs and logs. three already ignores `reason: 'destroyed'`, which is its own disposal, so an intentional remount can't loop.

Run state is Zustand outside the Canvas, so it survives either remount. **Simulate:** `?debugGpuLoss=1` exposes `window.__watershed.loseGpu()`. On WebGL it calls `WEBGL_lose_context` (restoring after 1 s). On WebGPU it calls `device.destroy()` and then reports the loss through the same hook, because three filters out a `destroyed` loss. `pnpm test:visual-smoke` runs both legs (`checkGpuLossRecovery` in `verification/visual_smoke.mjs`, #576 C.5): it forces a WebGL2 context loss and, when a hardware adapter exists, a native-WebGPU device loss, and requires a *new* canvas to draw frames again (`report.gpuLoss`). Without an adapter (SwiftShader) the device-loss leg is skipped; `VISUAL_REQUIRE_WEBGPU=1` turns that skip into a failure on a real-GPU machine.

## In-chain anti-aliasing (#466 Phase C, #576 C.1)

The canvas's `antialias` is fixed at context creation, and since #466 audit A it is `false` for the game: with post on it would only multisample the final fullscreen quad. The scene renders into the post pipeline's own scene-pass target, so edge AA lives in the post chain, keyed off the post quality and switched live with no remount. There is one mapping, the same on native WebGPU and on the WebGL2 backend: `aaTierFor(quality)` gives the tier, `aaSceneSamples(tier)` the scene target's sample count (`postFrameParams.ts`).

| Post quality | Tier | Scene pass | After the output transform |
|---|---|---|---|
| low | `none` | `samples: 0` | — |
| medium | `smaa` | `samples: 0` | `smaa(renderOutput(color))`, with `outputColorTransform` off, so there is still one transform |
| high / ultra | `traa` (#669 A) | `samples: 0`, jittered, plus a motion output | — (resolved before everything else; see *Temporal AA* below) |
| high / ultra without history | `smaa` / `msaa4` | `samples: 0` / `samples: 4` (`MSAA_SCENE_SAMPLES`) | as `smaa` / — |

"Without history" is `temporalAaAllowed()` (`temporal/temporalGate.ts`): off under `?screenshot=1` / `?capture=1`, because a baseline is one frame, and under reduced motion. `?taa=1` and `?taa=0` override it. Which presets ask at all is `EffectPresence.temporalAA`.

SMAA runs on display-referred colour, after the output transform. The node renderer's own output target stays single-sampled whatever the tier (`nodeRendererAntialias()` is false for the game): it only ever receives the pipeline's final fullscreen quad.

**`msaa4` on both backends, and GTAO / god-ray depth.** `msaa4` used to be mapped to SMAA on the node path, on the belief that GTAO and the god-ray march could not read a multisampled depth texture on native WebGPU. Reading three 0.185 says they can: `PassNode.setup` (three's `nodes/display/PassNode.js`) sets `renderTarget.samples` from the `samples` option. On the WebGL2 backend `WebGLBackend._resolveRenderTarget` blits colour *and* depth into sampleable textures (`resolveDepthBuffer` is true), so the depth the passes read is a plain resolved texture. On native WebGPU the depth texture stays multisampled and is read as `texture_depth_multisampled_2d` through `textureLoad` at sample 0 (`WebGPUUtils.getTextureSampleData`, the WGSL node builder), which is valid for GTAO and the god-ray march. **This is established by unit tests (`nodeDriver.test.ts`, `postFrameParams.test.ts`: tier → sample count, the pipeline per sample count) and by that source reading; no GPU run has measured `msaa4` on either backend.** In particular its cost per tier and its look on a real adapter are unmeasured: read the debug panel's GPU row (#466 Phase B) per tier on a real GPU. 

**Tier hysteresis (#466 audit A).** The driver commits a new AA tier only after it has been asked for `AA_TIER_HOLD_FRAMES` (90) frames in a row (`createAaTierLatch`, `postFrameParams.ts`; unchanged). The sample count belongs to the scene pass's render target, so a change that crosses 0 ↔ 4 samples (`smaa` ↔ `msaa4`, or `none` ↔ `msaa4`) moves to the pipeline for that count, built the first time it is asked for (`nodeDriver.ts`); `none` ↔ `smaa` only switches structure. So does a scene pass that starts writing motion: the first `traa` builds a pipeline, and that one then serves `none` and `smaa` as well, so the adaptive High → Medium drop keeps every scene program (it also keeps paying for the motion attachment until the page reloads). The adaptive valve can wobble across the Ultra ↔ High boundary exactly when frame time is already bad, which is what the latch is for.

### Temporal AA and upscaling (#669 A)

`src/components/postProcessing/temporal/`. Each frame the camera moves by a sub-pixel offset (Halton 2, 3, sixteen long, in the *valve's* pixels), and `temporalResolve.ts` blends the scene into a full-size history. With the render-scale valve closed that blend is the upscaler: at 0.5 each output pixel still collects samples of its own.

| Step | Where | Notes |
|---|---|---|
| Jitter | `temporalScene.ts` | Written into the projection matrix around the draw and restored bit for bit, so nothing outside the draw sees it. Skipped on the one frame three converts the camera to its coordinate system |
| Motion | `sceneMotion.ts`, `objectMotion.ts` | A second scene output, `motion` (RGBA16F): NDC motion, a reactive amount, coverage. No material is edited |
| AO | the pipeline | Multiplied in *before* the resolve, into a target of its own: it is computed from jittered depth, so it has to be averaged with it |
| Resolve | `temporalResolve.ts` | 3 × 3 reconstruction, nearest-depth motion, YCoCg variance clip, Catmull-Rom history, disocclusion by distance. Trace span `post:temporal-resolve` |
| Everything else | unchanged | Bloom, god rays, depth of field and the grade read the resolved frame |

**Why not three's nodes.** three 0.185 ships `TRAANode`, `TAAUNode` and `VelocityNode`; all three were read before this was written.

- `VelocityNode` reprojects `positionPrevious`, which never sees a material's `positionNode` (water, every VFX sheet) or a pre-instance edit (foliage sway), so a displaced surface reports its own displacement as motion. The decoration pools re-sort their slots, so last frame's matrix of slot 12 is another tree. And asking for it copies every instance buffer every frame. Here one matrix per object, `V′·M′·M⁻¹·V⁻¹`, composed in doubles on the CPU, takes the *displaced* view position back to the previous frame.
- `TAAUNode` compares raw depth as forward-Z; native WebGPU here is reversed. It also takes the scene to fill its whole target, and the valve does the opposite: it moves a viewport inside fixed targets so that a step allocates nothing.
- An MRT output *named* `velocity` switches those instance copies on, hence `motion`. That name is also what makes three refresh every object's uniforms each frame, which is needed here too, so the pass asks for it through `scenePass.contextNode` instead.

**What motion cannot say: the reactive amount.** Foam scrolls over a still sheet, a GPU particle drifts inside one draw, a mist billows in the fragment. `setMotionReactive(material, 0–1)` (`materials/tsl/motionReactive.ts`) says how much of a look travels that way, and the resolve keeps that much less history. Water is `WATER_SHADER.MOTION_REACTIVE`; GPU particle meshes set their own; sprites and blended sheets with an authored graph default to 0.6; a pool whose instances move (`countInstanceMove`) is reactive in the frames they do. The output blends as the material does, so a mist at 5 % opacity leaves the wall behind it its own motion. **A new material that animates without moving its object needs `setMotionReactive` if it is opaque.**

**One set of programs.** A program includes every output of the pass it is drawn in, so any other pass that draws the scene without `motion` needs its own copy of nearly every material: the planar mirror did, 38 more programs in the first 3 s of the scripted meander. The driver publishes the live scene pass's outputs (`rendering/scenePassOutputs.ts`) and `WaterReflection` writes the same ones into a target with a second, unread attachment. **A new pass that draws the run's scene should do the same.** The menu warm-up skips its `compileAsync` step under `traa`: three builds those graphs between frames, against the menu's outputs, and the warm frame compiles the right ones. Over boot and the first 3 s that is 98 programs, against 103 before temporal AA.

**Sharpening.** The scene's upscale goes through RCAS (`sharpen.ts`), inline, in the pass that is drawing anyway. The strength is a uniform (`sharpnessFor`): exactly 0 on the spatial tiers with the valve open, which leaves the frame untouched, full from 0.7 down, and a light constant amount on `traa`. The valve therefore never changes a graph.

**Gate.** `pnpm test:temporal-aa` runs both backends on SwiftShader: motion against rays cast on the CPU (within 0.05 px, displaced and instanced surfaces included), still and moving frames against 16× supersampled ones at render scale 1 / 0.7 / 0.5, what is left behind a moving object and in a scrolling pattern, and a camera cut. Cost and look on a real adapter are **not** measured: read the debug panel's GPU row and the `post:temporal-resolve` span.

**Whole-frame `renderer.info`.** three resets `info.render` inside every `render()` while `info.autoReset` is true, and the post chain renders several passes a frame, so readers saw the last fullscreen quad. `FrameWorkTimer` attaches `frameRenderInfo.ts`: `autoReset = false`, one `info.reset()` before any `useFrame`, a snapshot after the frame. The debug panel's calls / triangles read the snapshot. The Level Editor (no `FrameWorkTimer`) keeps three's per-render reset.

**Rock texture anisotropy.** `applyRockSampling` (`ktx2Textures.ts`) sets repeat, the 4×8 tiling and `min(gpuMax, 8)` anisotropy (4 on `low`) on both the JPG and KTX2 paths. It follows the settings preset, not the adaptive one: an anisotropy change re-uploads the texture.

### High → Medium drop: measured, then removed at the source (#574 E.2)

Everything in this section describes the tiered shadow types before #574 E.2. Medium now uses the same `PCFShadowMap` as High, so the drop no longer changes `SHADOWMAP_TYPE_*` and the 21–24 `SHADOWMAP_TYPE_BASIC` links below have no cause left. Same trace, same box (headless SwiftShader, 480×270), 2026-11-19: `main` @ ff6a7ce linked **17** programs on the drop, all `SHADOWMAP_TYPE_BASIC`, and drew no frame in the 6 s window after it; with E.2 the drop links **6**, all `SHADOWMAP_TYPE_PCF` — the same count as the steady-High window before it (segment streaming, not the preset). The history stays because the prelink finding (program keys that differ where the source does not) is still unexplained.

`verification/quality_drop_trace.mjs` (needs `pnpm preview`) boots a live run at High with the adaptive step-down off (`?spawnProfile=1`), lets the menu warm-up run, then writes `medium` through the screenshot harness's `setQuality` — what the adaptive ladder writes — and records every `linkProgram` and rAF interval. Headless SwiftShader (no `KHR_parallel_shader_compile`), three runs each, `main` and #534 E alike: the drop links **21–24 programs**, all `SHADOWMAP_TYPE_BASIC`, inside **one 5–7 s frame**; no program is deleted around it. Phase E does not change this — it rebuilt the post chain, not the shadow-type switch.

A prelink was tried and measured before being dropped: `compileAsync` of the live scene under the new shadow type, with the switch committed after it (and the Canvas `shadows` prop pinned to the committed mode, since R3F re-applies it on every Canvas render). It linked 28–30 programs ahead of the switch and the draw still linked 23: two are the shadow pass's `MeshDepthMaterial`s, which `compile()` never builds, and the rest have shader source identical to a program the prelink had just linked — their three program keys differ in something that never reaches the source. Finding that key part (an unminified dev build that logs `getProgramCacheKey` on both paths) is the next step; until then the drop is a known stall. Note for that work: r185 keeps every program a material has used (`materialProperties.programs`, released only on `dispose`), so a variant linked once is never relinked for the same material.

## Shader warm-up (#466 audit B)

While the menu is up, `experience/ShaderWarmup.tsx` compiles the programs the first seconds of a run need (code in the lazy `shaderWarmupRun` chunk):

1. (Not under `traa`, see *Temporal AA*.) `compileAsync` of one object per material variant (`shaderWarmupRecipes.ts`: canyon floor / wall river surfaces, river / rock / tree surface graphs, water with and without the SWE flow map, weather, splash bow wave, standard and basic shapes) against a warm target scene — the live scene's lights, cloned, and the run's linear fog. The menu has no scene fog, and fog is baked into every program that reads it.
2. One warm frame through a throwaway node `RenderPipeline` from the same `createNodeDriver` the run uses (#576 A.3), drawn from a `useFrame` so R3F's own menu render overwrites it before it is presented: the post passes, the shadow pass's depth materials, and the post-target variants of the recipes and of the menu's own objects (cloned). It is released once the run's own pipeline has drawn (the 3 s window below closes) because its targets are canvas-sized.

Both run under a render target (three bakes `NoToneMapping` + linear output into anything drawn into a target, which is every scene draw on the post path) and once per shadow mode the preset can reach in one adaptive step (`warmupShadowModes`: one mode on every preset since #574 E.2, as every tier and its adaptive step down share `soft`). The warm objects and the pipeline are held for the session — three refcounts programs per material, and dropping the last holder destroys the program. Off under scripted input unless `?warmup=1`.

**Counting (#555 A.3).** Programs are counted through `rendering/programCount.ts`: the node renderer's pipeline cache (three keeps no program list there; on the WebGL2 backend each render pipeline is exactly one `createProgram` + `linkProgram`, so the unit is a link — `info.memory.programs` counts shader stages and is not used). The numbers land in the `shaderWarmup` debug tap (`window.__watershed.shaderWarmup` under `?screenshot` / `?debug`); `?debug=1` logs the leftovers by name or key, the long tail of per-prop variants. `pnpm test:warmup-report` (`verification/shader_warmup_report.mjs`; its own `warmup-report` CI job) boots the scripted meander run `WARMUP_RUNS` times (default 3) with `?warmup=1` — scripted pages skip the warm-up otherwise — clicks Start, steps 3 s of sim time (a frame drawn every 6 sim frames), and gates the **worst** run. First measurement (SwiftShader, meander, default quality), the cost Phase B moved onto every boot:

| Backend | Warm objects | Warm programs | Warm ms | Warm frame | First 3 s |
|---|---|---|---|---|---|
| TSL (WebGL2) | 62 | 40 | 10,067 | — (node path had no warm frame) | **731** |

The node renderer builds a pipeline per material × render-state variant, its warm-up covered few of them, and its post pipeline was not warmed at all. (For scale, the retired GLSL path linked 53 programs in the same window on that first run, and 19–20 after its own warm frame; that comparison is history, not a target.)

### Where the 731 came from (#576 A)

Measured by recording every `linkProgram` (with its vertex and fragment source) and every new node pipeline (with its material, object and render target) on the same scripted meander, SwiftShader. The first 3 s linked 743 programs: **730 distinct vertex shaders over 57 fragment shaders**.

1. **One program per `InstancedMesh` (674 of them).** r185's `createInstanceMatrixNode` (`nodes/accessors/Instance.js`) puts an InstancedMesh's matrices in a uniform buffer whenever `count × 64 B` fits under `getUniformBufferLimit()` — every decoration layer here — and `GLSLNodeBuilder` names that block after the buffer node's id (`uniform NodeBuffer_120884 { mat4 buffer120884[49]; }`). Two meshes sharing one material emit different vertex source, so the node renderer, whose pipeline cache is keyed by source, compiled each mesh on its own. With the block name and size taken out of the source the 743 links are 58 distinct programs. Fix: `rendering/sharedInstancePrograms.ts` reports a limit of 0 on the node renderer, so every InstancedMesh takes three's other path, the matrices as four interleaved instanced `vec4` attributes named by index — what `THREE.WebGLRenderer` does for every InstancedMesh. In r185 the limit has three readers, all instancing size switches (`Instance.js` twice, `RangeNode.js`); `sharedInstancePrograms.test.ts` pins that against the real bundle. **731 → 57.**
2. **No warm frame on the node renderer.** The post pipeline (GTAO, bloom high pass / blurs / composite, the RTT copies, SMAA's three passes, the output quad) and the shadow pass's depth materials were first built by the run. Fix: the node renderer draws the warm frame through a real `RenderPipeline` (step 2 above): +30 programs at the menu. **57 → 46.**

What is left (46):

- **Same material, different uniform layout.** Every one of the leftovers sampled (four) is a program for a material the warm-up did build, whose source differs only in uniform numbering and order: the run's declares an extra `vec3` uniform ahead of the matrices (`vec3 nodeUniform91` where the warm program has `mat4 nodeUniform30`), and the lights node's cache key differs between the warm target scene and the run (`LightsNode.getCacheKey()` 7704778411381008 vs 7749388727605348). The likely cause is the light set: the warm target clones the menu's lights, the run has the pooled scene lights (`sceneLightPool.tsx`) — the issue's second hypothesis. Matching the warm target's lights to the run's pool is the next step.
- **Materials the recipes do not build** (critters, mist, foliage cards with their own attribute sets) — the long tail.
- **One rebuild of the post chain** when the adaptive valve steps the preset down on SwiftShader: `BloomNode` and `DenoiseNode` each carry `uniformArray`s, which compile to uniform blocks named by node id like the instance matrices, so a fresh pass node means fresh source for every pass downstream of it (about a dozen programs). A shared kernel per pass, or stable buffer names in the GLSL builder, would remove it.

| Run | Warm programs | Warm ms | Warm frame | First 3 s |
|---|---|---|---|---|
| TSL (WebGL2), before | 27 | 1,307–1,527 | — | **731** |
| TSL (WebGL2), after | 27 | 1,151–1,408 | 30 | **46** |

`test:warmup-report` fails when the worst run compiles more than 80 programs in the first 3 s (`WARMUP_MAX_FIRST_RUN`), when the node compile step takes over 5 s (`WARMUP_MAX_WARM_MS`), or when a run cannot be measured. Without `KHR_parallel_shader_compile` (SwiftShader has none) the node WebGL2 backend reads `LINK_STATUS` inside `compileAsync` (`WebGLBackend._completeCompile`), so Warm ms is the link time of its 27 programs; a CPU profile of the window puts the node builder's JS at a few hundred ms and the rest in the driver. The issue's < 1 s target is not met on SwiftShader; the 5 s ceiling is a regression guard against the 10 s this step used to take.

The harness also waits for Start to re-arm before clicking it: the node warm frame can start a load after the button first armed, and Start is gated on the loading manager (`bootReady`), so a click in that window was silently dropped (about half the runs on this box before the wait).

`soft` shadows are `PCFShadowMap` now (`shadowMapTypeFor`): r185 deprecates `PCFSoftShadowMap` and rewrites it to PCF, with a warning, on every shadow pass that finds it — the image was already PCF. Asking for it also meant anything compiled outside `render()` saw a type no frame uses.

## Real `three/webgpu` types, KTX2 rock textures (#466 Phase D)

- **Typecheck.** `pnpm typecheck` resolves `three/webgpu` and `three/tsl` to three's real declarations (`@types/three`). The 266-line double in `src/rendering/__mocks__/threeWebgpu.ts` is now a vitest alias only (`vitest.config.ts`), and `tsconfig.typecheck.json` excludes `__mocks__`. Turning the real types on surfaced 231 errors, all of them typing: undimensioned uniforms, `attribute()` without a type argument, and Fn params typed `ReturnType<typeof vec2>`. They were fixed with the shared aliases in `src/materials/tsl/nodeTypes.ts` (`Vec2Node`, `FloatUniform`, …). No shader changed. A new TSL API you call has to exist in three, not just in the mock.
- **KTX2.** Rock031 ships as KTX2 too (`public/textures/`, encoded by `scripts/build-textures.mjs` with the pinned KTX-Software `ktx` (`textures/KTX_VERSION`, installed by `scripts/ktx-pinned.sh`; dev-only, outputs committed, `pnpm check:textures` in CI holds them to their sources byte for byte), with three's Basis transcoder taken from KTX2Loader's own `new URL('../libs/basis/…', import.meta.url)` — a hashed asset locked to the installed three (it used to be copied to an unhashed `public/basis/`, which also shipped the 527 kB wasm twice). `TrackManager` and `BootAssetPreloader` load KTX2 when `shouldUseKtx2(gl)` (`src/rendering/ktx2Textures.ts`) finds a compressed target format, and the JPGs otherwise. Desktop VRAM for the set goes from 28 MB to 7 MB; see `ALLOCATION_BASELINE.md`. Rows are stored bottom-first, so KTX2 (`flipY` false) and JPG (`flipY` true) sample identical texels at identical UVs. A headless check against the JPGs gave mean abs error 1–6/255 unflipped, against 10–24 flipped. Don't encode normals with `--normal-mode`: it repacks to RGB=X, A=Y. Rock031 is the only set: every biome samples it under its palette. The three ambientCG sets #597 added (Rock058, Rock029, Concrete034) were never sampled by any biome and were removed (#668 D); their sources are in git history.

## Three's internals: one adapter, and bumping three (#623 C)

Everything the app reads from three's private or unstable renderer surface goes
through `src/rendering/threeInternals.ts`. ESLint (`THREE_INTERNALS` in
`eslint.config.js`) bans these reaches anywhere else in `src/`: `._nodes`,
`._pipelines`, `._onChangeCallback`, `.backend.state` / `.device` /
`.isWebGPUBackend`, and any `._*` on `renderer` / `gl`. Today the adapter holds:

| Adapter function | Reaches (three 0.185) | Used by |
|---|---|---|
| `isNativeWebGpuBackend` | `renderer.backend.isWebGPUBackend` | createRenderer, rendererState, gpuLossRecovery, particle and temporal AA parity |
| `nativeGpuDevice` | `WebGPUBackend.device` | gpuChores/device (session GPUDevice), gpuLossRecovery |
| `setWebGlBackendReversedDepth` | `WebGLBackend.state.setReversedDepth` | createRenderer (forward-Z on the WebGL2 fallback) |
| `rendererPipelineCache` | `Renderer._pipelines.caches` | programCount (warm-up, F3, perf trace) |
| `freeStateWithInstancedMesh` | `Renderer._objects.createRenderObject`, `Renderer._attributes.delete` | createRenderer (#684): a disposed `InstancedMesh` frees its bindings, node state and instance buffers. three waits for its material and geometry, and those are often every segment's |
| `forgetFreedBindGroups` | `Bindings._destroyBindings`, the `bindGroups` of `Textures`' data | createRenderer (#684): a texture lists every bind group that ever sampled it, freed ones too |
| `forgetVertexArraysWithBuffers` | `WebGLBackend.vaoCache` | createRenderer (#684): three never drops a vertex array, and one keeps the memory of its deleted buffers |
| `keepProgramsLinked` | `Pipelines._releasePipeline` / `._releaseProgram` | createRenderer (#684): a program is linked once, however often the last mesh that uses it goes and another comes |
| `withRotationSyncPaused` | `Euler` / `Quaternion` `._onChangeCallback` | director/cameraSwap (bit-exact camera restore) |

A new reach (for example `renderer._nodes.nodeFrame` for a frame advance) is a
new function here plus a line in its test. It is never a cast at the call site.

**What a component builds, it disposes (#684).** R3F disposes what it made from JSX, never an object handed to it as a
prop, an `args` entry or a `<primitive>`. A geometry or material from a `useMemo` in something a segment mounts takes
`useDisposeOnReplace` (`src/hooks/useDisposeOnReplace.ts`): until its `dispose()`, three keeps the node graph, the uniform
buffers and the geometry's arrays of everything it drew. `PERF_TRACE_MAPS=expedition pnpm test:perf-trace` is the gate.

`src/rendering/threeInternals.test.ts` pins the version: `three` and
`@types/three` exactly `0.185.0` in package.json, the installed package, and
`REVISION`. It constructs three's real classes (imported from `three/src/…`,
because Vitest aliases `three/webgpu` to a mock) and asserts every member above
exists and behaves as the adapter assumes.

### Bumping three

1. Read three's release notes between the pin and the target for the members in
   the table: renderer internals (`Renderer`, `Pipelines`, `NodeManager`,
   `WebGLBackend` / `WebGLState`, `WebGPUBackend`) and `Euler` / `Quaternion`.
   Check whether a public API now covers a reach, for example a public
   `updateFrame` or a documented pipeline count. If one does, move the adapter
   onto it and drop the private read.
2. Bump `three` and `@types/three` together, exact versions (no `^`), and
   update `PINNED` in `threeInternals.test.ts` in the same commit.
3. `pnpm test src/rendering/threeInternals.test.ts`. A failure names the member
   that moved. Fix the adapter, not the callers.
4. The rest of the renderer gates: `pnpm typecheck`, `pnpm test`,
   `pnpm test:visual-smoke`, `pnpm test:particle-compute`,
   `pnpm test:warmup-report` (the program count reads `_pipelines`) and
   `pnpm test:perf-trace` (its draw calls and preset-walk compiles).

## Materials (#256 path A)

Every material is a NodeMaterial built from TSL on `WebGPURenderer`; there is no second material language. `ShaderMaterial`, `RawShaderMaterial` and `onBeforeCompile` do not appear in non-test `src/` — `scripts/check-no-glsl.mjs` (in `pnpm typecheck`) fails on any, and its `ALLOWED` list is empty and meant to stay that way. The renderer class is the same in both graphics APIs:

| Graphics API | Reached when | Renderer |
|--------------|--------------|----------|
| WebGPU (reversed-Z) | `auto` on a hardware adapter, or `?renderer=webgpu` | `WebGPURenderer` |
| WebGL2 | `auto` otherwise, or `?renderer=webgl` | `WebGPURenderer({ forceWebGL: true })` |

`createGameRenderer` (`src/rendering/createRenderer.ts`) is the one creation path and its ladder has two rungs: native WebGPU → `WebGPURenderer` on WebGL2 → `RendererUnavailableError`. `?material=` is not read anywhere. `surface: 'tool'` (the Workshop's Canvas, see below) leaves the game's renderer diagnostics and the session's shared GPU device as they are.

### Graphics API: WebGPU auto (#609)

`src/rendering/rendererApi.ts` decides whether the node renderer negotiates native WebGPU or keeps its WebGL2 backend, inside the async `gl` factory:

| `?renderer=` | Result |
|---|---|
| `webgl` | WebGL2 (`query-webgl`) |
| `webgpu` | Native whenever `navigator.gpu` exists (`query-webgpu`); three still falls back to WebGL2 with no adapter |
| `auto` (default) | WebGL2 if a device was lost earlier in the session (`auto-device-lost`), the previous boot of the tab failed in any way the boot-crash guard records (`auto-previous-failure`: no-frame, context-lost, device-lost, renderer-throw), or this is a capture run (`auto-capture`: the visual-smoke baselines are WebGL2 frames). Otherwise `navigator.gpu.requestAdapter()` with a 1.5 s timeout: a hardware adapter → native (`auto-webgpu`); a fallback adapter (SwiftShader / WARP, `info.isFallbackAdapter`), none, or a timeout → WebGL2 |

The probe asks for an adapter only; `WebGPURenderer` stays the session's only `requestDevice()` caller. A failed native start drops one rung to the WebGL2 backend; if that fails too, boot throws `RendererUnavailableError`. A device lost mid-run pins the rest of the page to WebGL2 (`pinSessionRendererApiToWebGl2`), so the remount does not walk back into the device that died.

Gameplay does not read the graphics API: the SWE solver is the WASM worker on every renderer (#594 D.2b, `sweBackend.ts`), so a run and its replay give the same splits and SWE checksums on WebGPU and on WebGL2.

### Surfaces

| Surface | Host | TSL implementation |
|---------|------|--------------------|
| Water surface | `materials/water/createWaterMaterial.ts` | `materials/water/WaterNodeMaterial.ts` |
| Canyon rock / river banks | `materials/river/createRiverSurfaceMaterial.ts` | `materials/RiverNodeMaterial.ts` (`copyStandardPropsToRiverMaterial`: wetness, moss, caustics, triplanar, stratification) |
| Slot-canyon walls | `materials/canyon/createCanyonSurfaceMaterial.ts` | `materials/CanyonNodeMaterial.ts` |
| Sky (clouds / stars / moon / TSL dome) | `materials/sky/createSkyMaterials.ts` | `materials/sky/SkyNodeMaterial.ts` |
| Weather particles (Reach) | `materials/weather/createWeatherParticleMaterial.ts` | `materials/weather/WeatherNodeMaterial.ts` |
| VFX sheets | `materials/vfx/createVfxMaterials.ts` + `vfxFactory.ts` | `materials/vfx/VfxNodeMaterials.ts` |
| Tree / rock / vegetation surfaces | `materials/foliage/createFoliageSurfaceMaterial.ts` | `materials/foliage/FoliageNodeMaterials.ts` |
| Fish / dragonflies | `materials/critters/createCritterMaterials.ts` | `materials/critters/CritterNodeMaterials.ts` |

Hosts have no `backend` argument. Each one calls `requireNodeMaterials()` (`src/materials/nodeMaterials.ts`), which throws if `loadNodeMaterials()` has not resolved; a TSL build error propagates to the caller, there is no fallback material. The renderer factory awaits `loadNodeMaterials()` before the scene builds, which is what makes the synchronous `require` safe.

`createGameRenderer` `import()`s `three/webgpu` and awaits `materials/nodeMaterials.ts` while building the node renderer, and that import is the only way in: `three.webgpu-*.js` (673 kB minified at r185) is a lazy chunk, not modulepreloaded, and every boot fetches it, so the node chunks are in the service worker's precache (`scripts/precache-plan.mjs`). `createVfxMaterials.ts` reads `VfxNodeMaterials.ts` from the lazy `nodeMaterials` cache rather than importing it (#485 A) — the static import that used to keep the node library in `index-*.js` is gone; checked again for #576 A.4 (the entry imports `three.webgpu` only through `import()`). Since r178 `three.webgpu.js` imports the same `three.core.js` as `three`, so the session carries one core, not two. The node post graph is its own chunk (`nodePostPipeline-*.js`), loaded only by the node renderer.

### Scene-wide notes

- **One post stack (epic [#434](https://github.com/ford442/Watershed/issues/434) B2).** `PostProcessingPipeline.tsx` drives three's node `RenderPipeline` (r183's name for `PostProcessing`), built in [`src/components/postProcessing/nodePostPipeline.ts`](../../src/components/postProcessing/nodePostPipeline.ts) with its nodes behind the typed wrappers in `postNodes.ts` (no `as unknown as` casts), and not `@react-three/postprocessing`, which crashes on R3F v9, nor the standalone `postprocessing` package — neither is a dependency. The passes: SSAO (GTAO at half resolution, normals reconstructed from depth so no scene material needs MRT, then `denoise()`, and faded out over 40–80 m of view distance because depth-reconstructed normals band into stripes on the sky dome and far walls) → god rays → bloom → hue/saturation → chromatic aberration → vignette → waterfall rainbow → output transform → SMAA, all reading one per-frame parameter function, [`postFrameParams.ts`](../../src/components/postProcessing/postFrameParams.ts). Bloom / GTAO / the god-ray march / the chromatic-aberration render target are structural: each combination is its own output graph, built the first time a preset asks for it, so Low does not pay for them. The node module loads with the node renderer (`nodePostLoader.ts`), like the node materials.
- Weather particles are Reach-mounted (`ReachManager`), not the default treadmill.
- **`three` and `three/webgpu` share one core since r171** — both entries import `build/three.core.js`, so at the r178 pin `(await import('three/webgpu')).DirectionalLight === THREE.DirectionalLight`, and r168's `WARNING: Multiple instances of Three.js being imported` is gone from the console. Through r170 `three/webgpu` carried its own copy of the core (`resolve.dedupe` could not merge two entry files), and `NodeLibrary` indexed both its tables by something that did not survive that split. [`src/rendering/nodeLibraryBridge.ts`](../../src/rendering/nodeLibraryBridge.ts) re-registers `three`'s side after `renderer.init()`. **At r178 it bridges nothing** — `nodeLibraryBridge.test.ts` pins that against the real `three.webgpu.js` bundle, not the test double — and it stays as the guard for the next bump:
  - **Lights** — `lightNodes` is a WeakMap keyed on the light class, so with two cores every light R3F built from `three` missed. r168's `LightsNode` then reached `new null( light )` and threw on the first lit material, rendering an empty canvas. (r178 warns and skips the light instead.)
  - **Materials** — r168 keyed `materialNodes` by `materialClass.name` while lookups use `material.type`. Those agree only until a minifier renames the class, so **production only**, a plain material logged `NodeMaterial: Material "…" is not compatible.` and was silently replaced by a blank `NodeMaterial`. r178's `StandardNodeLibrary` keys by the type strings itself, which is what the bridge used to add.
  - The library lives at `renderer.library` since r178 (r168: `renderer.nodes.library`), and `addMaterial()` takes the type string. Any future class-identity lookup needs the same treatment; `.isXxx` flag checks are unaffected.
- **A zero-count `InstancedMesh` will not compile under a node material.** `InstanceNode.setup` builds the instance matrices as a UBO whenever `count <= 1000`, and the GLSL backend prints the array size as `bufferCount > 0 ? bufferCount : ''` — so `count === 0` emits `uniform NodeBuffer_N { mat4 bufferN[]; };`, an unsized array in an interface block, which GLSL ES 3.00 rejects. Every empty decoration layer killed its own program (~103 link failures on a boot). Verified in isolation on r168: count 0 fails, counts 5 and 1200 are clean. r178's `InstanceNode` sizes that buffer as `Math.max( count, 1 )`, which removes the unsized array on paper — but the UBO still keeps whatever size the program was compiled at, and the render-object cache key only changes when `count` crosses 1, so the guards stay until a runtime re-measure says otherwise. Two guards cover it — **mount instanced geometry through them (or a decoration pool, which never builds at count 0: *Decoration pools*), never `<instancedMesh>` or drei's `<Instances>` directly**:
  - [`NonEmptyInstancedMesh`](../../src/rendering/instancing/NonEmptyInstancedMesh.tsx) for raw `<instancedMesh>` mounts, keyed on `args[2]`.
  - [`NonEmptyInstances`](../../src/components/NonEmptyInstances.tsx) for drei `<Instances>`, which mounts as `args={[null, null, 0]}` and only assigns `.count` from its subscribed children in `useFrame` — so an empty layer never leaves zero.

On native WebGPU, gpu-chores adopt the renderer's `GPUDevice` and never `requestDevice()`. r185's WebGPU backend does not `fetch()` its WGSL, so production CSP needs no `data:` in `connect-src` for it. The scene pass is multisampled only on the `msaa4` tier (Ultra without history); see [In-chain anti-aliasing](#in-chain-anti-aliasing-466-phase-c-576-c1) for why GTAO and the god-ray march can still read its depth. Known browser caveat: Chromium builds that expose Blink's experimental WebGPU features (e.g. `--enable-unsafe-webgpu` on Chromium 141) carry an older `GPUTextureViewDescriptor.swizzle` IDL and reject r185's `swizzle: 'rgba'`; headless checks should add `--disable-blink-features=WebGPUExperimentalFeatures`.

### Visual smoke

```bash
pnpm build && pnpm preview --port 4173
pnpm test:visual-smoke            # TSL baselines, plus the GPU-loss gate
pnpm test:warmup-report           # shader warm-up program counts (needs the preview)
```

There is one set of baselines (`verification/baselines/visual-smoke/`, [README](../../verification/baselines/visual-smoke/README.md)). Both run in CI as their own jobs on the same `build-without-emscripten` artifact: `visual-smoke` (pixel shots and the GPU-loss gate, [GPU loss recovery](#gpu-loss-recovery-webgl-context-webgpu-device)) and `warmup-report`.

**Point particles on the node renderer (#594 B.2).** A `THREE.Points` draws one pixel per particle on both node backends: WebGPU has no point size, and three's WebGL2 node backend pins `gl_PointSize = 1.0`. Every sized particle layer (rain, snow, splashes, stars, sun-shaft motes) is built through `src/materials/particles.ts`: one quad drawn `count` times (`InstancedBufferGeometry`, per-particle attributes under their own names, the centre as `particleCenter`) with a `PointsNodeMaterial` on its sprite path. `materials/tsl/pointSprites.ts` writes `sizeNode` in pixels (no three attenuation, divided by the DPR three multiplies in). Hosts update the per-particle centre through `particleCenters(geometry)`, never `attributes.position`.

**Fog.** A node material fogs unless `fog: false`. The sky, the VFX sheets, the weather layer and the slot-canyon wall set it off (without it the sky's stars at 150–280 m, past the run fog's far plane, drew nothing in a run); surface materials keep three's fog.

**Stage hooks (`materials/tsl/stageHooks.ts`).** Two stages a surface host edits have no node-material slot. A vertex edit in mesh space runs *before* `instanceMatrix`, while r185's `positionNode` runs after instancing: `setPreInstancePosition(material, node)` re-implements `instance()` so the node lands first, and exposes the instance origin (`instanceMatrix[3].xyz`) as `instanceOrigin` for per-instance phases (foliage, critter flap / swim). An edit to the resolved diffuse colour sees colour × map × vertex / instance colour, which `colorNode` does not: `setDiffuseColorPost(material, rgb)` rewrites `diffuseColor` after it resolves (rocks, river). `stageHooks.test.ts` pins the r185 bundle statements these mirror, so a three upgrade that moves them fails a test.

## Non-gameplay Canvases

The Level Editor Canvas consumes the same contract (`deriveEditorContextOptions()` → `createGameRenderer()`), not a raw `gl={{ antialias: true }}`. It pins the `high` preset — an authoring tool wants the default look, not whatever the player last picked for performance — and pins `EDITOR_ENVELOPE` (the capture envelope), which keeps the caveat check off, because a slow editor beats an editor that will not boot. Its backbuffer MSAA comes from `surface: 'tool'`: the editor has no post chain, so the context's `antialias` is the only AA it gets. It does not run boot negotiation; it is not the game. The Workshop's Canvas (`src/workshop/Workshop.tsx`) asks `createGameRenderer` for `preference: 'webgl'` and `surface: 'tool'`, so it runs on the same node renderer (its WebGL2 backend) without touching the game's renderer diagnostics or the session's shared GPU device; its grid is two plain `<gridHelper>`s, because drei's `<Grid>` was a `ShaderMaterial`. Any future offscreen or debug Canvas should do the same: one derive function, one apply function, so a change to the contract cannot silently skip a surface.

## Debug UI

Enable the debug panel with `?debug=1`:

- **Renderer buttons** — `Auto` / `WebGPU` / `WebGL2` (remounts the Canvas). The panel shows the renderer produced and why `auto` chose it (`rendererApiReason`).
- **Wireframe overlay (G)** — scene-wide geometry wireframe.
- **Physics colliders (F)** — Rapier debug wireframes + HUD snapshot (P to log).

## Architecture

```
App.tsx
  └─ Canvas (key = buildCanvasIdentityKey: renderer preference
     +          + creation-only context attributes + recovery epoch — NOT quality)
       ├─ dpr / shadows / gl context attributes from deriveRendererContextOptions()
       ├─ RendererQualitySync → applyRendererQualityUpdate() on preset change
       └─ createGameRenderer()  ← async gl factory
            └─ decideRendererApi()  (rendererApi.ts)
                  ├─ webgpu → WebGPURenderer, native, reversed-Z
                  └─ webgl2 → WebGPURenderer({ forceWebGL, context: probed })
                + await loadNodeMaterials() / loadNodePost()
                ladder: native → WebGL2 backend → RendererUnavailableError
       └─ Experience (shared scene graph)
            ├─ RendererDiagnosticsMonitor → rendererState store
            └─ WireframeDebug / PhysicsDebugOverlay
```

Module-level stores cross the Canvas boundary:

- `src/rendering/rendererState.ts` — active backend name and the reason `auto` chose it (read by DebugPanel)
- `src/debug/perfMetrics.ts` — draw calls, FPS, heap
- `src/rendering/gpuChores/statsStore.ts` — SWE height min/mean/max + chore backend (read by DebugPanel)

## Domain vs chores vs TSL (#369)

These are three separate GPU/compute stories. Do not treat them as one “WebGPU path.”

| Layer | What it is | Device |
|-------|------------|--------|
| **Domain hydrology** | WASM SWE visual heightfield | CPU WASM. The only live heightfield stepper. |
| **TSL path** | NodeMaterial shading (the only material language) | `WebGPURenderer`: native WebGPU on `auto`, or WebGL2 on the wire. **Not a sim.** |
| **Chores** | `grid-reduce` / `luma-histogram` / `downsample-2d` / blur for HUD thumbs | Adopt that session device; else WASM → JS. See [`GPU_CHORES.md`](./GPU_CHORES.md). |
| **GPU particles** | Visual particle fields as TSL compute (#595 A) | The node renderer's own device, either backend. **Never read by the sim.** See *GPU particles* below. |

One sim backend per heightfield. Missing WebGPU does not change production water (node materials on WebGL2 + WASM SWE). `?no_gpu_compute` closes chores compute only.

## GPU particles (#595 A, #576 F)

On the node renderer (either backend) the visual particle systems live and die on the GPU, and there is no other path: the CPU / WASM integrate, `?particles=cpu` and the sim worker's `PARTICLES_*` commands are gone. One TSL compute kernel (`src/rendering/compute/particleCompute.ts`) steps a **field**: four `instancedArray` vec4 planes per slot (`posAge`, `velLife`, `look`, `phys`; layout in `particleBursts.ts`), one thread per slot.

- **Emit.** The CPU never writes the planes. A host describes a spawn as a **burst**: origin, an offset box, a ring, an angle range (random, or spaced evenly for an arc), radial / up / base velocity, and ranges for life, size, rotation and spin, plus gravity, a drag rate, a drawn bob and `collide`. Up to 16 bursts a step ride a 160-vec4 uniform array. Each burst owns a run of ring slots (`ParticleRing`, newest wins when full), and a thread in that run draws its particle from PCG keyed on (burst seed, index in burst). Further bursts wait for the next step.
- **Integrate, collide, die.** Euler, then gravity and `v ·= exp(−drag·dt)` (the CPU's `0.98` per 60 Hz frame is `dragFromPerFrameDamp(0.98)`). A `collide` particle dies falling through the field's water plane. A waterfall **chute** re-enters a particle that left its bottom at a fresh x / z, keeping its velocity (`particles.cpp`'s recycle), and drifts every particle by the river's velocity at the lip (`chute.driftX / driftZ`: the SWE flow there, rotated into the fall's frame, eased, capped at 2 m/s). Age past `maxLife` kills.
- **Gate (#595 C, B.3).** A field built `createParticleField(n, { gated: true })` also binds a texture: a `gated` burst's particle survives its spawn with probability smoothstep(lo, hi, w) at the nearest texel (`DRAW.gate`, the 12th draw), and dies outside the window or with no gate bound. Wall spray and mist use it with the visual water field's spray channel; ungated kernels are built without the texture.
- **Both backends, one kernel.** Every thread reads and writes only its own slot and writes all four planes. That is what three's WebGL2 node backend needs: compute runs there as transform feedback, one output per plane, and four is the ES 3.0 minimum for separate attributes. Don't add a fifth plane.
- **Draw.** `particleDraw.ts` reads the planes as instanced attributes (`toAttribute()`): a base mesh repeated `capacity` times, dead slots at size 0, so a field is one dispatch plus one draw. The materials keep the CPU looks: splash / foam cubes pop in then shrink, the mist crown half-fades, the waterfall's lit planes tumble about x, pillar dust shrinks, and the rain splash is the weather layer's point sprite.

| Host | Draw |
|---|---|
| `WaterfallParticles` | `WaterfallParticlesCompute` → `createWaterfallSpray`: a 4 096-slot field (20 000 on High / Ultra with native WebGPU, the *sheet*) filled once, chute recycle and drift, `instanceCount` = the eased count |
| `SplashSystem` | `createSplashGpu`: splash + foam field, mist field |
| `WeatherSystem` | `createWeatherGpu`: rain (12 000) and snow (4 500) columns led by the player's velocity, and a splash + a field ring where each tracked rain drop lands |
| `VisualWaterField` | `createFieldSprayGpu`: wall spray and mist, gated on the visual water field's spray channel |
| `PillarDustVFX` | `createDustGpu`: one burst per `pillarBreak` |

The builders are in `particleRecipes.ts`: each host's fields, draws and burst shapes (the spawn ranges of the former CPU path that they were matched to are named per burst).

**Gate** (`particleComputeGate.ts`, three-free): the renderer is three's node renderer with `compute`, and the lazy compute modules are loaded (`particleRecipes` rides the node-material cache, `materials/nodeMaterials.ts`). Every production session satisfies both. A host that gets null from `resolveParticleGpu` (a test double with no renderer, or a scene that mounts before the chunk lands) draws nothing or keeps its own plain-JS fallback (`SplashSystem`'s `ParticlePool`s); there is no CPU / WASM integrate any more.

**Off the entry chunk.** The hosts reach the kernel, the draws and the burst packer only as `ParticleGpu.recipes`, and pass a seed as a unit draw from their own stream (`burstSeed` runs in the recipe). A host that imported `particleBursts.ts` directly would hoist the ring, the queue and the packer into the entry chunk, because the lazy chunk imports them too. The entry carries the gate, `useParticleGpu` and each host's branch (+1.8 kB, `build-budget.json`).

**Gameplay is untouched.** Which frames splash, the SWE disturbances and the foam gate's two draws from the run's stream are decided in `SplashSystem` before either path runs. Burst seeds come from each host's own visual `createRng` stream. Replays, ghosts and `test:campaign` cannot see which path drew the particles.

**Parity gate.** `pnpm test:particle-compute` runs the kernel on native WebGPU and on the WebGL2 node backend in headless Chromium (SwiftShader), reads the planes back, and compares them slot by slot with `stepParticleFieldReference`, the same kernel in TypeScript (f32 via `Math.fround`). It runs four scenarios: splash / foam / mist with collisions and a burst overflow, a 2 048-slot chute with a changing active limit and a drift, ring wrap with overlapping bursts, and gated spray over a half-float spray texture (ramp, window edge, unbound gate). Every scenario must end with live slots. It also draws every particle material (rain and snow included) into a target and requires pixels, and runs the visual water field's own checks (below). Measured on SwiftShader: worst |Δ| 8.8e-4 relative over 150 steps, 0 slots diverged on either backend. The draws are cheap; the gate's tolerance (2e-3, ≤ 1 % of slots allowed to take the other branch of a threshold by an ulp) is for the GPU's `sin` / `cos` / `exp`.

**Deliberate look changes on the GPU path:**

- Splash droplets die on re-entering the water instead of falling through it until they age out.
- Foam bobs by 5 cm. The former CPU path summed a per-frame sine, which lifted foam up to ~0.8 m at 60 Hz.
- Waterfall droplets tumble at a steady per-droplet rate. On the former CPU path a shared dummy's rotation advanced 0.05 rad per particle per frame, which re-randomised every droplet every frame.

**Counts (A.3, provisional).** The GPU waterfall multiplies the base count by tier: Low ×1, Medium ×2, High ×3, Ultra ×4, capped at 4 096 (`waterfallFlow.ts`). On High, segment 14 goes from the former CPU path's 400 cruise / 500 fast to 1 200 / 1 800. With native WebGPU, High and Ultra draw the **sheet** (#595 C, B.1): ×24 / ×34 in a 20 000-slot field, so the densest fall fills it (Ultra 20 000 fast, High 14 400), with droplets scaled by √(3 / density) so the sheet keeps about the ×3 tier's covered area instead of turning into a white slab. The spray light stays as bright as the former path's (it divides the count by the density). These multipliers are not measured: the perf-trace gate only reports render spans on SwiftShader, so it can't confirm them (or the ≥ 55 FPS the sheet is sized for) until it runs on a GPU (#592).

**Weather (#595 C, B.2).** Rain and snow are fields on the kernel, not time-wrapped sprites: each frame emits capacity / mean life × dt × transition drops over a column centred on the player plus 0.7 s (rain) / 1.5 s (snow) of their velocity, so a fast runner runs into rain already falling instead of out of a column that slides with them. Rain dies on the water plane (the vehicle's staged water, `getVehicleWaterLevel`). Up to 16 drops a frame are *tracked*: `burstParticleSpawn` replays the kernel's own draws for them on the CPU, so their landing point and time are exact, and when one lands it gets a splash sprite and a −1.2 cm, 18 cm ring in the visual water field. The sprite fallback in `WeatherSystem.tsx` only runs where `useParticleGpu` is null (a test double). Both draw a drop as a thin vertical streak (~12 % of the sprite across, its full height down): the GLSL original weighted the sprite's axes the other way round and drew every drop as a horizontal dash as wide as the sprite, which a top-down capture in rain showed as a wall of bars.

**`particles.cpp` is gone (ABI 20, #656).** The CPU / WASM particle path had no caller after the move to the GPU kernel. The headless harness never reproduced SplashSystem's particles (`sim/headless/headlessWater.ts`), and no sim system, force or ghost reads particle state.

## Decoration pools (#595 B)

Every TrackSegment used to mount its own instanced mesh per decoration kind (grass, each tree species, each mushroom part, …), so a frame's draw calls were *kinds × mounted segments* in every pass that saw them: scene, each shadow cascade, the planar reflection. Decorations now go through **treadmill-wide pools**: one `InstancedMesh` per kind × variant for every mounted segment (`src/rendering/instancing/`).

- **Mount.** `TrackManager` wraps its segments in `InstancePoolHost`; `TrackSegment` provides its segment id as `PoolOrdinalContext`. A decoration renders `<PooledInstances spec variant geometry material items/>`: the pool key is `spec.id:variant`, so everything the geometry or material depends on (palette, species × season, flow speed, the shared rock material's uuid) goes in `variant`. Geometry and material are factories the pool calls once per key (it owns and disposes them), or shared objects it only reads. The layer's instances become one **block**, moved from its anchor's space into the host's; `spec.frame(material, state)` replaces each component's `useFrame` (wind time, the trees' rustle eye) and runs once per pool. `spec.renderOrder` keeps a transparent kind after the water (sun shafts, rock foam).
- **Animated layers.** Fauna move their instances on the CPU every frame. `usePooledLayer({ spec, variant, geometry, material, count })` gives such a layer a fixed-size block and the calls it used to make on its own mesh (`setMatrixAt`, `setColorAt`, and `setAttributeAt` for a per-instance attribute the material reads, declared as `spec.attributes`: name → item size, e.g. the dragonflies' and fish's `instancePhase`); `commit()` replaces `instanceMatrix.needsUpdate = true`. The floating objects keep their `InstancedRigidBodies` per segment (colliders, water forces and the matrices Rapier writes are untouched); that mesh gets an invisible material, which both renderers skip in every pass, and its matrices are mirrored into the `floating-object` pool after SimCore's step. A commit moves the block into host space and flushes the pool at once, so the write reaches the GPU in the frame that made it whatever order the frame callbacks run in (the post pipeline renders at priority 1, after all of them). A flush merges with a range the renderer has not uploaded yet, so several commits a frame lose nothing.
- **Layout.** Blocks are contiguous, in camera order: the segment the camera is in, the segments ahead nearest first, then the ones behind. The focus moves with 2 m hysteresis; a move rewrites the pool once (a few hundred matrices, one ranged upload).
- **Cull (B.2, WebGL2 and the node renderer alike).** Each camera that renders a pool (scene, every shadow camera, the reflection camera; `onBeforeRender` / `onBeforeShadow`) draws a *prefix*: up to the last block in its frustum and within the fog's far end of the player's eye (`Fog.far`, or where `FogExp2` reaches 99.9 %). Looking downstream that drops every block behind and every one past the fog. A block whose anchor chain is hidden (pond / rim-tree draw distances) keeps its slot with zeroed matrices. A kind whose shader grows the instance past its geometry (the mist billboards, sized by `instanceScale` in the vertex stage) gives its pool geometry a `boundingSphere` that covers the largest, so a block is never culled while a sprite reaches into view.
- **Node renderer.** `mesh.count` stays at the capacity and the drawn count goes through `InstancedBufferGeometry.instanceCount`: the node builder sizes the matrix buffer from `mesh.count` at its first build (see the zero-count note above). Growing past the capacity builds a new mesh. A pool empty for 600 frames is disposed.
- **Not `BatchedMesh`.** r185's WebGPU backend draws a `BatchedMesh` with one `drawIndexed` per instance (no multi-draw-indirect in WebGPU), and every flora material (the foliage node materials, `materials/foliage/`) reads `instanceMatrix`. Instanced pools keep both.
- **Not yet: GPU cull + indirect draws (#595 B.2 / C.1).** Per-instance frustum / distance culling in a compute pass with `drawIndexedIndirect` is still a follow-up, for a reason in r185's frame structure rather than effort. `renderer.compute()` submits its own command buffer at once, while a pass's draws are submitted when the pass ends, and nested passes (the shadow maps and the reflector, both `updateBefore` hooks) run in the middle of the outer pass's list, after the pools' `onBeforeRender`. A culled instance buffer shared by every pass would therefore be overwritten by a nested pass's cull before the outer pass reads it. Per-camera buffers would need a geometry per camera, and three binds one geometry per object (a swap per pass rebuilds the render object's attributes every frame). Until three offers per-pass indirect state, both backends keep the CPU block cull, which already takes most of what per-instance culling would; per-instance LOD selection waits with it.

| Kind (pool `spec.id`) | Variant (part of the key) | Per-frame (`spec.frame`) |
|------|------|------|
| `tree` | species × season (floor and rim trees share it; palette per instance) | wind + rustle eye |
| `grass`, `foliage-bush` / `-grass` / `-plant`, `wildflower`, `fern`, `reeds`, `canyon-grass` | palette / flower variant | wind |
| `mushroom-stem` / `-cap` / `-gill` | cap type | — |
| `pebble`, `rock-scatter` (+ `-noshadow`) | shape × the shared rock material's uuid | — |
| `driftwood`, `pinecone` | — | river surface time |
| `falling-leaves`, `water-lily` | — | — / bob |
| `cactus-barrel` / `-pad` / `-spine`, `desert-sage` | — | — |
| `canyon-deco-boulder` / `-wall-rock` / `-bush` | — | — |
| `canyon-deco-hanging-growth` | — | wind |
| `bird-body` / `-wing-left` / `-wing-right`, `bat-body` / `-wing-*` | hawk / songbird | — (CPU flight, `usePooledLayer`) |
| `floating-object` | — | — (mirrors the physics mesh) |
| `firefly` | — | glow time |
| `rock-foam`, `rapids` | flow speed / — | foam time / — |
| `mist` (`instanceScale`, `mistType`) | flow speed × slot canyon | time, eye, sky tint, storm |
| `sun-shaft`, `sun-shaft-dust` | flow speed × slot canyon / slot canyon | time, sun, speed streak |
| `dragonfly-body` / `-wing` (`instancePhase`), `dragonfly-trail` | — | flap time / — |
| `fish-body` (`instancePhase`, `instanceFreq`), `fish-ring` (`ringAlpha`) | — | swim time / — |

The Foliage layer used to sway by rotating its whole mesh about the segment origin, which moved instances metres away from it; it now uses the vegetation wind material (a deliberate look fix). Fern and reed clump shapes are built once per pool from a fixed seed, not once per segment. Hanging growth (canyon walls) sways with the same wind material instead of its own per-segment `useFrame`. The transparent kinds keep their old draw order through `spec.renderOrder` (rock foam, rapids and fish rings 0.5, mist / fireflies / sun shafts / dragonfly wings and trails 1, shaft dust 2; the shaft motes stay a per-segment `Points` at 3). Two fixes rode along: the sun shafts read the frame time from `clock.elapsedTime` (they called `clock.getDelta()`, which resets R3F's shared clock mid-frame), and hanging growth and the fish have the white vertex-colour attribute their `vertexColors` materials read (a missing attribute reads whatever the GL context last left in that slot, and the node material ignored it). The dragonfly mesh had two material groups (body, wings); a pool draws one material, so they are two pools over the same vertices.

**Gate (B.3).** `FrameWorkTimer` writes the frame's draw calls (every pass) as the trace counter `renderer draw calls`. `pnpm test:perf-trace` gates `main/renderer draw calls` as a raw count (`"unit": "count"` in `perf-baselines/tolerance.json`: not calibration-normalised, +10 % and 25 calls). Scripted frames that stub out the render are not sampled. The debug API's `__watershed.renderInfo` reads the same numbers.

### Simulated surface field (`sweFlowMap`)

**Both SWE textures are `HalfFloatType` with `LinearFilter` (#554 B.1).** `R16F` / `RGBA16F` filter linearly on every WebGL2 GPU; the `RGBA32F` / `R32F` they used to be filter only behind `OES_texture_float_linear`, which most mobile GPUs lack, so there the 128 × 80 window was sampled nearest-neighbour and the displacement, foam contour and streak axis read as cell-sized stair steps. `sweHost.uploadHeightTexture` packs the field into one `Uint16Array` per texture (`systems/water/halfFloatPack.ts`, bit-identical to `DataUtils.toHalfFloat`, ~0.1 ms per upload) — no allocation per frame, and half the upload bytes. Half precision is ~3 significant digits, plenty for η about the mean depth (the shader subtracts `sweMeanDepth`), velocity, depth and divergence; the CPU readers (forces, `sampleSWEFlow`) read the sim's float arrays, never the textures.

Besides the η height texture, `WaterForceSystem` uploads a second RGBA half-float `DataTexture` on the same `fieldVersion`: `(u, w, depth, div)` — solver velocity (m/s), depth `H + η − b`, and horizontal divergence (1/s), packed from the CPU mirror by `packSweSurfaceField` (`systems/water/sweSurfaceField.ts`; on the WGSL backend that is the readback mirror, never the compute buffer). Both hosts (`FlowingWater.tsx`, `WaterNodeMaterial.ts`) read it in the **fragment** stage: streak axis follows `(u, w)` above a speed threshold (else the authored `(0, −1)`), foam rises at the wet/dry contour and where divergence is positive, and analytic chop is scaled by `SWE_ANALYTIC_SCALE` inside the window. Every SWE-driven term is multiplied by `sweWindowMask` (0 when `sweEnabled < 0.5` — the `low` preset — or outside the grid, feathered at the border), so far-field and `low` water is the analytic shader unchanged. Thresholds live in `WATER_SHADER` (`constants/game.ts`); the streak scroll *sense* is unchanged, only its axis follows the flow.

## Visual water field (#595 C)

The SWE window is 0.5 m cells (128 × 80): enough for the current and the wet / dry contour, too coarse for ripples, eddy foam or a rock's wake. The **visual water field** is a fine height / foam grid stepped on the GPU from the SWE frames already uploaded for the water material (`sweFlowMap`), never read back into gameplay.

- **State.** One RGBA16F texel per cell: (h, h_prev, foam, spray). `h` is a ripple height about the SWE surface (m), stepped by a damped Verlet wave; `foam` is coverage 0–1; `spray` is |SWE divergence − (∂h/∂t) / H| (1/s), what wall spray and mist gate on.
- **Window.** Square, 32 m on a side, on its own cell lattice, centred 30 % of its span ahead of the camera and moved by whole cells with the SWE window's hysteresis (`advanceWaterFieldWindow` → `advanceSweWindow`): the content shifts with the window, so the field is world-stable.
- **Step.** Once per SWE frame that reached the renderer (`SWEHeightFieldSnapshot.version`), with the SWE's step interval as dt: so the field is a function of the SWE frame sequence, the camera's cell path and the rain hits, not of the render rate. Per texel (`waterFieldCore.ts` documents it; `stepWaterFieldReference` in `waterFieldReference.ts` is the CPU twin):
  1. forcing — the SWE (u, w, depth, div) bilinear at the texel's world centre; outside the SWE window, the mean wet SWE velocity over still water (`STILL_DEPTH`);
  2. a dry texel is a wall (all zero);
  3. the wave step on the 4 texels around the semi-Lagrangian backtrace (whole-cell window shift included), blended bilinearly, with a sponge at the window's border;
  4. chop: block-correlated PCG noise keyed on the world cell (4-cell blocks) and the step counter, scaled by flow speed and |div|;
  5. impulses (rain rings, ≤ 32 a step): (1 − d²/r²)² bumps;
  6. foam: advected with the wave, compressed by converging flow (≤ ×1.1 a step), decays as exp(−t / 2.5 s), and made at the bank (the wet band), at a hydraulic jump (SWE div) and where the wave slope crests (whitecaps);
  7. spray, as above.
  Every exponential and division is a CPU-side f32 uniform (`waterFieldUniformValues`), so the GPU and the reference compute the same operations.
- **Tiers (A.4, `waterFieldBudget`).** Off on Low (no SWE to force it). 256² × 0.125 m on Medium and on every preset on the WebGL2 backend, stepped by a fragment ping-pong (two half-float render targets, a full-screen quad, `floor(screenCoordinate)` as the texel). 512² × 0.0625 m on High / Ultra with native WebGPU, stepped by a compute kernel into two storage textures. Medium on native WebGPU is 256² by compute. `?waterField=0` turns it off anywhere.
- **Material (A.3).** `waterNodeColor.ts` samples the field where its window mask (feathered over 24 cells) is non-zero: the four neighbours' heights tilt the normal (`FIELD_NORMAL_STRENGTH`), and the field's foam replaces the procedural body foam (streaks, eddies, bubbles, jump foam) inside the window. Edge foam keeps half its weight there (the field makes its own bank foam), and vortex and wake foam are added on top as before. Outside the window, and with the field off, the material is exactly the analytic / SWE shader.
- **Spray (B.3).** `VisualWaterField.tsx` throws 1 800 candidates a second per 256² (3 600 at 512²) over the inner 80 % of the window at the water plane, carried by 60 % of the mean current; the particle kernel's gate keeps a candidate with probability smoothstep(0.9, 2.2 /s, spray). Calm water reads ~0.01 /s and chop alone stays under 0.05 /s, so puffs come off rocks, banks and jumps. The puffs are one draw a pass: `forceSinglePass` (three draws a transparent DoubleSide material twice), and the mesh sits on the water layer, which the planar reflection's camera masks out.
- **Draw calls.** `pnpm test:perf-trace`'s scripted meander (High, WebGL2 backend, same build, 2 runs each): field on p50 98.5 / p95 212.75 against `?waterField=0` 96.5 / 210.75: the field's fragment step on an SWE frame and the spray's draw. Both under the committed baseline (p50 104.5 / p95 346.2).
- **Gameplay cannot see it.** The host only reads the SWE snapshot and the camera; nothing in `systems/`, `physics/`, `sim/`, `vehicles/` or `terrain/` may import `rendering/compute/waterField*` (`scripts/check-dependency-direction.mjs`), and `pnpm test:replay-smoke` replays its ghost once more with `?waterField=0`: splits, SWE checksums and the hazard log must match replay 1.
- **Off the entry chunk.** The kernel and both drivers (`waterField.ts`) ride the node-material chunk (`nodeMaterials.ts` → `waterField`), and the host is a lazy component (`VisualWaterFieldLayer`, `WaterStack.tsx`). The entry carries the snapshot (three-free) and the material's uniform reads.

**Parity gate (`pnpm test:particle-compute`, `waterFieldParity.ts`).** Each driver the backend has (fragment on WebGL2; compute and fragment on native WebGPU) runs two scenarios against the CPU reference: a 96² window at 0.125 m for 72 steps over a synthetic SWE frame (a current bending round a dry rock, a bank, a jump), scrolling a cell every 6 steps and sideways once, with rain rings; and a 64² window at 0.25 m for 40 steps with no SWE frame and a window jump. Each must leave the field moving (h rms > 1e-4 m, and foam where the SWE forces it). **Tolerance:** the state is half floats, so a GPU sum fused into an FMA or a half store that flushes a denormal can land a half ulp from the CPU, and the wave carries that on; per texel |Δh| and |Δh_prev| ≤ 2e-3 m, |Δfoam| ≤ 1e-2 and |Δspray| ≤ 2e-2 · max(1, |spray|), with at most 0.5 % of texels allowed past it (a dry / wet or clamp test landing the other side of its threshold). Measured on SwiftShader: max |Δ| = 0 on all three drivers (bit-exact), 0 texels diverged. Each forced scenario then gates 3 840 spray candidates on the texture the driver produced (a storage texture or a render target) against the reference state's spray: at most 1 % of slots may differ; measured 0. That pins the texel / row convention between a field write and a particle kernel's read on each backend.

## Visual notes

- **Default (`?renderer=auto`)**: node materials on native WebGPU where the adapter probe passes, WebGL2 elsewhere (#609).
- **`?renderer=webgl`** keeps the node renderer on its WebGL2 backend (`forceWebGL: true`).

## Scene light count is fixed (#487 Phase B)

three.js bakes the number of lights of each kind (`NUM_POINT_LIGHTS`, `NUM_HEMI_LIGHTS`, …) into
every lit program. A light that mounts with a treadmill segment
therefore recompiles every lit material in the scene on each append — ~37 program links per
append on the meander before this was fixed (`pnpm profile:spawn`). Segment content borrows
instead from `src/rendering/sceneLightPool.tsx`, mounted once by `SceneLighting`:
`POINT_LIGHT_POOL_SIZE` (6) point lights handed each frame to the requests brightest at the
camera (fireflies' glow, waterfall spray; dark ones at intensity 0, which three still counts),
and one slot-canyon fill hemisphere at 0.55 × slot segments mounted. Only session-lifetime
components may mount a light (`sceneLightPool.test.ts` scans `src/`).

## Keyboard Shortcuts (debug mode)

| Key | Action |
|-----|--------|
| `F` | Toggle physics collider debug |
| `G` | Toggle wireframe geometry overlay |
| `P` | Log physics debug snapshot to console |

## Related Files

| File | Purpose |
|------|---------|
| `src/rendering/deriveRendererContextOptions.ts` | Pure quality → DPR/shadow/tone-mapping matrix |
| `src/rendering/renderScale.ts` | Pure render-scale valve: thresholds, hysteresis, clamping |
| `src/rendering/contextAttributes.ts` | Pinned attributes, shared by the probe and the renderer |
| `src/rendering/probeGraphicsCapability.ts` | Boot-time negotiation: tier, frozen envelope, session singleton |
| `src/rendering/bootCrashGuard.ts` | `sessionStorage` record of how the previous boot failed |
| `src/rendering/BootHealthSentinel.tsx` | Clears that record on the first rendered frame |
| `src/components/GraphicsUnsupported.tsx` | Static screen when there is no usable WebGL2 |
| `src/components/SafeGraphicsBadge.tsx` | Persistent degraded-session badge |
| `src/rendering/applyRendererContextOptions.ts` | Apply derived options at setup + `applyRendererQualityUpdate()` for live changes |
| `src/rendering/RendererQualitySync.tsx` | In-Canvas live quality apply (no remount) |
| `src/rendering/createRenderer.ts` | Async renderer factory: native WebGPU → WebGL2 backend → `RendererUnavailableError` |
| `src/materials/nodeMaterials.ts` | `loadNodeMaterials()` / `requireNodeMaterials()` |
| `scripts/check-no-glsl.mjs` | Typecheck guard: no `ShaderMaterial` / `onBeforeCompile` in non-test `src/` |
| `src/rendering/rendererConfig.ts` | URL param + saved-preference (device store) parsing, capture-mode and software-GL gates |
| `src/workshop/Workshop.tsx` | River Workshop Canvas on the shared contract |
| `src/rendering/rendererState.ts` | Active backend diagnostics |
| `src/rendering/WireframeDebug.tsx` | Scene wireframe helper |
| `src/experience/SceneLighting.tsx` | Per-light shadows from quality contract |
| `src/systems/lod/LODManager.tsx` | LOD budgets; shadowMapSize aligned with contract |
| `src/components/DebugPanel.tsx` | Debug UI controls |
| `src/App.tsx` | Canvas wiring, context-loss recovery |
| `src/rendering/gpuChores/` | HUD hist/reduce/downsample (#369); not SWE |
| `docs/reference/RENDERER_CONTRACT.md` | Contract enforced by the regression guard |
