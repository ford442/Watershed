# Renderer — node materials on WebGPURenderer (WebGPU auto, WebGL2 fallback) with adaptive quality presets

Since #609 Watershed's **production** renderer is three's `WebGPURenderer` with NodeMaterial/TSL materials (`?material=tsl` is the default). It runs on **native WebGPU** where `rendererApi.ts` finds a hardware adapter and the previous boot did not fail (`?renderer=auto`, the default), and on its **WebGL2 backend** otherwise or with `?renderer=webgl`. See [Material backends](#material-backends-256-path-a) and [Graphics API: WebGPU auto](#graphics-api-webgpu-auto-609).

The legacy path — GLSL `ShaderMaterial` / `onBeforeCompile` hosts on `THREE.WebGLRenderer` with the `setEffects` post chain — stays for **one release** as an escape hatch (`?material=glsl`, the debug panel) and as the last fallback rung, and every boot that lands on it is counted (`glslEscapeHatch.ts`).

Graphics quality presets (`low` / `medium` / `high` / `ultra` from `GameState.settings.quality`, synced via `SettingsSync` → `LODManager`) drive the most expensive WebGL context knobs: device pixel ratio, shadow mode, shadow map size, tone mapping, and output color space. Antialiasing is **not** a preset knob — it comes from `rendererContextOptions.antialias`, set once by the boot-negotiated `GraphicsEnvelope` (`probeGraphicsCapability.ts`) and frozen for the session so a quality change never remounts the Canvas.

Most of that now applies **live**. The Canvas `key` carries only what genuinely needs a fresh WebGL context — renderer preference, material backend, the creation-only context attributes, and the context-loss epoch — so `medium` ↔ `high` ↔ `ultra` mid-run keeps Rapier, the 7-segment treadmill, the WASM SWE grids, audio, and the vehicle body alive. See [Live quality apply](#live-quality-apply).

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

Antialias, `powerPreference`, and `failIfMajorPerformanceCaveat` are deliberately **not** in this table. They are creation-time attributes: negotiated once at boot, frozen for the session, identical for every preset — see [Boot-time graphics negotiation](#boot-time-graphics-negotiation).

**`ultra` DPR ceiling.** `ULTRA_DPR_CEILING = 2.0` (`deriveRendererContextOptions.ts`). `ultra` used to render at the display's native `devicePixelRatio`, uncapped — on a 3× phone or a 4× external panel that is 9–16× the pixel work of DPR 1, enough to miss the 60 FPS / 16.67 ms budget on hardware that is otherwise comfortably an `ultra` machine. 2.0 is shipping practice (≤2.0 desktop, 1.5–2.0 mobile): DPR 2 is the full retina win, and 3–4× panels are a fill-rate trap rather than a quality tier. Raising it is a performance decision, not a tuning nit: move the constant, this row, and the test that pins it together. The shadow-map step still keys off the *raw* `devicePixelRatio`, so a 3× display keeps its 4096 map.

**DPR cap ≠ render scale.** Two different knobs, and Watershed has both since #419 phase C. The **cap** is a static ceiling: the most pixels a preset will ever ask for. The **render scale** is a valve: it moves with measured frame time and trades resolution for headroom while the game runs. Do not raise the cap as a substitute — a machine that is dropping frames needs resolution to come *down* under load, not the ceiling to move up. See [Adaptive render scale](#adaptive-render-scale).

All presets set `outputColorSpace = SRGBColorSpace`, `toneMapping = ACESFilmicToneMapping`, and `toneMappingExposure = 1.0` at renderer setup via `applyRendererContextOptions()`, and re-apply them on every preset change via `applyRendererQualityUpdate()`.

**One output transform, at the end of either post chain (#466 Phase A).** three applies `toneMapping` / `outputColorSpace` only when a material renders to the screen and includes the tonemapping/colorspace chunks — never into a render target. So on a post-processed frame these settings reach the image only through the chain's last step: on GLSL that is three's own output blit (`renderer.setEffects` over the HalfFloat output buffer, #534 E — before it, the `EffectComposer`'s closing `OutputPass`), and the node `RenderPipeline` keeps `outputColorTransform` (its default). Every pass upstream — SSAO, god rays, bloom, hue/saturation, chromatic, vignette, rainbow — works on linear HDR. Before #466 the GLSL chain had no `OutputPass`, so it presented raw linear values: about 2.5× darker than the TSL path in mean luma, and `toneMappingExposure` did nothing there. `pnpm test:post-parity` (`verification/post_parity.mjs` → `src/debug/postParity.ts`) renders one deterministic frame through both drivers on SwiftShader and fails at a 2% mean-luma gap. Two corrections came with it:
- The vignette's `darkness` is decoded to linear (`linearVignetteDarkness`), so the grey it mixes toward stays the one tuned by eye.
- The node path scales bloom strength by `UNREAL_BLOOM_STRENGTH_SCALE` (3). `UnrealBloomPass` multiplies by 3.0 internally and `BloomNode` doesn't, so before this the TSL path bloomed at a third of the tuned strength.

### Pinned context attributes

These do not vary by preset (`SHARED_CONTEXT_ATTRIBUTES`, in `src/rendering/contextAttributes.ts` so the probe and the renderer can share them without an import cycle), but they are pinned rather than left to THREE's defaults so a version bump cannot move them silently:

| Attribute | Value | Why |
|-----------|-------|-----|
| `alpha` | `false` | Opaque game view. THREE r185 (as r168 and r178) always *requests* the GL context with `alpha: true`, so this drives `WebGLBackground` — the drawing buffer is cleared fully opaque instead of letting the page show through. |
| `premultipliedAlpha` | `true` | Not just compositing: `WebGLState.setBlending` picks premultiplied blend functions from this flag, so every transparent material in the game (splash, water, weather, VFX) is authored against `true`. Flipping it would change how all of them blend. |
| `depth` | `true` | Required by every 3D pass and by SSAO. THREE default. |
| `stencil` | `false` | THREE's default since r163. Neither post chain has a mask/outline pass, three's output targets are `stencilBuffer: false` (the renderer's `stencil` is false), and the node path asks `stencil: false` too; the default framebuffer only receives a fullscreen blit (#466 audit A). |
| `failIfMajorPerformanceCaveat` | boot-negotiated | Whatever the successful probe attempt asked for, replayed on the real context. `true` on a hardware machine (software GL must not silently boot and read as a shipped GPU), `false` on a degraded one and for the capture harness. Never preset-dependent. |
| `antialias` / `powerPreference` | boot-negotiated | Frozen for the session by the probe. `antialias` is `false` on every game envelope (hardware, safe mode, capture): every frame is drawn into the post chain's targets and the backbuffer only receives the final blit, so backbuffer MSAA bought no edge AA (#466 audit A). AA lives in the post chain (`aaTierFor`). `powerPreference` is `high-performance` on hardware, `default` in safe mode. Only the Level Editor (no post chain) keeps backbuffer MSAA (`EDITOR_ENVELOPE`). |
| `logarithmicDepthBuffer` | `false` (three's default; no longer set) | See *Depth precision* below. |
| `desynchronized` | not set | THREE r185's `WebGLRenderer` (as r168's and r178's) never forwards it to `getContext`, so setting it would be decoration. It is also the wrong trade here: it can tear and reorders readback, which `?screenshot=1` depends on. |

**Software-GL opt-out.** Visual smoke and CI run headless Chromium on SwiftShader, which *is* a major performance caveat — with the check on, the context request fails and the harness captures a black canvas. `isSoftwareRendererAllowed()` turns the check off for `?screenshot=1` / `?capture=1` (every visual-smoke shot already carries one) and for an explicit `?softwareGl=1`. Production never sets it.

## Boot-time graphics negotiation

**The context envelope is negotiated once, before R3F and Rapier mount, and frozen for the session.** `negotiateBootGraphics()` (`src/rendering/probeGraphicsCapability.ts`) runs in `App` before `<Canvas>` is rendered and returns a tier, an envelope, and the browser's own `statusMessage` if it gave one.

| Tier | How it is reached | Envelope | What the player sees |
|------|-------------------|----------|----------------------|
| `hardware` | the strict request succeeded (`failIfMajorPerformanceCaveat: true`, `high-performance`) | no backbuffer MSAA (the post chain owns AA), `high-performance`, caveat check on | Nothing — normal boot |
| `degraded` | that failed; the relaxed request (`failIfMajorPerformanceCaveat: false`, `powerPreference: 'default'`) succeeded | antialias off, `default`, caveat check off | Persistent **Safe Graphics Mode** badge |
| `unsupported` | neither produced a context | — | Static DOM screen; **no Canvas, no Rapier, no game** |

**The probe asks exactly what the renderer will ask.** `rendererContextAttributesFor(envelope)` reproduces three r185's own attribute object (unchanged since r168) — `alpha: true` (three hardcodes it), `depth`, `stencil`, `antialias`, `premultipliedAlpha`, `preserveDrawingBuffer`, `powerPreference`, `failIfMajorPerformanceCaveat` — and asks for `webgl2` only. This is load-bearing: a probe that requests *less* than the renderer can pass and then let the real request throw out of the `gl` factory, which is the original bug with extra latency. A test in `createRenderer.test.ts` pins the two attribute sets together.

On the node renderer's WebGL2 backend (the default whenever native WebGPU is not picked), three would build a smaller object of its own: r185 requests `antialias` (as `currentSamples > 0`, which is 0 whenever output needs its sRGB/tone-mapping frame-buffer target, i.e. always), `alpha: true`, `depth` and `stencil`, and drops `powerPreference`, `failIfMajorPerformanceCaveat` and `preserveDrawingBuffer` (r168 requested no attributes at all). So `createGameRenderer` does not let it ask: it calls `getContext('webgl2', webGLContextAttributesFor(params))` once, with the very object `THREE.WebGLRenderer` would build from the same parameters (`contextAttributes.ts`), and passes the result as `context`. Same antialias, stencil, power preference, caveat bit and capture-mode `preserveDrawingBuffer` as the probe and the GLSL path. If the node renderer then fails, the classic fallback is handed that same context (with `setClearAlpha(1)`, because THREE reads `alpha` back off an external context). Tests in `createRenderer.test.ts` pin the TSL request to `rendererContextAttributesFor` for the hardware, safe and capture envelopes.

Native WebGPU (`auto` on a hardware adapter, or `?renderer=webgpu`) gets explicit parameters, `nativeWebGPURendererParameters()`, not WebGL attributes: `alpha: true` (WebGPUBackend's `alphaMode: 'premultiplied'`, the convention the materials are authored against; the clear is pinned opaque after `init()`), `powerPreference` for `requestAdapter` only (`'default'` → unspecified), `antialias` as renderer MSAA state, `stencil: false` (no node post pass uses it), no caveat flag, and `reversedDepthBuffer: true`. The renderer is the session's only `requestDevice()` caller; `gpuChores/noRequestDevice.test.ts` fails on any other call under `src/`. If WebGPU is unavailable, three's internal WebGL2 fallback builds its own context; that path is not probe-matched.

Each attempt runs on a throwaway `<canvas>` and releases its context immediately with `WEBGL_lose_context` — browsers cap live contexts per origin (8–16) and a leaked probe costs the game a slot for the whole session. The `webglcontextcreationerror` listener is attached before `getContext`, because `statusMessage` is the only real diagnostic the platform hands out.

When both attempts fail, one more bare `getContext('webgl2')` runs purely to classify the failure — the same distinction three draws between *"Error creating WebGL context with your selected attributes."* and *"Error creating WebGL context."*. It changes what the unsupported screen says (`attributes-rejected` vs `no-context`), not what happens next.

### Why not retry-and-remount

The obvious alternative ("catch the constructor throw, retry once at `low`") is rejected:

1. **A retry cannot know why it failed.** THREE wraps context creation in a generic `Error`. Hardware acceleration disabled, a blocklisted driver, a dead GPU process, headless, and the per-origin context limit are indistinguishable from an actual performance caveat, and only one of those is fixed by retrying at `low`.
2. **A retry *is* a remount**, and a remount unmounts `<Physics>` and re-initialises the Rapier WASM world — the exact failure mode live quality apply exists to remove.
3. **Relaxing the caveat check is not a software-rendering fallback on modern Chrome.** Chrome no longer hands out SwiftShader automatically; it is behind `--enable-unsafe-swiftshader` (this repo's own visual-smoke harness passes that flag). The second probe attempt is therefore understood as *"any context at all"*, not *"a software context"*. **Not yet confirmed on a real desktop Chrome with a live GPU** — see the open item in the PR.

### The preset no longer touches the context

`antialias`, `powerPreference`, and `failIfMajorPerformanceCaveat` come from the frozen envelope, so `rendererContextCreationKey()` is **identical for all four presets** and a quality change cannot remount the Canvas. That is pinned by a test. The remount machinery stays for the cases that genuinely need it: a different envelope (capture harness / `?softwareGl=1`), a renderer-class or material-backend change, and the context-loss epoch.

The visible trade: `low` no longer turns MSAA off, because MSAA cannot be toggled on a live context. `low` still drops DPR to 1.0 and the shadow map to 512, which is the larger share of its cost. The honest fix for MSAA cost on a weak machine is a render scale, not a context teardown.

### Capture harness

Visual smoke, `?screenshot=1`, `?capture=1`, and `?softwareGl=1` **skip the probe entirely** and pin `CAPTURE_ENVELOPE`: the hardware attributes (no backbuffer MSAA since #466 audit A), `high-performance`, caveat check off. Headless Chromium on SwiftShader would otherwise probe as `degraded` and land on a different envelope from run to run. `isSoftwareRendererAllowed()` is still the single gate.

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
| `renderer-throw` | the `gl` factory's catch, around `createGameRenderer` |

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
| `antialias` / `powerPreference` / `failIfMajorPerformanceCaveat` | **No** | Context attributes — boot-negotiated once, so no preset can move them |
| `alpha` / `depth` / `stencil` / `premultipliedAlpha` | **No** | Context attributes, pinned |

**Consequence:** **every** quality transition applies live — `low` ↔ `ultra` included. No spawn pop, no WASM reload, no lost wipeout/ghost state, no context teardown. The player's only performance lever no longer costs them their run, which is the whole point.

**Adaptive LOD** (`systems/lod/adaptiveQuality.ts` / `stepAdaptiveQuality`) still stays inside the `medium` / `high` / `ultra` band and never auto-selects `low`, but the reason has changed. It used to be a hard constraint: auto-dropping to `low` remounted the Canvas during the start menu, fired `webglcontextlost` without a restore on the new element, and left the UI stuck on “Graphics paused — recovering…”. That cannot happen any more. What remains is a design call — `low` drops DPR to 1.0 and the shadow map to 512 (and LOD to its smallest budgets), a visible change of look rather than a tuning step, and the game should not choose it for the player during a rough patch. Widening the band is now a decision, not a repair.

The knob adaptive quality *does* get to move freely is the render scale, because it trades sharpness rather than lighting. The preset ladder now defers to it: it steps down only once the valve is floored, and up only once the valve is back at its ceiling.

`rendererContextCreationKey()` is the single place that decides this: it serializes exactly the creation-only attributes, and `buildCanvasIdentityKey()` composes the Canvas `key` from that plus renderer preference, material backend, and the context-loss epoch. The quality preset is deliberately absent from the key.

### Why a scene walk on shadow changes

`RendererQualitySync` does more than assign `shadowMap.type`. THREE bakes the `SHADOWMAP_TYPE_*` define into each compiled program, and its `needsProgramChange` check in `setProgram` does **not** include the shadow map type — so flipping shadows on ↔ off (or, before #574 E.2, `basic` ↔ `soft`) keeps rendering the old programs. `shadowMap.needsUpdate` only re-renders the shadow *maps*; it recompiles nothing. `applyRendererQualityUpdate()` therefore walks the scene and marks every material `needsUpdate` when the shadow configuration (or tone mapping) actually changed — and skips the walk when only DPR moved.

Per-light shadow map size has the same class of problem: `light.shadow.mapSize` is inert once the render target exists, because THREE allocates it on the first shadow pass and never reallocates. `SceneLighting` disposes the old map so the next pass rebuilds it at the new size.

Per-light shadow map sizes in `SceneLighting` follow the same contract: `deriveRendererContextOptions(quality)` drives `castShadow` and `shadow-mapSize`, with `LODManager.QUALITY_SETTINGS.shadowMapSize` kept as an aligned static fallback (ultra table stores the 4096 retina max; live path is DPR-aware). The configured size is also stored via `getRendererShadowMapSize()` for diagnostics and tests.

## Adaptive render scale

**A 0.5–1.0 multiplier on the preset's DPR ceiling, driven by measured frame time, applied live.** Pure valve math in [`src/rendering/renderScale.ts`](../../src/rendering/renderScale.ts); driven once per sampling tick by `LODManager`; stored on `GameState.renderScale`; applied through the R3F `dpr` prop (`App`) and `setDpr` (`RendererQualitySync`).

This is the honest answer to MSAA cost on a weak machine. Boot negotiation (#405) froze `antialias` for the session because it is a context-creation attribute, so `low` can no longer turn MSAA off — and it should not, because doing so would mean a Canvas remount and a Rapier teardown mid-run. Rendering fewer pixels costs no context and no run.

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
| `gpu` | a GPU timer exists ([`gpuTimer.ts`](../../src/rendering/gpuTimer.ts): `EXT_disjoint_timer_query_webgl2` on `WebGLRenderer`; three's `trackTimestamp` on the node renderer) | mean of `max(gpuMs, cpuWorkMs)` |
| `cpu` | no GPU timer (Safari, many Android GPUs) | mean CPU work: from R3F's `addEffect` to its `addAfterEffect`, so post is included and vsync idle is not |
| `raf` | no GPU timer **and** rAF misses the slow line, or `FrameWorkTimer` not mounted | mean rAF interval, the pre-#466 behaviour. CPU work can't see a GPU-bound frame, but a missed vsync can |

`FrameWorkTimer` is always mounted (`Experience.tsx`). The `?debug=1` panel shows both "CPU work / frame" and the GPU row, which is labelled with its source; without a timer it reads "CPU fallback — no GPU timer". FPS on the HUD and panel stays rAF-based, because that is what the player sees.

**The valve shrinks the scene render, not just the blit.** three's output targets follow the drawing buffer: `setDpr` → `renderer.setPixelRatio` resizes them and calls every effect's `setSize` once (r185 `WebGLOutput.setSize`), so the scene pass, SSAO and bloom are CSS size × DPR. Since #534 E the driver's own `setSize` is a no-op; before it, `composer.setSize` followed by `setPixelRatio` resized twice (#519 item 7).

Resolution gives first because it is the cheap, reversible trade; the preset changes shadow filtering and map size, which is a change of *look* and should stay rare. Opening the valve is slower than closing it (3 ticks vs 2) — giving pixels back is what re-loads the GPU, so an eager open is how a valve starts oscillating. Between the two thresholds is a dead band where nothing moves.

`stepAdaptiveQuality` treats an **omitted** `renderScale` as "this system has no valve" and keeps the pre-#419 preset-only ladder; passing `RENDER_SCALE_MAX` is the opposite statement — a valve that is currently wide open, i.e. the one with the most room to close — and does defer the preset. Two different claims, deliberately not collapsed into one default.

### What the valve does not touch

- **Shadow map size.** Keyed off the raw `devicePixelRatio`, never the valve: closing it for a rough patch must not reallocate every shadow map.
- **`rendererContextCreationKey()`.** The valve moves several times a minute on a struggling machine. A key that moved with it would remount the Canvas — and re-initialise Rapier — every time frame time wobbled. Pinned by `deriveRendererContextOptions.test.ts`.
- **`ULTRA_DPR_CEILING`.** Raising the ceiling is not a substitute for the valve, and the valve is not a licence to raise the ceiling.
- **The persisted settings.** `renderScale` is runtime state on `GameState`, not a `GameSettings` field: the player never picks it, and a rough patch on one session must not follow them onto a machine, a driver, or a map that no longer needs it. It does survive `resetGameState()` — the valve describes the machine, not the run.

### Where it is pinned open

- **Capture harness** (`?screenshot=1` / `?capture=1`), for the same reason it pins `CAPTURE_ENVELOPE` rather than probing: headless Chromium on SwiftShader is slow by construction, and a valve that closed mid-run would re-render every visual-smoke shot at a different resolution and move every baseline. There the scale is passed to `stepAdaptiveQuality` as `undefined`, so the preset ladder keeps the pre-valve behaviour those baselines were taken against instead of deferring to a valve that can never close.
- **Adaptive scaling off** (`enableAdaptive={false}`, debug panel, tests) — the valve is an adaptive instrument, so switching adaptive off hands full resolution back rather than freezing the last measurement.
- **The Level Editor** (`deriveEditorContextOptions`), which never mounts `LODProvider` and pins `high`. An authoring tool wants the default look.

The current position is visible in the `?debug=1` panel's Renderer section (`0.80x · DPR ≤ 1.6 (high)`), amber whenever the valve is closed.

## Depth precision: reversed-Z on native WebGPU (#609)

**Logarithmic depth stays off** — it needs log-depth chunks in every material and defeats early-Z. The `LOGARITHMIC_DEPTH_BUFFER_ENABLED` constant is gone; nothing sets the flag.

**Native WebGPU renders reversed-Z** (`reversedDepthBuffer: true`, `reversedDepthFor('webgpu')` in `rendererApi.ts`): near maps to 1 and far to 0 in a float depth buffer, so precision is spent at range rather than in the first metre. three flips the projection matrix, the depth compare, the clear value, frustum culling, render-list sorting and the shadow compare with it; `perspectiveDepthToViewZ` (the node AO fade) reads the renderer flag. The god-ray march compares `abs(depth − depth)`, which a flip leaves unchanged.

**The WebGL2 backend stays forward-Z.** three's WebGL2 node backend can reverse depth through `EXT_clip_control` (`ZERO_TO_ONE`), but r185's `getViewPosition` — used by GTAO and `denoise()` — still unprojects WebGL depth as `depth * 2 − 1`, so the AO would reconstruct wrong positions. Revisit when three handles the reversed WebGL case there.

What reversed-Z buys (shadow near/far retune, removing coplanar-surface offsets) needs a GPU capture to confirm before any of those offsets go; none was changed here.

## Quick Start

| URL param | Actual backend | Use case |
|-----------|----------------|----------|
| (none) / `?material=tsl` / `?renderer=auto` | `WebGPURenderer`: native WebGPU on a hardware adapter, WebGL2 backend otherwise | Production path (#609) |
| `?renderer=webgl` | `WebGPURenderer` (WebGL2 backend) | Force WebGL2 under node materials |
| `?renderer=webgpu` | `WebGPURenderer` (native WebGPU) | Skip the `auto` heuristics (crash guard, capture, fallback adapter); three still falls back to WebGL2 with no adapter |
| `?material=glsl` | `THREE.WebGLRenderer` | The one-release GLSL escape hatch; counted. `?renderer=` is ignored here |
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

- **WebGL2** (GLSL, and the node renderer's WebGL2 backend): `webglcontextlost` (with `preventDefault`) and `webglcontextrestored` on the canvas. On loss a minimal "Graphics paused — recovering…" toast appears and `bootCrashGuard` records `context-lost`. On restore the Canvas remounts via an epoch counter in its React `key`.
- **Native WebGPU** (#466 Phase C): three's `renderer.onDeviceLost`. A lost `GPUDevice` never comes back, so `device-lost` is recorded and the epoch bumps at once; the new renderer requests a new device. three's default handler still runs and logs. three already ignores `reason: 'destroyed'`, which is its own disposal, so an intentional remount can't loop.

Run state is Zustand outside the Canvas, so it survives either remount. **Simulate:** `?debugGpuLoss=1` exposes `window.__watershed.loseGpu()`. On WebGL it calls `WEBGL_lose_context` (restoring after 1 s). On WebGPU it calls `device.destroy()` and then reports the loss through the same hook, because three filters out a `destroyed` loss.

## In-chain anti-aliasing (#466 Phase C)

The canvas's `antialias` is a boot-frozen envelope attribute (#463), and since #466 audit A it is `false`: with post on it would only multisample the final fullscreen quad. The scene renders into three's output target, single-sampled except on Ultra, so edge AA lives in the post chain, keyed off the post quality (`aaTierFor`) and switched live with no remount:

| Post quality | GLSL (`renderer.setEffects`) | Node (`RenderPipeline`) |
|---|---|---|
| low | none | none |
| medium / high | `SMAAPass` after an in-chain display transform (`DisplayTransformPass`; three's blit is then the identity) | `smaa(renderOutput(color))`, with `outputColorTransform` off, so there is still one transform |
| ultra | 4× MSAA ping-pong targets (`samples = 4`), SMAA off | SMAA. The scene pass stays single-sampled because GTAO and god rays sample its depth, and multisampled depth can't be sampled on native WebGPU |

SMAA runs on display-referred colour, after the output transform. The parity gate has a `grade+smaa` scenario: luma stays within 0.2% across drivers, and edge energy drops on both. The composer depth is now 24-bit (`UnsignedIntType`); 16-bit banded SSAO and god rays at canyon distances. **Per-tier GPU cost has not been measured yet.** It needs a real GPU: read the debug panel's GPU row (#466 Phase B) per tier. That number decides whether #463's envelope should keep requesting context MSAA.

**Tier hysteresis (#466 audit A).** The GLSL driver commits a new AA tier only after it has been asked for `AA_TIER_HOLD_FRAMES` (90) frames in a row (`createAaTierLatch`, `postFrameParams.ts`). A `msaa4` ↔ `smaa` flip reallocates the scene target and its 24-bit depth texture (before #534 E it disposed both ping-pong targets), and the adaptive valve can wobble across the Ultra ↔ High boundary exactly when frame time is already bad.

**Whole-frame `renderer.info`.** three resets `info.render` inside every `render()` while `info.autoReset` is true, and the composer renders 6–9 times a frame, so readers saw the last fullscreen quad. `FrameWorkTimer` now attaches `frameRenderInfo.ts`: `autoReset = false`, one `info.reset()` before any `useFrame`, a snapshot after the frame. The debug panel's calls / triangles read the snapshot. The Level Editor (no `FrameWorkTimer`) keeps three's per-render reset.

**Rock texture anisotropy.** `applyRockSampling` (`ktx2Textures.ts`) sets repeat, the 4×8 tiling and `min(gpuMax, 8)` anisotropy (4 on `low`) on both the JPG and KTX2 paths. It follows the settings preset, not the adaptive one: an anisotropy change re-uploads the texture.

## GLSL post chain on `renderer.setEffects` (#534 E)

The GLSL driver (`createComposerDriver`, `PostProcessingPipeline.tsx`) no longer owns an `EffectComposer`. `createGameRenderer` builds the `WebGLRenderer` with `outputBufferType: HalfFloatType`, which gives three r185's `WebGLOutput`: a HalfFloat scene target (24-bit depth texture) and a HalfFloat ping-pong partner, sized by the renderer itself, and one final blit that applies `toneMapping` / exposure / `outputColorSpace`. The driver hands it a list of JSM `Pass`es:

`SceneRenderPass` → (`SSAOPass`) → `GodRaysPass` → `UnrealBloomPass` → hue/saturation → chromatic → vignette → rainbow → (`DisplayTransformPass` → `SMAAPass`)

- **`SceneRenderPass` is first** (a `RenderPass`, so three skips its own scene render). It sets the scene target's `samples` from the latched AA tier — MSAA lives on that one target, every later target is single-sampled — does the frame's one shadow-map update, and publishes the depth texture. `GodRaysPass` samples that depth whichever buffer it reads colour from.
- **No `OutputPass`.** three warns if one is in the list; the grade is its blit. With SMAA, whose edge detection wants display-referred input, the grade moves into the chain (`DisplayTransformPass` wraps an `OutputPass`) and the driver renders with `NoToneMapping` + linear output so three's blit is the identity; both are restored after the frame, even when a pass throws.
- **One effect list per renderer, applied to every canvas render.** A driver installs its list when it renders and clears it on `detach()` / `dispose()`, so the menu-time warm-up's throwaway drivers never leak into the menu frame. With no list installed, a canvas render still goes scene → HalfFloat target → graded blit: the Level Editor and the no-post fallback grade the same way.
- **Sizing is the renderer's.** `driver.setSize` is a no-op; `renderer.setSize` / `setPixelRatio` resize the targets and every effect once.
- R3F's frame loop does not render: the pipeline keeps its priority-1 `useFrame`, which applies the frame's parameters and calls `gl.render`. Handing the render back to R3F would need the parameter `useFrame` to run after every camera `useFrame`, which a priority-0 callback cannot guarantee.

`pnpm test:post-parity` is identical to four decimals before and after (grade 0.4509, bloom 0.5786, grade+smaa 0.5786, god rays 0.4682; scene under god rays 0.4509 → 0.4682). Entry chunk 746,342 → 742,987 B (the `EffectComposer` left it); total JS 3,744 → 3,741 kB.

### High → Medium drop: measured, then removed at the source (#574 E.2)

Everything in this section describes the tiered shadow types before #574 E.2. Medium now uses the same `PCFShadowMap` as High, so the drop no longer changes `SHADOWMAP_TYPE_*` and the 21–24 `SHADOWMAP_TYPE_BASIC` links below have no cause left. Same trace, same box (headless SwiftShader, 480×270), 2026-11-19: `main` @ ff6a7ce linked **17** programs on the drop, all `SHADOWMAP_TYPE_BASIC`, and drew no frame in the 6 s window after it; with E.2 the drop links **6**, all `SHADOWMAP_TYPE_PCF` — the same count as the steady-High window before it (segment streaming, not the preset). The history stays because the prelink finding (program keys that differ where the source does not) is still unexplained.

`verification/quality_drop_trace.mjs` (needs `pnpm preview`) boots a live run at High with the adaptive step-down off (`?spawnProfile=1`), lets the menu warm-up run, then writes `medium` through the screenshot harness's `setQuality` — what the adaptive ladder writes — and records every `linkProgram` and rAF interval. Headless SwiftShader (no `KHR_parallel_shader_compile`), three runs each, `main` and #534 E alike: the drop links **21–24 programs**, all `SHADOWMAP_TYPE_BASIC`, inside **one 5–7 s frame**; no program is deleted around it. Phase E does not change this — it rebuilt the post chain, not the shadow-type switch.

A prelink was tried and measured before being dropped: `compileAsync` of the live scene under the new shadow type, with the switch committed after it (and the Canvas `shadows` prop pinned to the committed mode, since R3F re-applies it on every Canvas render). It linked 28–30 programs ahead of the switch and the draw still linked 23: two are the shadow pass's `MeshDepthMaterial`s, which `compile()` never builds, and the rest have shader source identical to a program the prelink had just linked — their three program keys differ in something that never reaches the source. Finding that key part (an unminified dev build that logs `getProgramCacheKey` on both paths) is the next step; until then the drop is a known stall. Note for that work: r185 keeps every program a material has used (`materialProperties.programs`, released only on `dispose`), so a variant linked once is never relinked for the same material.

## Shader warm-up (#466 audit B)

While the menu is up, `experience/ShaderWarmup.tsx` compiles the programs the first seconds of a run need (code in the lazy `shaderWarmupRun` chunk):

1. `compileAsync` of one object per material variant (`shaderWarmupRecipes.ts`: canyon floor / wall river extensions, river / rock / tree prop extensions, water with and without the SWE flow map, weather, splash bow wave, standard and basic shapes) against a warm target scene — the live scene's lights, cloned, and the run's linear fog. The menu has no scene fog, and fog is baked into every program that reads it.
2. One warm frame through a throwaway post chain, drawn from a `useFrame` so R3F's own menu render overwrites it before it is presented: the post passes, the shadow pass's depth materials, and the post-target variants of the recipes and of the menu's own objects (cloned). On `WebGLRenderer` the chain is an effect list (detached from the renderer right after its draw, since a renderer holds one effect list for every canvas render); on the node renderer it is a node `RenderPipeline` from the same `createNodeDriver` the run uses (#576 A.3), released once the run's own pipeline has drawn (the 3 s window below closes) because its targets are canvas-sized.

Both run under a render target (three bakes `NoToneMapping` + linear output into anything drawn into a target, which is every scene draw on the post path) and once per shadow mode the preset can reach in one adaptive step (`warmupShadowModes`: one mode on every preset since #574 E.2, as every tier and its adaptive step down share `soft`). The warm objects and effect chains are held for the session — three refcounts programs per material, and dropping the last holder destroys the program. Off under scripted input unless `?warmup=1`.

Measured on headless Chromium / SwiftShader, default map, High: the first 3 s after Start compiled **65 programs before, 19–20 after** (58 programs in the compile step, 57 more in the warm frame, ~180 ms in the menu). `?debug=1` logs the leftovers by name or key; they are the long tail of per-prop variants (rock / tree extension instancing variants, a few VFX `ShaderMaterial`s and their shadow-depth twins).

**Both backends (#555 A.3).** The count goes through `rendering/programCount.ts`: `info.programs` on `WebGLRenderer`, the pipeline cache on the node renderer (three keeps no program list there; on the WebGL2 backend each render pipeline is exactly one `createProgram` + `linkProgram`, so the units match — `info.memory.programs` counts shader stages and is not used). The numbers land in the `shaderWarmup` debug tap (`window.__watershed.shaderWarmup` under `?screenshot` / `?debug`). `pnpm test:warmup-report` (`verification/shader_warmup_report.mjs`, in the `visual-smoke` CI job) boots the scripted meander run per backend with `?warmup=1` — scripted pages skip the warm-up otherwise, and under `frameloop="never"` the GLSL warm frame is drawn as soon as the compile lands — clicks Start, steps 3 s of sim time (a frame drawn every 6 sim frames), and fails only if a backend cannot be measured. First measurement (SwiftShader, meander, default quality):

| Backend | Warm objects | Warm programs | Warm ms | Warm frame | First 3 s |
|---|---|---|---|---|---|
| GLSL | 62 | 58 | 306 | 116 | **53** |
| TSL (WebGL2) | 62 | 40 | 10,067 | — (node path has no warm frame) | **731** |

The TSL number is the cost Phase B moves onto every boot: the node renderer builds a pipeline per material × render-state variant, its warm-up covers few of them, and its post pipeline is not warmed at all.

### Where the 731 came from (#576 A)

Measured by recording every `linkProgram` (with its vertex and fragment source) and every new node pipeline (with its material, object and render target) on the same scripted meander, SwiftShader, `?material=tsl`. The first 3 s linked 743 programs: **730 distinct vertex shaders over 57 fragment shaders**.

1. **One program per `InstancedMesh` (674 of them).** r185's `createInstanceMatrixNode` (`nodes/accessors/Instance.js`) puts an InstancedMesh's matrices in a uniform buffer whenever `count × 64 B` fits under `getUniformBufferLimit()` — every decoration layer here — and `GLSLNodeBuilder` names that block after the buffer node's id (`uniform NodeBuffer_120884 { mat4 buffer120884[49]; }`). Two meshes sharing one material emit different vertex source, so the node renderer, whose pipeline cache is keyed by source, compiled each mesh on its own. With the block name and size taken out of the source the 743 links are 58 distinct programs. Fix: `rendering/sharedInstancePrograms.ts` reports a limit of 0 on the node renderer, so every InstancedMesh takes three's other path, the matrices as four interleaved instanced `vec4` attributes named by index — what `THREE.WebGLRenderer` does for every InstancedMesh. In r185 the limit has three readers, all instancing size switches (`Instance.js` twice, `RangeNode.js`); `sharedInstancePrograms.test.ts` pins that against the real bundle. **731 → 57.**
2. **No warm frame on the node renderer.** The post pipeline (GTAO, bloom high pass / blurs / composite, the RTT copies, SMAA's three passes, the output quad) and the shadow pass's depth materials were first built by the run. Fix: the node renderer draws the warm frame through a real `RenderPipeline` (step 2 above): +30 programs at the menu. **57 → 46.**

What is left (46, against GLSL's 42 on the same run):

- **Same material, different uniform layout.** Every one of the leftovers sampled (four) is a program for a material the warm-up did build, whose source differs only in uniform numbering and order: the run's declares an extra `vec3` uniform ahead of the matrices (`vec3 nodeUniform91` where the warm program has `mat4 nodeUniform30`), and the lights node's cache key differs between the warm target scene and the run (`LightsNode.getCacheKey()` 7704778411381008 vs 7749388727605348). The likely cause is the light set: the warm target clones the menu's lights, the run has the pooled scene lights (`sceneLightPool.tsx`) — the issue's second hypothesis. Matching the warm target's lights to the run's pool is the next step.
- **Materials the recipes do not build** (critters, mist, foliage cards with their own attribute sets) — the same long tail GLSL has.
- **One rebuild of the post chain** when the adaptive valve steps the preset down on SwiftShader. This one has no GLSL equivalent: `BloomNode` and `DenoiseNode` each carry `uniformArray`s, which compile to uniform blocks named by node id like the instance matrices, so a fresh pass node means fresh source for every pass downstream of it (about a dozen programs). A shared kernel per pass, or stable buffer names in the GLSL builder, would remove it.

| Backend | Warm programs | Warm ms | Warm frame | First 3 s |
|---|---|---|---|---|
| GLSL | 29 | 78 | 61 | **42** |
| TSL (WebGL2), before | 27 | 1,307–1,527 | — | **731** |
| TSL (WebGL2), after | 27 | 1,151–1,408 | 30 | **46** |

`test:warmup-report` now fails when either backend compiles more than 80 programs in the first 3 s, or when the node compile step takes over 5 s. **Warm ms is not comparable across the two rows.** Without `KHR_parallel_shader_compile` (SwiftShader has none), `WebGLRenderer` marks a program ready at once and pays the link on its first draw (`WebGLProgram.isReady`), while the node WebGL2 backend reads `LINK_STATUS` inside `compileAsync` (`WebGLBackend._completeCompile`). The TSL figure is the link time of its 27 programs; a CPU profile of the window puts the node builder's JS at a few hundred ms and the rest in the driver. The issue's < 1 s target is not met on SwiftShader; the 5 s ceiling is a regression guard against the 10 s this step used to take.

The harness also waits for Start to re-arm before clicking it: the node warm frame can start a load after the button first armed, and Start is gated on the loading manager (`bootReady`), so a click in that window was silently dropped (about half the runs on this box before the wait).

`soft` shadows are `PCFShadowMap` now (`shadowMapTypeFor`): r185 deprecates `PCFSoftShadowMap` and rewrites it to PCF, with a warning, on every shadow pass that finds it — the image was already PCF. Asking for it also meant anything compiled outside `render()` saw a type no frame uses.

`extendRiverMaterial` sets `customProgramCacheKey` from its flags. three's default key is `onBeforeCompile.toString()`, identical for every call, so a floor (no moss / triplanar) and a wall with the same maps shared one program — whichever compiled first.

## Real `three/webgpu` types, KTX2 rock textures (#466 Phase D)

- **Typecheck.** `pnpm typecheck` resolves `three/webgpu` and `three/tsl` to three's real declarations (`@types/three`). The 266-line double in `src/rendering/__mocks__/threeWebgpu.ts` is now a vitest alias only (`vitest.config.ts`), and `tsconfig.typecheck.json` excludes `__mocks__`. Turning the real types on surfaced 231 errors, all of them typing: undimensioned uniforms, `attribute()` without a type argument, and Fn params typed `ReturnType<typeof vec2>`. They were fixed with the shared aliases in `src/materials/tsl/nodeTypes.ts` (`Vec2Node`, `FloatUniform`, …). No shader changed, and the post parity numbers are identical. A new TSL API you call has to exist in three, not just in the mock.
- **KTX2.** Rock031 ships as KTX2 too (`public/textures/`, encoded by `scripts/build-textures.mjs` with KTX-Software `ktx` ≥ 4.3; dev-only, outputs committed), with three's Basis transcoder taken from KTX2Loader's own `new URL('../libs/basis/…', import.meta.url)` — a hashed asset locked to the installed three (it used to be copied to an unhashed `public/basis/`, which also shipped the 527 kB wasm twice). `TrackManager` and `BootAssetPreloader` load KTX2 when `shouldUseKtx2(gl)` (`src/rendering/ktx2Textures.ts`) finds a compressed target format, and the JPGs otherwise. Desktop VRAM for the set goes from 28 MB to 7 MB; see `ALLOCATION_BASELINE.md`. Rows are stored bottom-first, so KTX2 (`flipY` false) and JPG (`flipY` true) sample identical texels at identical UVs. A headless check against the JPGs gave mean abs error 1–6/255 unflipped, against 10–24 flipped. Don't encode normals with `--normal-mode`: it repacks to RGB=X, A=Y.

## Material backends (#256 path A)

The migration to WebGPU is split so the two risks land separately: **materials first, graphics API second.**

| Backend | Materials | Renderer | Graphics API |
|---------|-----------|----------|--------------|
| `tsl` (default, #609) + `auto` on a hardware adapter, or `?renderer=webgpu` | NodeMaterial / TSL graphs | `WebGPURenderer` | WebGPU (reversed-Z) |
| `tsl` otherwise, or `?renderer=webgl` | NodeMaterial / TSL graphs | `WebGPURenderer({ forceWebGL: true })` | WebGL2 |
| `glsl` (escape hatch, one release) | ShaderMaterial + `onBeforeCompile` | `THREE.WebGLRenderer` | WebGL2 |

**TSL materials cannot run on `THREE.WebGLRenderer`** — it has no node pipeline. So `?material=tsl` necessarily changes the renderer *class*; `forceWebGL: true` keeps the *API* at WebGL2, which is what makes this an incremental step rather than the all-or-nothing flip that PRs #252/#253 had to revert.

Resolution order (`src/rendering/materialBackend.ts`): renderer-fallback pin → `?material=` → stored debug-panel preference → default `tsl` (`default-tsl`). A `tsl` decision on a browser with no WebGL2 collapses to `glsl` (`unsupported`). Every GLSL game boot — `query-glsl`, `stored-glsl`, `unsupported`, `renderer-fallback` — is counted once per session in `src/rendering/glslEscapeHatch.ts` (stored under `watershed.material.glslEscapeHatch`; the debug panel's *GLSL boots (device)* row, `window.__watershed.glslEscapeHatch()`). The game has no remote telemetry, so the tally lives on the device.

### Graphics API: WebGPU auto (#609)

`src/rendering/rendererApi.ts` decides whether the node renderer negotiates native WebGPU or keeps its WebGL2 backend, inside the async `gl` factory:

| `?renderer=` | Result |
|---|---|
| `webgl` | WebGL2 (`query-webgl`) |
| `webgpu` | Native whenever `navigator.gpu` exists (`query-webgpu`); three still falls back to WebGL2 with no adapter |
| `auto` (default) | WebGL2 if the native gate is closed (`gate-closed`), a device was lost earlier in the session (`auto-device-lost`), the previous boot of the tab failed in any way the boot-crash guard records (`auto-previous-failure`: no-frame, context-lost, device-lost, renderer-throw), or this is a capture run (`auto-capture`: the visual-smoke baselines are WebGL2 frames). Otherwise `navigator.gpu.requestAdapter()` with a 1.5 s timeout: a hardware adapter → native (`auto-webgpu`); a fallback adapter (SwiftShader / WARP, `info.isFallbackAdapter`), none, or a timeout → WebGL2 |

The probe asks for an adapter only; `WebGPURenderer` stays the session's only `requestDevice()` caller. A failed native start drops one rung to the WebGL2 backend, then to the GLSL escape hatch. A device lost mid-run pins the rest of the page to WebGL2 (`pinSessionRendererApiToWebGl2`), so the remount does not walk back into the device that died.

Gameplay does not read the graphics API: the SWE solver is the WASM worker on every renderer (#594 D.2b, `sweBackend.ts`), so a run and its replay give the same splits and SWE checksums on WebGPU and on WebGL2.

### Migrated so far

| Surface | Host | TSL implementation |
|---------|------|--------------------|
| Water surface | `materials/water/createWaterMaterial.ts` | `materials/water/WaterNodeMaterial.ts` |
| Canyon rock / river banks | `materials/river/createRiverSurfaceMaterial.ts` | `materials/RiverNodeMaterial.ts` |
| Slot-canyon walls | `materials/canyon/createCanyonSurfaceMaterial.ts` | `materials/CanyonNodeMaterial.ts` |
| Sky (clouds / stars / moon / TSL dome) | `materials/sky/createSkyMaterials.ts` | `materials/sky/SkyNodeMaterial.ts` |
| Weather particles (Reach) | `materials/weather/createWeatherParticleMaterial.ts` | `materials/weather/WeatherNodeMaterial.ts` |
| VFX ShaderMaterials | `materials/vfx/createVfxMaterials.ts` + `vfxDualFactory.ts` | `materials/vfx/VfxNodeMaterials.ts` |
| Tree / rock / vegetation inject | `materials/foliage/createFoliageSurfaceMaterial.ts` | `materials/foliage/FoliageNodeMaterials.ts` |
| Fish / dragonflies | `materials/critters/createCritterMaterials.ts` | `materials/critters/CritterNodeMaterials.ts` |

CI tracks leftover construction sites in [`scripts/glsl-hosts-allowlist.json`](../../scripts/glsl-hosts-allowlist.json) (`pnpm typecheck` runs `scripts/check-glsl-hosts.mjs`). **`dual`** entries are GLSL factories behind a backend switch — their GLSL branches stay only as long as the one-release escape hatch (#609). **`residual`** entries may **only shrink** (new live GLSL hosts fail CI unless listed). Scene-material migration is finished when every live host is `dual` or `dormant`; `PostProcessingPipeline.tsx` was the last `residual`; since epic #434 B2 it is `dual` (three's `setEffects` output chain on `WebGLRenderer` — the JSM `EffectComposer` until #534 E — node `RenderPipeline` on `WebGPURenderer`) and `maxResidual` is `0`. Native WebGPU (`forceWebGL: false`) is gated by [`src/rendering/nativeWebgpuGate.ts`](../../src/rendering/nativeWebgpuGate.ts): open while residual is empty **and** `POST_STACK_PORTED` holds. Listing a new residual host closes it again.

Every host takes the backend as its first argument, never throws, and reports the backend it actually produced — a TSL failure (module not loaded, TSL surface drift) degrades to GLSL instead of taking the Canvas down.

`createGameRenderer` `import()`s `three/webgpu` and awaits `materials/nodeMaterials.ts` while building the node renderer, and that import is the only way in: `three.webgpu-*.js` (673 kB minified at r185) is a lazy chunk, not modulepreloaded, and an escape-hatch (GLSL) boot never fetches it. Since #609 the default boot does, so the node chunks are in the service worker's precache (`scripts/precache-plan.mjs`). `createVfxMaterials.ts` reads `VfxNodeMaterials.ts` from the lazy `nodeMaterials` cache rather than importing it (#485 A) — the static import that used to keep the node library in `index-*.js` is gone; checked again for #576 A.4 (the entry imports `three.webgpu` only through `import()`). Since r178 `three.webgpu.js` imports the same `three.core.js` as `three`, so a TSL session carries one core, not two. The node post graph is its own chunk (`nodePostPipeline-*.js`), loaded only by the node renderer.

### Known gaps on `?material=tsl`

Water surface, vs the GLSL original — **closed in #399 phase A**:

- ~~planar reflection texture sample~~ — ported. The sample UV comes from re-projecting the interpolated world position (`cameraProjectionMatrix * cameraViewMatrix`) rather than from `gl_FragCoord`, because framebuffer origin differs between the WebGL2 and native WebGPU backends and `viewportUV` would flip under phase C.
- ~~canyon god rays~~ — ported. `if (godRayStrength > 0.001)` becomes a `step()` mask, same cutoff, no branch.
- ~~flow-map driven flow bias~~ — ported as a **build-time variant** keyed on `init.flowMap`, mirroring the GLSL `USE_FLOWMAP` define. A boot with no flow map pays no sampler.
- ~~per-fragment displacement re-evaluation~~ — the field, its 4-sample normal, wave, current, world position and view direction are now vertex-stage `varying()` nodes, the same set the GLSL vertex shader writes. This also removed two silent divergences: the fragment used to sample the field in WORLD XZ where GLSL uses LOCAL XZ, and `vWorldPos` used to be the displaced world position where GLSL publishes the undisplaced one.

**Deferred, permanently:** per-biome dynamic fragment shaders loaded by `useShaderLoader`. That hook fetches GLSL *source text* from a backend and swaps it into the `ShaderMaterial`; a node graph has no "compile this string" equivalent. A biome that sets `shaderId` gets its custom fragment shader on `?material=glsl` only — this is a property of the mechanism, not an unfinished port.

Scene-wide:

- **Post-processing has one stack per renderer (epic [#434](https://github.com/ford442/Watershed/issues/434) B2).** `PostProcessingPipeline.tsx` picks by renderer class: on `THREE.WebGLRenderer` it drives three's own HDR output, `renderer.setEffects` with JSM `Pass`es (#534 E; the JSM `EffectComposer` before it — and not `@react-three/postprocessing`, which crashes on R3F v9, and not the standalone `postprocessing` package — neither is a dependency); on the node `WebGPURenderer` it drives three's node `RenderPipeline` (r183's name for `PostProcessing`), built in [`src/components/postProcessing/nodePostPipeline.ts`](../../src/components/postProcessing/nodePostPipeline.ts). Never both. The pass set is the same — SSAO (GTAO at half resolution on the node path, normals reconstructed from depth so no scene material needs MRT, then `denoise()` as the JSM pass blurs, and faded out over 40–80 m of view distance because depth-reconstructed normals band into stripes on the sky dome and far walls) → god rays → bloom → hue/saturation → chromatic aberration → vignette → waterfall rainbow — and both drivers read one per-frame parameter function, [`postFrameParams.ts`](../../src/components/postProcessing/postFrameParams.ts). On the node path, bloom / GTAO / the god-ray march / the chromatic-aberration render target are structural: a quality-preset toggle rebuilds the output node, so Low does not pay for them. The node module loads with the node renderer (`nodePostLoader.ts`), like the node materials.
- Dormant GLSL modules (`CausticsMaterial.ts`, `EnhancedWaterMaterial.ts`) are unused and listed as `dormant` on the allowlist.
- Weather particles are Reach-mounted (`ReachManager`), not the default treadmill.
- **`three` and `three/webgpu` share one core since r171** — both entries import `build/three.core.js`, so at the r178 pin `(await import('three/webgpu')).DirectionalLight === THREE.DirectionalLight`, and r168's `WARNING: Multiple instances of Three.js being imported` is gone from the console. Through r170 `three/webgpu` carried its own copy of the core (`resolve.dedupe` could not merge two entry files), and `NodeLibrary` indexed both its tables by something that did not survive that split. [`src/rendering/nodeLibraryBridge.ts`](../../src/rendering/nodeLibraryBridge.ts) re-registers `three`'s side after `renderer.init()`. **At r178 it bridges nothing** — `nodeLibraryBridge.test.ts` pins that against the real `three.webgpu.js` bundle, not the test double — and it stays as the guard for the next bump:
  - **Lights** — `lightNodes` is a WeakMap keyed on the light class, so with two cores every light R3F built from `three` missed. r168's `LightsNode` then reached `new null( light )` and threw on the first lit material; `?material=tsl` rendered an empty canvas because of it. (r178 warns and skips the light instead.)
  - **Materials** — r168 keyed `materialNodes` by `materialClass.name` while lookups use `material.type`. Those agree only until a minifier renames the class, so **production only**, a plain material logged `NodeMaterial: Material "…" is not compatible.` and was silently replaced by a blank `NodeMaterial`. r178's `StandardNodeLibrary` keys by the type strings itself, which is what the bridge used to add.
  - The library lives at `renderer.library` since r178 (r168: `renderer.nodes.library`), and `addMaterial()` takes the type string. Any future class-identity lookup needs the same treatment; `.isXxx` flag checks are unaffected.
- **A zero-count `InstancedMesh` will not compile under a node material.** `InstanceNode.setup` builds the instance matrices as a UBO whenever `count <= 1000`, and the GLSL backend prints the array size as `bufferCount > 0 ? bufferCount : ''` — so `count === 0` emits `uniform NodeBuffer_N { mat4 bufferN[]; };`, an unsized array in an interface block, which GLSL ES 3.00 rejects. Every empty decoration layer killed its own program (~103 link failures on a boot). Verified in isolation on r168: count 0 fails, counts 5 and 1200 are clean; the classic `WebGLRenderer` never cared. r178's `InstanceNode` sizes that buffer as `Math.max( count, 1 )`, which removes the unsized array on paper — but the UBO still keeps whatever size the program was compiled at, and the render-object cache key only changes when `count` crosses 1, so the guards stay until a runtime re-measure says otherwise. Two guards cover it — **mount instanced geometry through them (or a decoration pool, which never builds at count 0: *Decoration pools*), never `<instancedMesh>` or drei's `<Instances>` directly**:
  - [`NonEmptyInstancedMesh`](../../src/rendering/instancing/NonEmptyInstancedMesh.tsx) for raw `<instancedMesh>` mounts, keyed on `args[2]`.
  - [`NonEmptyInstances`](../../src/components/NonEmptyInstances.tsx) for drei `<Instances>`, which mounts as `args={[null, null, 0]}` and only assigns `.count` from its subscribed children in `useFrame` — so an empty layer never leaves zero.

`?renderer=webgpu` on the **GLSL** escape hatch is ignored (`WebGLRenderer`, and no longer persisted as `webgl`). On **TSL** native WebGPU is `rendererApi.ts`'s call (`auto`, or forced by `?renderer=webgpu`) while `canEnableNativeWebgpu()` is true (it is, since #434 B2). gpu-chores adopt the renderer's `GPUDevice` only when the backend is native — they never `requestDevice()`. r185's WebGPU backend does not `fetch()` its WGSL, so production CSP needs no `data:` in `connect-src` for it (the old `cspProbe.ts` is gone: both of its branches fell back to `WebGLRenderer` alike). The node scene pass is single-sampled (`samples: 0`, like the GLSL scene target below Ultra): a multisampled depth texture cannot be sampled by GTAO on native WebGPU. Known browser caveat: Chromium builds that expose Blink's experimental WebGPU features (e.g. `--enable-unsafe-webgpu` on Chromium 141) carry an older `GPUTextureViewDescriptor.swizzle` IDL and reject r185's `swizzle: 'rgba'`; headless checks should add `--disable-blink-features=WebGPUExperimentalFeatures`.

### Visual smoke matrix

```bash
pnpm build && pnpm preview --port 4173
pnpm test:visual-smoke            # default (TSL) baselines
pnpm test:visual-smoke:glsl       # ?material=glsl escape hatch, baselines suffixed __material-glsl
pnpm test:post-parity             # post chain (Δ mean luma < 2%) + one scene per dual host (own Vite server)
pnpm test:warmup-report           # shader warm-up program counts, GLSL and TSL (needs the preview)
```

`VISUAL_EXTRA_QUERY` appends a query to every shot and namespaces the captures, so a TSL run can never overwrite GLSL baselines. All four run in the required `visual-smoke` CI job since #555 A; before it, the TSL path was opt-in and nothing stopped it regressing.

### Per-host parity (#555 A.2)

`pnpm test:post-parity` also renders one scene per dual host in `scripts/glsl-hosts-allowlist.json` (`src/debug/hostParity.ts`): the host's own factory, called with `'glsl'` on `THREE.WebGLRenderer` (HalfFloat output, as `createGameRenderer` builds it) and with `'tsl'` on `WebGPURenderer({ forceWebGL: true })`, both graded the same, at sim time 2 s. `verification/post_parity.mjs` pixelmatches the two frames (threshold 0.15) and fails a scene over its `maxMismatch`, or one whose TSL draw built a GLSL material (a twin that threw and fell back). `scripts/check-glsl-hosts.mjs` (in `pnpm typecheck`) fails when a dual host has no scene. `POST_PARITY_SHOTS=<dir>` writes both frames and the diff; `POST_PARITY_ONLY=hosts` skips the post half.

The budgets are a ratchet set just above SwiftShader's measurement when the scenes landed — lower one when a twin is brought closer, never raise one to land a look change on one backend:

| Scene | Host | Mismatch | Budget | What differs |
|---|---|---|---|---|
| canyon wall | `CanyonMaterial.ts` | 0.00% | 0.5% | — (mean \|Δ\| was 5.2/255: per-fragment normals, fbm heights and a 4-octave streak; stage-for-stage port, #555 A.2) |
| canyon wall low | `CanyonMaterial.ts` | 0.00% | 0.5% | — (the waterline: wetness, moss band, high-water mark, caustics) |
| river bank | `RiverShader.ts` | 0.00% | 0.5% | — (mean \|Δ\| was 1.6/255) |
| river waterline | `RiverShader.ts` | 0.00% | 0.5% | — (moss, wet darkening and caustics across the water line) |
| river debris | `RiverShader.ts` | 0.00% | 0.5% | — (instanced, untextured, instance colour, no moss) |
| rocks | `RockShader.ts` | 0.00% | 0.5% | — (was 2.12%: wetness / streak / dust / rim terms, #555 A.2) |
| trees | `TreeShader.ts` | 0.00% | 0.5% | — (was 0.72%: sway phase, card mask, SSS, wet sheen) |
| vegetation | `VegetationShader.ts` | 0.00% | 0.5% | — (was 2.03%: blade sway phase from the instance origin) |
| water | `createWaterMaterial.ts` | 0.00% | 0.5% | streak detail, under the pixel threshold |
| sky | `createSkyMaterials.ts` | 0.00% | 0.5% | star sprite edges, max \|Δ\| 8/255 (was 1.55%: TSL stars drew no points, #594 B.2; 0.04%: 2-octave clouds, camera-lit moon) |
| sky dusk | `createSkyMaterials.ts` | 0.00% | 0.5% | star sprite edges, max \|Δ\| 10/255 (was 1.46%: golden clouds, moon terminator) |
| weather | `createWeatherParticleMaterial.ts` | 0.00% | 0.5% | — (was 61.06%: no visible rain / snow / splash, #594 B.2) |
| critters | `createCritterMaterials.ts` | 0.00% | 0.5% | — (was 0.27% without wings in the scene: the flap never applied; the wings now have their own twin) |
| vfx | `vfxDualFactory.ts` | 0.32% | 0.5% | sheet streak detail (was 7.91%: TSL mist drew nothing, the rainbow had no fresnel, #594 B.2) |
| post chain | `PostProcessingPipeline.tsx` | Δ luma ≤ 0.19% | 2% | (the existing #466 scenarios) |

**Point particles on the node renderer (#594 B.2).** A `THREE.Points` draws one pixel per particle on both node backends: WebGPU has no point size, and three's WebGL2 node backend pins `gl_PointSize = 1.0`. Every sized particle layer (rain, snow, splashes, stars, sun-shaft motes) is built through `src/materials/particles.ts`: `THREE.Points` on GLSL, and on TSL one quad drawn `count` times (`InstancedBufferGeometry`, per-particle attributes under their GLSL names, the centre as `particleCenter`) with a `PointsNodeMaterial` on its sprite path. `materials/tsl/pointSprites.ts` writes `gl_PointSize` as `sizeNode` with the same meaning (no three attenuation, divided by the DPR three multiplies in). Hosts update the per-particle centre through `particleCenters(geometry)`, never `attributes.position`.

**Fog (#594 B.2).** Every scene is drawn under a linear fog in its background colour (`Fog(bg, 4, 40)`, the run's `Fog(color, 20, 150)` scaled to the scenes), so the numbers above are with fog. A GLSL `ShaderMaterial` never fogs; a node material does unless `fog: false`. Without scene fog the harness could not see that: the node sky (stars at 150–280 m, past the run fog's far plane) measured clean and drew no stars in a run. Every node twin of a `ShaderMaterial` host sets `fog: false` (the VFX factory does it for all of them); twins of built-in materials (`onBeforeCompile` hosts) keep three's fog on both sides.

The weather, sky and VFX gaps closed in #594 B.2 (the rock albedo in #580). #555 A.2 closed the rest bar the VFX sheet: the twins now port their GLSL hosts stage for stage. pixelmatch at 0.15 hides a mean |Δ| of about 5/255, so the residue was also read at thresholds 0.05 / 0.02; every scene but vfx, water and weather is now within 1/255 except star sprite edges.

**Stage hooks (`materials/tsl/stageHooks.ts`).** Two GLSL edits have no node-material slot. A vertex edit to `transformed` runs in mesh space *before* `instanceMatrix`, while r185's `positionNode` runs after instancing: `setPreInstancePosition(material, node)` re-implements `instance()` so the node lands first, and exposes the instance origin (`instanceMatrix[3].xyz`) as `instanceOrigin` for per-instance phases (foliage, critter flap / swim). A `color_fragment` edit sees colour × map × vertex / instance colour, which `colorNode` does not: `setDiffuseColorPost(material, rgb)` rewrites `diffuseColor` after it resolves (rocks, river). `stageHooks.test.ts` pins the r185 bundle statements these mirror, so a three upgrade that moves them fails a test. The harness's node renderer calls `shareInstancePrograms` as the game does, so instance matrices arrive as instanced attributes on both sides.

## Why the GLSL escape hatch never sees WebGPURenderer

The legacy GLSL materials crash inside `WebGPURenderer`'s `NodeMaterial` / TSL pipeline if they are routed there (emergency PRs #252 and #253):

- GLSL factories (`RiverShader.ts` inject, `CanyonMaterial.ts`, `FlowingWater` via `createWaterMaterial`) stay on `THREE.WebGLRenderer`.
- Post-processing — the `setEffects` / `UnrealBloomPass` driver is WebGLRenderer-only (the node driver serves the default).

So on `?material=glsl` `createGameRenderer()` returns `THREE.WebGLRenderer` whatever `?renderer=` says. The material backend decides the renderer class, never the reverse.

**Deleting the escape hatch (#609 item 6) is a follow-up, not part of the flip.** Its checklist: the 11 hosts on `scripts/glsl-hosts-allowlist.json` and `src/utils/*Shader.ts`; the `setEffects` post stack (`composerDriver.ts`, `composerPasses.ts`); `hostParity.ts` / `parityFrame.ts` (nothing left to compare); `check-glsl-hosts.mjs` replaced by an ESLint "no `onBeforeCompile`" rule; the `glsl` backend and its reasons; and the one non-game GLSL Canvas, the Workshop, whose drei `<Grid>` is a `ShaderMaterial` and needs a node-material grid first. Before deleting, read the device counter on a few real machines and the `visual-smoke-glsl` job's history.

## Non-gameplay Canvases

The Level Editor Canvas consumes the same contract (`deriveEditorContextOptions()` → `createGameRenderer()`), not a raw `gl={{ antialias: true }}`. It pins the `high` preset — an authoring tool wants the default look, not whatever the player last picked for performance — and pins `EDITOR_ENVELOPE` (`CAPTURE_ENVELOPE` with backbuffer MSAA back on — the editor has no post chain, so the context's `antialias` is the only AA it gets), which keeps the caveat check off, because a slow editor beats an editor that will not boot. It does not run boot negotiation; it is not the game. Any future offscreen or debug Canvas should do the same: one derive function, one apply function, so a change to the contract cannot silently skip a surface.

## Debug UI

Enable the debug panel with `?debug=1`:

- **Renderer buttons** — `Auto` / `WebGPU` / `WebGL2` (remounts the Canvas). The panel shows the renderer produced and why `auto` chose it (`rendererApiReason`).
- **Material buttons** — `TSL` / `GLSL` (remounts the Canvas). The panel shows the backend actually produced plus why, so a silent fallback to GLSL is visible, and **GLSL boots (device)**: the escape-hatch counter.
- **Wireframe overlay (G)** — scene-wide geometry wireframe.
- **Physics colliders (F)** — Rapier debug wireframes + HUD snapshot (P to log).

## Architecture

```
App.tsx
  └─ Canvas (key = buildCanvasIdentityKey: renderer preference + material backend
     +          + creation-only context attributes + recovery epoch — NOT quality)
       ├─ dpr / shadows / gl context attributes from deriveRendererContextOptions()
       ├─ RendererQualitySync → applyRendererQualityUpdate() on preset change
       └─ createGameRenderer()  ← async gl factory
            ├─ material=tsl (default) → decideRendererApi()  (rendererApi.ts)
            │     ├─ webgpu → WebGPURenderer, native, reversed-Z
            │     └─ webgl2 → WebGPURenderer({ forceWebGL, context: probed })
            │   + await loadNodeMaterials() / loadNodePost()
            │   ladder: native → WebGL2 backend → GLSL WebGLRenderer (pinned, counted)
            └─ material=glsl (escape hatch, Workshop) → THREE.WebGLRenderer
       └─ Experience (shared scene graph)
            ├─ RendererDiagnosticsMonitor → rendererState store
            └─ WireframeDebug / PhysicsDebugOverlay
```

Module-level stores cross the Canvas boundary:

- `src/rendering/rendererState.ts` — active backend name + active material backend (read by DebugPanel)
- `src/debug/perfMetrics.ts` — draw calls, FPS, heap
- `src/rendering/gpuChores/statsStore.ts` — SWE height min/mean/max + chore backend (read by DebugPanel)

## Domain vs chores vs TSL (#369)

These are three separate GPU/compute stories. Do not treat them as one “WebGPU path.”

| Layer | What it is | Device |
|-------|------------|--------|
| **Domain hydrology** | WASM SWE visual heightfield | CPU WASM. The only live heightfield stepper. |
| **TSL path** | NodeMaterial shading (the default) | `WebGPURenderer`: native WebGPU on `auto`, or WebGL2 on the wire. **Not a sim.** |
| **Chores** | `grid-reduce` / `luma-histogram` / `downsample-2d` / blur for HUD thumbs | Adopt that session device; else WASM → JS. See [`GPU_CHORES.md`](./GPU_CHORES.md). |

| **GPU particles** | Visual particle fields as TSL compute (#595 A) | The node renderer's own device, either backend. **Never read by the sim.** See *GPU particles* below. |

One sim backend per heightfield. Missing WebGPU does not change production water (node materials on WebGL2 + WASM SWE). `?no_gpu_compute` closes chores compute only.

## GPU particles (#595 A, #576 F)

On a node renderer (`?material=tsl`, either backend) the visual particle systems live and die on the GPU. One TSL compute kernel (`src/rendering/compute/particleCompute.ts`) steps a **field**: four `instancedArray` vec4 planes per slot (`posAge`, `velLife`, `look`, `phys`; layout in `particleBursts.ts`), one thread per slot.

- **Emit.** The CPU never writes the planes. A host describes a spawn as a **burst**: origin, an offset box, a ring, an angle range (random, or spaced evenly for an arc), radial / up / base velocity, and ranges for life, size, rotation and spin, plus gravity, a drag rate, a drawn bob and `collide`. Up to 16 bursts a step ride a 160-vec4 uniform array. Each burst owns a run of ring slots (`ParticleRing`, newest wins when full), and a thread in that run draws its particle from PCG keyed on (burst seed, index in burst). Further bursts wait for the next step.
- **Integrate, collide, die.** Euler, then gravity and `v ·= exp(−drag·dt)` (the CPU's `0.98` per 60 Hz frame is `dragFromPerFrameDamp(0.98)`). A `collide` particle dies falling through the field's water plane. A waterfall **chute** re-enters a particle that left its bottom at a fresh x / z, keeping its velocity (`particles.cpp`'s recycle). Age past `maxLife` kills.
- **Both backends, one kernel.** Every thread reads and writes only its own slot and writes all four planes. That is what three's WebGL2 node backend needs: compute runs there as transform feedback, one output per plane, and four is the ES 3.0 minimum for separate attributes. Don't add a fifth plane.
- **Draw.** `particleDraw.ts` reads the planes as instanced attributes (`toAttribute()`): a base mesh repeated `capacity` times, dead slots at size 0, so a field is one dispatch plus one draw. The materials keep the CPU looks: splash / foam cubes pop in then shrink, the mist crown half-fades, the waterfall's lit planes tumble about x, pillar dust shrinks, and the rain splash is the weather layer's point sprite.

| Host | CPU path (GLSL, `?particles=cpu`) | GPU path |
|---|---|---|
| `WaterfallParticles` | native SoA (`initWaterfallParticles` / `stepWaterfallParticles`) or JS pool, then one `setMatrixAt` per particle | `WaterfallParticlesCompute` → `createWaterfallSpray`: a 4 096-slot field filled once, chute recycle, `instanceCount` = the eased count |
| `SplashSystem` | `ParticlePool` + `stepSplashParticles`, matrices per particle | `createSplashGpu`: splash + foam field, mist field |
| `WeatherSystem` rain splash | spawn-time attributes written per spawn | `createRainSplashGpu`: one box burst per frame at the water plane |
| `PillarDustVFX` | `ParticlePool`, JS integrate | `createDustGpu`: one burst per `pillarBreak` |

The GPU column's builders are in `particleRecipes.ts`: each host's fields, draws and burst shapes (the CPU spawn ranges they match are named per burst).

**Gate** (`particleComputeGate.ts`, three-free): the scene builds node materials, the renderer has `compute` (never `THREE.WebGLRenderer`), the lazy compute modules are loaded (`particleRecipes` rides the node-material cache, `materials/nodeMaterials.ts`), and `?particles=cpu` is not set. Otherwise the host keeps the CPU / native integrate (#390), which is the documented fallback.

**Off the boot path.** A GLSL session never downloads the kernel, the draws or the burst packer: the hosts reach them only as `ParticleGpu.recipes`, and pass a seed as a unit draw from their own stream (`burstSeed` runs in the recipe). A host that imported `particleBursts.ts` directly would hoist the ring, the queue and the packer into the entry chunk, because the lazy chunk imports them too. The entry carries the gate, `useParticleGpu` and each host's branch (+1.8 kB, `build-budget.json`).

**Gameplay is untouched.** Which frames splash, the SWE disturbances and the foam gate's two draws from the run's stream are decided in `SplashSystem` before either path runs. Burst seeds come from each host's own visual `createRng` stream. Replays, ghosts and `test:campaign` cannot see which path drew the particles.

**Parity gate.** `pnpm test:particle-compute` runs the kernel on native WebGPU and on the WebGL2 node backend in headless Chromium (SwiftShader), reads the planes back, and compares them slot by slot with `stepParticleFieldReference`, the same kernel in TypeScript (f32 via `Math.fround`). It runs three scenarios: splash / foam / mist with collisions and a burst overflow, a 2 048-slot chute with a changing active limit, and ring wrap with overlapping bursts. It also draws every particle material into a target and requires pixels. Measured on SwiftShader: worst |Δ| 8.8e-4 relative over 150 steps, 0 slots diverged on either backend. The draws are cheap; the gate's tolerance (2e-3, ≤ 1 % of slots allowed to take the other branch of a threshold by an ulp) is for the GPU's `sin` / `cos` / `exp`.

**Deliberate look changes on the GPU path:**

- Splash droplets die on re-entering the water instead of falling through it until they age out.
- Foam bobs by 5 cm. The CPU path sums a per-frame sine, which lifts foam up to ~0.8 m at 60 Hz.
- Waterfall droplets tumble at a steady per-droplet rate. On the CPU path a shared dummy's rotation advanced 0.05 rad per particle per frame, which re-randomised every droplet every frame.

**Counts (A.3, provisional).** The GPU waterfall multiplies the CPU count by tier: Low ×1, Medium ×2, High ×3, Ultra ×4, capped at 4 096 (`waterfallFlow.ts`). On High, segment 14 goes from 400 cruise / 500 fast to 1 200 / 1 800. The spray light stays as bright as the CPU path's. These multipliers are not measured: the perf-trace gate only reports render spans on SwiftShader, so it can't confirm them until it runs on a GPU (#592).

**`particles.cpp` inventory (A.2).** Its only consumers are visual: `systems/pools/nativeParticles.ts` (main thread) and the sim worker's `PARTICLES_*` commands (`sim/simParticles.ts`, `sim/simWorkerCore.ts`), both on behalf of `WaterfallParticles` and `SplashSystem`. The headless harness reproduces SplashSystem's gameplay half "and nothing of its particles" (`sim/headless/headlessWater.ts`), and no sim system, force or ghost reads particle state. The ABI entries (`allocateParticleSoA`, `freeParticleSoA`, `initWaterfallParticles`, `stepWaterfallParticles`, `stepSplashParticles`) stay while GLSL is the default renderer path, because GLSL can't run compute and uses them. They are retired with an `abi.def` bump when #594 E deletes that path. Until then the JS integrate (#390) is the fallback.

## Decoration pools (#595 B)

Every TrackSegment used to mount its own instanced mesh per decoration kind (grass, each tree species, each mushroom part, …), so a frame's draw calls were *kinds × mounted segments* in every pass that saw them: scene, each shadow cascade, the planar reflection. Decorations now go through **treadmill-wide pools**: one `InstancedMesh` per kind × variant for every mounted segment (`src/rendering/instancing/`).

- **Mount.** `TrackManager` wraps its segments in `InstancePoolHost`; `TrackSegment` provides its segment id as `PoolOrdinalContext`. A decoration renders `<PooledInstances spec variant geometry material items/>`: the pool key is `spec.id:variant`, so everything the geometry or material depends on (palette, species × season, flow speed, the shared rock material's uuid) goes in `variant`. Geometry and material are factories the pool calls once per key (it owns and disposes them), or shared objects it only reads. The layer's instances become one **block**, moved from its anchor's space into the host's; `spec.frame(material, state)` replaces each component's `useFrame` (wind time, the trees' rustle eye) and runs once per pool. `spec.renderOrder` keeps a transparent kind after the water (sun shafts, rock foam).
- **Animated layers.** Fauna move their instances on the CPU every frame. `usePooledLayer({ spec, variant, geometry, material, count })` gives such a layer a fixed-size block and the calls it used to make on its own mesh (`setMatrixAt`, `setColorAt`, and `setAttributeAt` for a per-instance attribute the material reads, declared as `spec.attributes`: name → item size, e.g. the dragonflies' and fish's `instancePhase`); `commit()` replaces `instanceMatrix.needsUpdate = true`. The floating objects keep their `InstancedRigidBodies` per segment (colliders, water forces and the matrices Rapier writes are untouched); that mesh gets an invisible material, which both renderers skip in every pass, and its matrices are mirrored into the `floating-object` pool after SimCore's step. A commit moves the block into host space and flushes the pool at once, so the write reaches the GPU in the frame that made it whatever order the frame callbacks run in (the post pipeline renders at priority 1, after all of them). A flush merges with a range the renderer has not uploaded yet, so several commits a frame lose nothing.
- **Layout.** Blocks are contiguous, in camera order: the segment the camera is in, the segments ahead nearest first, then the ones behind. The focus moves with 2 m hysteresis; a move rewrites the pool once (a few hundred matrices, one ranged upload).
- **Cull (B.2, WebGL2 and the node renderer alike).** Each camera that renders a pool (scene, every shadow camera, the reflection camera; `onBeforeRender` / `onBeforeShadow`) draws a *prefix*: up to the last block in its frustum and within the fog's far end of the player's eye (`Fog.far`, or where `FogExp2` reaches 99.9 %). Looking downstream that drops every block behind and every one past the fog. A block whose anchor chain is hidden (pond / rim-tree draw distances) keeps its slot with zeroed matrices. A kind whose shader grows the instance past its geometry (the mist billboards, sized by `instanceScale` in the vertex stage) gives its pool geometry a `boundingSphere` that covers the largest, so a block is never culled while a sprite reaches into view.
- **Node renderer.** `mesh.count` stays at the capacity and the drawn count goes through `InstancedBufferGeometry.instanceCount`: the node builder sizes the matrix buffer from `mesh.count` at its first build (see the zero-count note above). Growing past the capacity builds a new mesh. A pool empty for 600 frames is disposed.
- **Not `BatchedMesh`.** r185's WebGPU backend draws a `BatchedMesh` with one `drawIndexed` per instance (no multi-draw-indirect in WebGPU), and every flora shader (`VegetationShader` / `TreeShader` / `RockShader` and the TSL twins) reads `instanceMatrix`. Instanced pools keep both.
- **Not yet.** WebGPU compute + indirect culling and per-instance LOD selection (the rest of B.2) are a follow-up. The CPU block cull already takes most of what per-instance culling would.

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

The Foliage layer used to sway by rotating its whole mesh about the segment origin, which moved instances metres away from it; it now uses the vegetation wind material (a deliberate look fix). Fern and reed clump shapes are built once per pool from a fixed seed, not once per segment. Hanging growth (canyon walls) sways with the same wind material instead of its own per-segment `useFrame`. The transparent kinds keep their old draw order through `spec.renderOrder` (rock foam, rapids and fish rings 0.5, mist / fireflies / sun shafts / dragonfly wings and trails 1, shaft dust 2; the shaft motes stay a per-segment `Points` at 3). Two fixes rode along: the sun shafts read the frame time from `clock.elapsedTime` (they called `clock.getDelta()`, which resets R3F's shared clock mid-frame), and hanging growth and the fish have the white vertex-colour attribute their `vertexColors` materials read (GLSL read whatever the GL context last left in that slot; the node material ignored it). The dragonfly mesh had two material groups (body, wings); a pool draws one material, so they are two pools over the same vertices.

**Shadows once a frame (found by the B.3 census).** On the GLSL path three's `render()` draws the shadow maps *before* it hands the scene to the effect chain's render pass (r185 `WebGLRenderer.render`: `shadowMap.render`, then `skipSceneRender` when the output has a render pass). `SceneRenderPass` switched `shadowMap.autoUpdate` off only after its own draw, so every shadow caster was drawn twice a frame from identical inputs; it now switches it off before (`PostProcessingPipeline.tsx`), and the driver's `render()` restores it. The image is unchanged; on the meander that is ~25 draws a frame and a whole shadow pass of GPU work.

**Gate (B.3).** `FrameWorkTimer` writes the frame's draw calls (every pass) as the trace counter `renderer draw calls`. `pnpm test:perf-trace` gates `main/renderer draw calls` as a raw count (`"unit": "count"` in `perf-baselines/tolerance.json`: not calibration-normalised, +10 % and 25 calls). Scripted frames that stub out the render are not sampled. The debug API's `__watershed.renderInfo` reads the same numbers.

### Simulated surface field (`sweFlowMap`)

**Both SWE textures are `HalfFloatType` with `LinearFilter` (#554 B.1).** `R16F` / `RGBA16F` filter linearly on every WebGL2 GPU; the `RGBA32F` / `R32F` they used to be filter only behind `OES_texture_float_linear`, which most mobile GPUs lack, so there the 128 × 80 window was sampled nearest-neighbour and the displacement, foam contour and streak axis read as cell-sized stair steps. `sweHost.uploadHeightTexture` packs the field into one `Uint16Array` per texture (`systems/water/halfFloatPack.ts`, bit-identical to `DataUtils.toHalfFloat`, ~0.1 ms per upload) — no allocation per frame, and half the upload bytes. Half precision is ~3 significant digits, plenty for η about the mean depth (the shader subtracts `sweMeanDepth`), velocity, depth and divergence; the CPU readers (forces, `sampleSWEFlow`) read the sim's float arrays, never the textures.

Besides the η height texture, `WaterForceSystem` uploads a second RGBA half-float `DataTexture` on the same `fieldVersion`: `(u, w, depth, div)` — solver velocity (m/s), depth `H + η − b`, and horizontal divergence (1/s), packed from the CPU mirror by `packSweSurfaceField` (`systems/water/sweSurfaceField.ts`; on the WGSL backend that is the readback mirror, never the compute buffer). Both hosts (`FlowingWater.tsx`, `WaterNodeMaterial.ts`) read it in the **fragment** stage: streak axis follows `(u, w)` above a speed threshold (else the authored `(0, −1)`), foam rises at the wet/dry contour and where divergence is positive, and analytic chop is scaled by `SWE_ANALYTIC_SCALE` inside the window. Every SWE-driven term is multiplied by `sweWindowMask` (0 when `sweEnabled < 0.5` — the `low` preset — or outside the grid, feathered at the border), so far-field and `low` water is the analytic shader unchanged. Thresholds live in `WATER_SHADER` (`constants/game.ts`); the streak scroll *sense* is unchanged, only its axis follows the flow.

## Visual notes

- **Default (`?renderer=auto`)**: node materials on native WebGPU where the adapter probe passes, WebGL2 elsewhere (#609).
- **`?renderer=webgl`** keeps the node renderer on its WebGL2 backend (`forceWebGL: true`).
- **`?material=glsl`** is the escape hatch: `THREE.WebGLRenderer`, legacy GLSL hosts, the `setEffects` chain.

## Scene light count is fixed (#487 Phase B)

three.js bakes the number of lights of each kind (`NUM_POINT_LIGHTS`, `NUM_HEMI_LIGHTS`, …) into
every lit program, GLSL and node materials alike. A light that mounts with a treadmill segment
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
| `src/rendering/createRenderer.ts` | Async renderer factory |
| `src/rendering/nativeWebgpuGate.ts` | Native WebGPU (`forceWebGL: false`) gate — open while no residual GLSL host remains and post is ported |
| `scripts/glsl-hosts-allowlist.json` | Residual / dual / dormant GLSL construction sites |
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
