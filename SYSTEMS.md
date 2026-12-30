# SYSTEMS.md — Watershed Orchestration Layer

Reference for the Reach / Biome / LOD / Splash systems, live-wired water components,
and the WASM acceleration module. Core orchestration lives in `src/systems/`; water
reflection lives in `src/components/` and mounts via `WaterStack` in `InnerExperience.tsx`.
Player/raft water-contact VFX is owned solely by `SplashSystem`.

For narrative context see [`CLAUDE.md`](./CLAUDE.md).

---

## Data-Flow / Dependency Graph

```
GameState (Zustand) ── shared state ──────────────────────────> (all systems read/write)

LODProvider ──quality/config──> BiomeProvider ──biome palette──> scene
                                      │
ReachStreamer ──ReachManifest──> ReachNormalizer ──NormalizedSegment[]──> ReachManager ──wraps──> TrackManager ──> TrackSegment
  (fetch /api/reaches)                     │                                    │
                                           │                                    ├──> ReactiveAudio
journeyContinuity / journeyHandoff ────────┴── seamless append / map handoff    └──> WeatherSystem
runSession (journeyMode + mapStack + survival carry)

Player velocity/contacts ──> SplashSystem ──> ParticlePool ──> splash/foam/mist InstancedMesh + raft bow-wave
                                         └──> injectSWEDisturbance ──> WaterForceSystem / SWEHeightField
WaterReflection (LOD high/ultra) ──> WebGLRenderTarget ──> waterReflectionStore ──> FlowingWater (Fresnel sample)
```

### Live nesting in `Experience.tsx` / `InnerExperience.tsx`

```jsx
<LODProvider initialQuality="high" enableAdaptive targetFPS={60}>   // LODManager.tsx
  <BiomeProvider initialBiome="canyonSummer" enableTimeOfDay={false}> // BiomeSystem.tsx
    <SunPositionProvider>
      <BiomeTransition />
      <InnerExperience>
        {/* visualization */}
        <EnhancedSky />                         // reads the biome store — no biome props
        <SceneLighting … />
        <WaterReflectionLayer … />              // WaterStack.tsx (outside Physics)

        <PhysicsStage>                          // the page's Rapier world + LevelPhysicsWorld
          <VehicleMount … />                    // RunnerVehicle | RaftVehicle
          <WaterPhysicsEffects … />             // WaterStack.tsx
            <WaterForceSystem … />
            <SplashSystem playerRef={vehicleRef} isRaft={…} />  // palette foam/flow via useBiomeSelector
          <TrackManager | ReachManager | LevelLoader … />
        </PhysicsStage>

        <PostProcessingPipeline … />
        <ExperienceUI … />
      </InnerExperience>
      <PerformanceMonitor … />
    </SunPositionProvider>
  </BiomeProvider>
</LODProvider>
```

---

## Contract Cards

---

### `src/systems/GameState.ts`

**Purpose:** One run's shared state — player position, speed, biome, segment index, pause / wipeout
flags, score, vehicle, weather — so its systems can read / write without prop-drilling. What is the
player's and outlives a run (graphics settings mirror, render scale, ghost toggle) is
`systems/session/sessionStore.ts` (`useSessionStore`, `useQualityPreset`, `useRenderScale`).

**Runs in:** A run's `game-store` slot (`defineRunState`, [`RUN_CONTEXT.md`](./docs/reference/RUN_CONTEXT.md));
updated inside `useFrame` via `batchFrameUpdate`.

**Exports:**
- `useGameStore` — the active run's store. As a hook it re-binds when a restart replaces the run;
  `useGameStore.subscribe` stays on the run it was called in (a page-lifetime listener uses `followRun`)
- `runGameStore(run)` — a given run's store (the headless harness, `followRun`)
- `usePlayerBiome`, `batchFrameUpdate(pos, speed, segmentIndex)` — throttled frame writer (every 3rd frame)
- Types: `GameState`, `GameActions`, `GameStore`, `SpawnPoint`

**Consumes:** `session/RunStoreBridge` (`useActiveRun`).

**Produces:** Reactive slices consumed by `BiomeSystem`, `SplashSystem`, HUD components, and physics callers.

**Boundaries (Do NOT):**
- Do NOT call `useGameStore.setState` at 60 Hz for `playerPosition` — use `batchFrameUpdate`
  instead; it throttles to every 3rd frame to avoid flooding React.
- Do NOT store `THREE.Vector3` objects in the store — `playerPosition` is `{x,y,z}` to keep
  the store serializable for Zustand devtools.
- Do NOT read physics-critical state from this store inside `useFrame`; read the rigid body
  ref directly for low-latency data.

**Known Pain:**
- `currentBiome` string in the store can drift from the `BiomeProvider` context value if
  `setBiome` and `setCurrentBiome` are called independently. There is no automatic sync.

---

### `src/config/queryFlags.ts` (#521 E)

**Purpose:** the one reader of the page's query string. `queryFlags()` returns frozen, typed flags
(`debug`, `map`, `vehicle`, `material`, `renderer`, `input`, `replay`, `simWorker`, `noPointerLock`,
`screenshot`, `physicsDebug`, `wireframe`, `editor`, `wasmWaterTest`, `river`, `seed`, `spawnProfile`,
`debugGlobals`), parsed once per distinct string — a running page parses once, and a per-frame reader
gets the same object back for a string compare. `queryParam(name)` / `queryParams()` serve parsers with
their own grammar (`?input=script:`, `?weather=`, …; their tests pass an explicit `search`);
`currentSearch()` is their default. `editQuery(fn)` rewrites the URL in place for the dev toggles that
survive a reload (`?physicsDebug`, `?wireframe`, `?cleanTest`, `?debugStages`, `?renderer`, `?map`).

**Grammar:** boolean flags take `1` or `true` (`?debug=1` ≡ `?debug=true`); a presence flag
(`?no-pointer-lock`) is on unless its value is `0` / `false`. `debugGlobals` (`debug || physicsDebug ||
screenshot`) gates every per-frame debug object a page publishes (`window.__watershed.physicsDebug`,
`__watershed.waterForce`). Production code never touches `window.__*` (ESLint rejects it outside
`src/harness/`): it sets a typed tap in `src/debug/debugTaps.ts`, and the lazy `src/harness/debugApi.ts`
chunk — loaded from `src/index.tsx` only under `debugGlobals` (or `?wasmWaterTest` / `?debugGpuLoss`) —
publishes the taps as the one `window.__watershed` object. The segment flow multiplier the runner reads
is gameplay state, not a tap: `src/systems/water/segmentFlow.ts`.

**Boundaries (Do NOT):**
- Do NOT read `location.search` anywhere else — ESLint `no-restricted-syntax` rejects it.
- Do NOT re-read flags per frame where a mount-time read will do (the runner step caches them in its scratch).

---

### `src/experience/ReachManager.tsx`

**Purpose:** Orchestrates a single Reach lifecycle — streams the manifest, normalizes it
into TrackManager-compatible segments, and watches player position for transition entry.
**It wraps `TrackManager`; it does NOT replace it.**

**Runs in:** React render (component) + `useFrame` (transition detection).

**Exports:**
- `default ReachManager` (React component)

**Consumes:**
- `ReachStreamer.preloadReach(reachId)` — async manifest + asset fetch
- `normalizeReachManifest` / `NormalizedSegment` from `ReachNormalizer`
- `TrackManager` — rendered as a child with optional `reachSegments` prop
- `ReactiveAudio` — rendered alongside TrackManager when not in error state
- `WeatherSystem` — rendered alongside TrackManager when not in error state
- `useFrame` from `@react-three/fiber`

**Props:**
- `playerRef` — Rapier rigid body ref for transition detection
- `reachId?` — reach identifier; if absent, `TrackManager` runs in procedural mode
- `onBiomeChange?`, `onLoadingChange?`, `onError?` — lifted callbacks for `InnerExperience` / `ExperienceUI`
- `forecastSamples?`, `retryKey?`

**Produces:**
- Renders `<TrackManager reachSegments={...} />` (plus `ReactiveAudio`, `WeatherSystem`).
- On transition entry: prefetches `transition.nextReachId` (when authored), joins
  waypoints with control-point continuity, appends normalized segments, cross-fades
  biome via `BiomeProvider.setBiome`. Autosaves a journey checkpoint. (The
  `reach-exit` / `reach-enter` / `journey-handoff` window events it used to emit had
  no listener and were removed with the window event bus, #503 C.)
- On load error: renders `TrackManager` without segments so procedural generation takes over.

**Boundaries (Do NOT):**
- Do NOT mount `<TrackSegment>` directly from outside `TrackManager` — `ReachManager`
  wraps the treadmill; bypassing it breaks segment lifecycle and biome callbacks.
- Do NOT add loading-spinner or error UI inside this component — overlays are lifted
  to `ExperienceUI` / `InnerExperience`.
- Do NOT call `ReachStreamer.preloadReach` inside `useFrame` — handoff schedules it
  from the transition act path (async), never as a blocking frame body.

**Residual limits:**
- Transition Z-bounds remain a coarse trigger (not a full multi-axis portal volume).
- Reach HTTP 404 still falls back to procedural; handoff then checkpoints without
  appending remote segments.
- Map-campaign seamless handoff (Journey mode / Continue) is owned by
  `TrackManager.handoffToMap` + `useExperienceWorld.performSeamlessMapHandoff`,
  not by ReachManager alone.

---

### `src/systems/reach/ReachStreamer.ts`

**Purpose:** Background asset streaming for Watershed Reaches — fetches manifests and assets
(textures, GLTFs, audio, shaders, flow maps) from the FastAPI backend and caches them in
module-level Maps to prevent duplicate loads and GPU re-uploads.

**Runs in:** Async (Promise-based); called from `ReachManager` effects, not from `useFrame`.

**Exports:**
- `ReachStreamer` (object with `preloadReach`, `evictReach`, `isReachCached`, `getCachedReach`)
- `AssetCache` (object of Maps: `textures`, `noiseTextures`, `models`, `audioBuffers`, `shaders`, `flowMaps`, `reaches`)
- Interfaces: `AssetRef`, `ReachRequiredAssets`, `ReachTransition`, `ReachManifest`, `StreamResult`
- `default ReachStreamer`

**Consumes:**
- `REACH_API_BASE` (`'/api/reaches'`) from `src/constants/game`
- `validateReach` / `ValidationResult` / `formatValidationErrors` from `src/utils/reachValidator`
- `THREE.TextureLoader`, `GLTFLoader`, `THREE.AudioLoader` (Three.js built-ins)
- **No Howler** — audio is loaded via `THREE.AudioLoader` into `AudioBuffer`.

**Produces:**
- Populated `AssetCache` Maps.
- `StreamResult` (`{ manifest, loaded: {...counts}, errors: string[] }`) returned to caller.
- Recursive GPU disposal via `evictReach`.

**Boundaries (Do NOT):**
- Do NOT call `ReachStreamer.preloadReach` inside `useFrame` — it is async and triggers
  network requests; call it from `useEffect` only.
- Do NOT access `AssetCache` maps directly from render code — use the typed accessor
  `getCachedReach` or the results returned by `preloadReach`.
- Do NOT add Howler imports — audio loading uses Three.js `AudioLoader`.

**Known Pain:**
- `AssetCache` is module-level (singleton); hot-reloading in dev may leave stale entries.
  Call `evictReach` explicitly when unmounting a reach.
- Individual asset errors are collected and returned (not thrown), so a partially-loaded
  reach may silently omit assets.

---

### `src/systems/reach/ReachNormalizer.ts`

**Purpose:** Converts a validated `ReachManifest` into an array of `NormalizedSegment[]`
that `TrackManager` can consume directly, applying biome profiles and Catmull-Rom tangent
continuity from the previous segment.

**Runs in:** Called once per reach load (from `ReachManager`'s `useEffect`), not per-frame.

**Exports:**
- `normalizeReachManifest(manifest, previousSegment?, forecastState?)` — main entry point
- `NormalizedSegment` (interface)
- `default normalizeReachManifest`

**Consumes:**
- `ReachManifest` from `ReachStreamer`
- `getTrackBiomeProfile` / `TrackBiomeProfile` from `src/configs/TrackBiomes`
- `THREE.Vector3`, `THREE.CatmullRomCurve3` (Three.js)

**Produces:**
- `NormalizedSegment[]` — flat array with fields for id, type, biome, points,
  segmentPath (CatmullRomCurve3), width, waterWidth, flowSpeed, particleCount,
  cameraShake, treeDensity, rockDensity, wallProfile, forwardMomentum, meanderStrength,
  verticalBias, and a raw `config` passthrough.

**Boundaries (Do NOT):**
- Do NOT call this function per-frame — it allocates `THREE.Vector3` and spline objects;
  call it once after streaming completes.
- Do NOT mutate `NormalizedSegment.points` after construction — tangent continuity is
  computed once and baked in.

**Known Pain:**
- Per-segment flood overrides now flow through `forecastByIndex` + shared
  `applyForecastToSegmentParams` (same table as ChunkManager). Live forecast
  updates re-apply multipliers without remeshing the spline.

---

### `src/systems/biome/BiomeSystem.tsx`

**Purpose:** The biome's *look* — palette cross-fades, lighting / fog / sky colour, and the run's
time of day. Visual only since #521 B: nothing here moves the player. The flow cap, surface
friction, cold and wind drying are the segment's `GameplayProfile` (card below).

**Runs in:** `BiomeProvider` (a per-provider zustand vanilla store + one `useFrame` advancing the
cross-fade on the frame delta, committing in `BIOME_TRANSITION_STEPS` = 48 steps) and
`BiomeTransition` (`useFrame`, lights / fog / background from `getState()`).

**Exports:**
- `BiomeProvider` (props: `initialBiome`, `enableTimeOfDay`), `BiomeTransition`
- `useBiomeStore()` — the store, for per-frame readers (`getState()` in `useFrame`; no re-render)
- `useBiomeSelector(sel)` — a slice; re-renders only when it changes (`Object.is`)
- `useBiomeId()` / `useBiomeTimeOfDay()` — the two slices most components need (an id changes once
  or twice per fade; time of day about every 5 game minutes)
- `useBiomeSetters()` — `{ setBiome, snapBiome }` in their own context, stable for life
- `createBiomeStore`, `advanceBiomeTransition` (pure; tests)

**Produces:**
- Store state `{ currentBiome, targetBiome, transitionProgress, isTransitioning, timeOfDay }`.
- `GameState.currentBiome` (the committed palette id; HUD, audio, weather ambient) — written only by
  `setBiome` / `snapBiome`.
- Per-frame mutations: fog color/near/far, ambient/hemi/sun/fill light colors and intensities,
  scene background color.

**Boundaries (Do NOT):**
- Do NOT read a palette field for gameplay (`flowSpeed` included — it is the water surface's look).
  Use `getActiveGameplayProfile()`.
- Do NOT put the biome view back into a context value: both contexts carry identities that never
  change, so a transition re-renders only selecting components (`BiomeSystem.renders.test.tsx`:
  ≤ 3 commits for the segment-mesh / post-pipeline reads across a 2 s fade).
- Do NOT select a cross-fading field (a colour, `transitionProgress`) in a component that can read it
  per frame from `useBiomeStore().getState()` instead.
- Do NOT directly mutate `scene.fog` or light colors in other components while
  `BiomeTransition` is mounted — it will overwrite your values every frame.
- Do NOT introduce a second biome vocabulary — all track, palette, HUD, and map
  fields use the single `BiomeId` union from `src/configs/biomes.ts`.
- Do NOT call `normalizeBiomeId` on hot paths — it is a map-load adapter only.
  `ChunkManager` / `TrackManager` emit canonical IDs after load.
- Do NOT write `GameState.currentBiome` outside `setBiome` / `snapBiome` —
  those are the sole store writers for biome id.

**Canonical IDs (`BiomeId`):** `canyonSummer`, `canyonAutumn`, `slotCanyon`,
`glacialMelt`, `glacier`, `delta`, `alpineSpring`, `cavern`, `midnightMist`,
plus stubs `lumberFlume` / `hydroDam`. Legacy kebab/track aliases
(`summer`→`canyonSummer`, `creek-autumn`→`canyonAutumn`, `canyon-sunset`→`slotCanyon`,
…) resolve only via `normalizeBiomeId` at map/reach load.

---

### `src/systems/map/setPiece.ts` — what a segment is (#681)

**Purpose:** the one description of the set-piece a segment is in: `approach` / `waterfall` / `splash` /
`slot` / `pond` / `rapids` / `none`, with `intensity` (bloom, god rays, roar) and `cameraShake`
(the fall's authored `effects.cameraShake`, plus the forecast's). A fall is `type: 'waterfall'`; its
neighbours are the approach and the splash pool; a slot is a narrow `slotCanyon`-biome segment.
(The authored hazards of `hazards[]` are a different thing, below.)

**Runs in:** pure, no React or three. The page reads `liveSetPieceAt(index)` (`liveChunkManager.ts`) or the
`useSetPiece(index)` hook; headless reads `chunk.setPieceAt(index)`. Both resolve continuations and
hand-offs by global index (`treadmillSetPieces.ts`, cached).

**Consumed by:** `SceneLighting` / `setPieceFx.ts`, the post chain, the FOV kick, `useSegmentAudio`,
`ReactiveAudio`, `EnhancedSky`, the lifecycle (the splash-pool bonus), headless.

**Beside it:** `launchShelf.ts` turns a segment's `launchShelf` into a trigger box on its published frame
(`getSegmentShelf`); the runner and raft steps test it (`vehicles/utils/shelfLaunch.ts`). The kayak has none.
A shelf marked `legacyFrame` (the Meander's) is placed off a fixed tangent over 100 m and launches down -Z, as it
was tuned; its box is not on the drawn rock.

**Gravity:** `segmentGravity(authored)` is the segment's `physics.gravityMultiplier`, else 1. Page and headless
apply it on every segment entry, so a value never carries on and no kind of set-piece implies one.

**Boundaries (Do NOT):**
- Do NOT compare a segment index with a number (`scripts/check-segment-literals.mjs`, in `pnpm typecheck`).
  Ask `setPieceAt`, or author the fact on the map.

---

### `src/systems/gameplay/` — `GameplayProfile` (#521 B)

**Purpose:** What a segment does to the player, apart from how it looks. One profile per segment:
`flowCap` (the current on the hull), `surface` (`SurfaceMaterial` → the impact sound and burst; the
old per-biome friction write never reached a collider, see `systems/vehicle/VehicleSystem.ts`),
`ambientTemp` (survival's cold; `< COLD_AMBIENT_TEMP` = 0.5 turns on the exposure
penalties) and `windDry` (scale on survival's wind drying).

**Resolved by:** MapSystem — `resolveGameplayProfile(config)` = the biome's row in
`BIOME_GAMEPLAY_PROFILES` with the segment config's optional `gameplay` override laid over it
(authored JSON may carry `"gameplay": { … }` per segment; non-finite numbers / unknown surfaces are
ignored). Stored on `SegmentData.gameplay` when a segment is built. The rows reproduce the old
readers exactly (palette `flowSpeed`, `MATERIAL_FROM_BIOME`, survival's ambient table), so no biome
plays differently.

**Committed by:** ChunkManager's sim-time debounce (`detectBiome`, the `chunk-biome` system): the
segment under the camera commits after `BIOME_DEBOUNCE_SEC` when its biome *or* its profile differs
(`getCommittedGameplay()`); a biome change still reports through `onBiomeChange` as before, a
same-biome override commits silently. So the cold and the current change on the step they always
did.

**Runs in:** SimCore system `gameplay-profile`, order **35** (after `chunk-biome`, before `survival`).
Target = the treadmill's committed profile when its biome is the store's `GameState.currentBiome`,
else that biome's row (no treadmill, a reach transition, a respawn snap, a level-file host). The
active profile can blend to a new target over `blendSec` of sim time (numbers lerp, the surface
switches at once); the default `GAMEPLAY_PROFILE_BLEND_SEC` is **0** — a step, as before, because a
blend changes how a run plays across a boundary and the input / replay smokes pin that it does not.
A run reset snaps.

**Readers:** `getActiveGameplayProfile()` (one mutable object, no allocation) — `WaterForceSystem`
(flow cap, on every force path), survival (`stepRunSurvival` climate; `getActiveSurvivalModifiers()`
for the HUD, audio and the runner), and the vehicles' `processCollision` material.

**Boundaries (Do NOT):**
- Do NOT write the active profile outside the `gameplay-profile` system (`publishActiveGameplayProfile`).
- Do NOT key gameplay off `BiomePalette` or the biome cross-fade; add a profile field instead.

---

### `src/systems/lod/LODManager.tsx`

**Purpose:** Adaptive quality scaling — measures FPS over a 60-frame window and holds
the target FPS with two valves: the **render scale** (a 0.5–1.0 multiplier on the
preset's DPR ceiling, which moves first) and then the **quality preset** itself
(`medium` → `high` → `ultra`; never auto-`low`). Exposes per-quality budgets for
particles, shadows, reflections, and volumetric samples via React context.

**Runs in:** React context provider (`LODProvider`) + `useFrame` (FPS sampling and adaptive
quality logic).

**Exports:**
- `useLOD()` — context hook
- `LODProvider` — context provider (props: `initialQuality`, `enableAdaptive`, `targetFPS`)
- `FrustumCulling` — sets `object.visible` per-frame for a list of `THREE.Object3D`s
- `LODObject` — renders one of three LOD children based on camera distance
- `PerformanceMonitor` — dev-only HUD overlay showing FPS, quality, memory

**Consumes:**
- `useGameStore` from `GameState` — reads/writes `settings.quality` to stay in sync
  with the settings menu, and owns `renderScale` (runtime, not a setting)
- `stepRenderScale` / `frameTimeBudgetMs` from `rendering/renderScale.ts` — pure valve
  math; see the Adaptive render scale section of `docs/reference/RENDERER.md`
- `isVisualCaptureMode` from `rendering/rendererConfig.ts` — the capture harness pins
  the valve open so visual-smoke baselines cannot move with frame time
- `Html` from `@react-three/drei` (PerformanceMonitor overlay)
- `useFrame`, `useThree` from `@react-three/fiber`

**Produces:**
- Context value: `{ quality, config: LODConfig, fps, setQuality, enableAdaptive, setEnableAdaptive, renderScale }`
- `sessionStore.renderScale` — the valve position, read by `App` (Canvas `dpr` prop) and
  `RendererQualitySync` (`setDpr` on the live renderer)
- `LODConfig` fields per quality level: `particleDensity`, `shadowMapSize`,
  `enableReflections`, `enableCaustics`, `enableGodRays`, `enableMotionBlur`,
  `enableBloom`, `volumetricSamples`, `maxParticles`, `viewDistance`
- Console warnings on sustained <30 FPS or JS heap >300 MB.

**Boundaries (Do NOT):**
- Do NOT set `renderer.setPixelRatio` or `shadowMap.mapSize` from outside `LODManager` —
  it owns those budgets.
- Do NOT hardcode particle counts or shadow sizes in child components; read them from
  `useLOD().config` so the adaptive system can scale them.
- Do NOT fight `LODManager` by calling `setQuality` from multiple places concurrently;
  it syncs with the Zustand store and the adaptive loop simultaneously.
- Do NOT write `sessionStore.renderScale` from anywhere else. `LODManager` is the only
  writer; everything else reads it (or `deriveRendererContextOptions`, which folds it
  into `dprMax`). Two writers on one valve is an oscillator.
- Do NOT put the render scale into `rendererContextCreationKey()` — it moves several
  times a minute on a struggling machine, and that key is the Canvas remount trigger.

**Known Pain:**
- Adaptive hysteresis thresholds (`downgradeThreshold = targetFPS - 10`,
  `upgradeThreshold = targetFPS + 5`) and the 3-second / 2-second hold timers are
  hardcoded in the provider body — there is no prop to tune them. The render scale's
  own thresholds live in `renderScale.ts` as named constants, expressed as the
  frame-time form of the same two lines.
- The sampling tick is 60 *frames*, not one second, so on a machine running at 20 FPS
  every hold timer is three times longer in wall-clock terms than its name suggests.
  That predates the valve and applies to both stages equally.
- `PerformanceMonitor` uses `import.meta.env.DEV` as default visibility, which means it
  always shows in Vite dev mode.

---

### `src/systems/water/SplashSystem.tsx`

**Purpose:** Sole player/raft water-contact VFX owner — entry/exit splash arcs, rate-limited
cruise splash near the surface, foam trail while submerged at speed, raft mist crown, and
raft bow-wave mesh. Particles draw from GPU particle fields on the node renderer
(`createSplashGpu` in `rendering/compute/particleRecipes.ts`, #595 A.1; gate in
`rendering/compute/particleComputeGate.ts`, details in RENDERER.md *GPU particles*); only a
scene with no compute-capable renderer (a test double) keeps the pre-allocated plain-JS `ParticlePool`s.
There is no CPU / WASM integrate. SWE height-field disturbances inject only on this path via
`injectSWEDisturbance`, decided before either particle path runs, so the sim sees the same run on both.

**Runs in:** React render (component) + `useFrame` (particle update + instanced mesh write).
Mounted inside `<PhysicsStage>` by `WaterPhysicsEffects` in `src/experience/WaterStack.tsx`.

**Exports:**
- `SplashSystem` (named React component)
- `default SplashSystem`
- Pure helpers in `src/systems/water/splashSpawnMath.ts` (edge detection, cruise/mist counts)

**Consumes:**
- `ParticlePool`, `VFXParticle`, `FoamParticle`, `MistParticle` from `src/systems/pools/ParticlePool`
- `useBiomeSelector` from `BiomeSystem` (palette foam colour + surface flow; visual only)
- `useLOD` from `LODManager` — `config.maxParticles` (instance cap) and `config.particleDensity`
  (spawn-count scale)
- `injectSWEDisturbance` from `SWEHeightField`
- `useFrame` from `@react-three/fiber`

**Props:**
- `playerRef` — Rapier rigid body ref (`vehicleRef` from `InnerExperience`)
- `waterLevel?`, `waterWidth?`, `flowDirection?`, `flowSpeed?` (VFX override; unset = the palette's)
- `isRaft?` — enables mist crown + bow-wave (`vehicleType === 'raft'`)
- `maxVelocity?` — default `15`; scales cruise intensity and bow-wave height

**Produces:**
- One splash/foam `<instancedMesh>` capped at `useLOD().config.maxParticles` (200 / 500 / 700 / 2000);
  on the GPU path one splash/foam field of that capacity and one mist field, a burst per spawn
- Splash arc on water entry (intensity 1.0) and exit (0.5), with SWE inject
- Rate-limited cruise splash when near water and speed > 1 m/s (suppressed on entry/exit frames)
- Foam trail while submerged at speed > 2 m/s (occasional SWE inject)
- Raft only: mist `InstancedMesh` (scale-fade) + bow-wave plane (CPU + shader deform)

**Boundaries (Do NOT):**
- Do NOT allocate `new VFXParticle()` / `FoamParticle()` / `MistParticle()` per-frame outside
  the pool — always use `pool.acquireMultiple(n)` and `pool.release(p)`.
- Do NOT render outside a `<BiomeProvider>` / `<LODProvider>` — requires those contexts.
- Do NOT mount a second splash/mist system for the same `vehicleRef` contact events.
- Do NOT inject SWE disturbances from a parallel VFX path — keep injects here only.

**Known Pain:**
- Water entry is detected by `playerPos.y < waterLevel` (flat plane), which does not account
  for non-flat water surfaces.
- Raft paddle/shed foam in `raftPhysicsRuntime.ts` remains a separate local pool (paddle-stroke
  events, not contact consolidation).

---

### Water-contact particle path — consolidated

Former parallel water-interaction component was removed. Contact VFX lives solely in
`SplashSystem` (cruise splash, mist crown, bow-wave). Do not reintroduce a second path.

---

### `src/components/WaterReflection.tsx`

**Purpose:** Planar reflection pass — renders the scene from a camera mirrored through the
*local water datum* (the sheet under the camera, `sampleWaterSheetY`) into an offscreen
`WebGLRenderTarget`, clipped to geometry above it by the mirror camera's oblique near plane
(`src/rendering/planarMirror.ts` — works on both renderers; the node `Renderer` has no
`clippingPlanes`). Publishes the RT texture via `waterReflectionStore` for `FlowingWater` to
sample under Fresnel at `u' = 1 − u` (the mirror camera's image is flipped left↔right).

**Runs in:** React component inside R3F `<Canvas>` + `useFrame` (returns `null` — no DOM
or mesh output).

**Exports:**
- `WaterReflection` (default React component)
- `useWaterReflection()` — reads `texture` from `useWaterReflectionStore` (null when unmounted)

**Consumes:**
- `useThree()` — `scene`, `camera`, `gl`
- `useFrame` from `@react-three/fiber`
- `THREE.WebGLRenderTarget`, `THREE.PerspectiveCamera`, `updateMirrorCamera` /
  `frustumReachesBelow` (`planarMirror.ts`), `sampleWaterSheetY` (`bathymetrySampler.ts`)
- `useWaterReflectionStore` (`src/systems/water/waterReflectionStore.ts`) — publish/clear texture
- Parent gate: `lodConfig.enableReflections` from `useLOD()` (`true` only for `high` /
  `ultra` presets in `LODManager.tsx`) and `debug.isStageEnabled('worldSystems')` in
  `InnerExperience.tsx` / `WaterStack.tsx`

**Props** (driven by LOD budgets from `WaterReflectionLayer`):
- `waterLevel?` — default `0.5`; the sheet's height above the centreline path (the
  `sampleWaterSheetY` offset) — **not** an absolute Y
- `resolution?` — long-edge cap; the RT is otherwise half the drawing buffer, same aspect
  (`high`: 512, `ultra`: 1024)
- `updateInterval?` — render every N frames (`high`: 3, `ultra`: 2)
- `reflectionStrength?` — Fresnel mix weight published to the store (`high`: 0.45, `ultra`: 0.6)

**Produces:**
- Populated `WebGLRenderTarget` held in `renderTargetRef` (RGBA + depth buffer)
- Store publish: `setTexture(rt.texture)` on mount; `setStrength(reflectionStrength)` while
  the reflection renders and `0` while it is skipped; `clear()` on unmount so disabled LOD
  never leaves a stale sampler
- Live consumer: `FlowingWater.tsx` samples `reflectionTexture` under Fresnel
  (`FLOWING_WATER_SAMPLES_REFLECTION === true`)

**Update Cadence:** Throttled — `useFrame` skips unless `frameCount % updateInterval === 0`,
and skips the render (strength 0) while the camera is below the datum or no frustum corner
reaches below it. Water meshes live on `WATER_SURFACE_LAYER` (`src/rendering/renderLayers.ts`;
FlowingWater enables it on the main camera); the mirror camera's layer mask leaves it out,
so no per-frame traversal. Shadow maps are not re-rendered for the mirror view, and the
render loop allocates nothing.

**Render Footprint:** High when mounted — one full `gl.render(scene, reflectCam)` into the
RT per tick, plus GL state save/restore. Cost scales with scene complexity and RT
resolution; unmounted for `low` / `medium` (no extra scene render).

**Boundaries (Do NOT):**
- Do NOT mount without the LOD gate — duplicate scene renders are expensive.
- Do NOT leave the store populated after unmount — always `clear()` in the dispose path.

**Known Pain:**
- Clip plane / mirrored camera still approximate; no screen-space refraction pass.

---

### `src/systems/audio/AudioSystem.ts` (AudioManager)

The audio bus owner: one `THREE.AudioListener` on the camera, one-shots, ambient beds,
canyon acoustics. Singleton via `initAudio(camera)` / `getAudioManager()`.

`AudioManager` is a facade (#521 C4): it keeps the listener and the unlock gate and hands
the rest to per-voice closures in `src/systems/audio/` (import only the facade from outside
it):
- `audioMix.ts` — master (listener gain) / music / SFX / River / mute channels, the effective SFX
  gain, and the reactive layer volumes.
- `soundLibrary.ts` — buffer registry: one fetch + decode per file, remembered failures,
  post-unlock idle preload.
- `sfxVoices.ts` — one-shot SFX (spatial, per-category caps, active-voice registry) and
  the thunder clap; scaled by `getEffectiveSfxGain()` (SFX channel × wetness muffle).
- `ambientBed.ts` — the looping ambient track and its wall-clock crossfade.
- `acousticRouting.ts` — wall state, routed layers, the canyon-send + wetness-muffle
  filter chain, cached synthetic IRs (and `AcousticStem`).
- `synthBuffers.ts` — the cached speed-wind loop and thunder clap buffers.
- `soundDefs.ts` also holds the name lookups behind the static `getCollisionSound` /
  `getFootstepSound`.

`ambientBed.ts`, `sfxVoices.ts` and `soundLibrary.ts` are on the ESLint sim-time allowlist
(fades, voice ages and idle preload are presentation); the facade reads no clock.

**Consumes:**
- `SOUND_DEFS` (`src/systems/audio/soundDefs.ts`) — name → `public/sounds/` file; `aliasOf`
  entries share a payload *and* its decoded buffer (one fetch per file).
- `canyonAcousticParams` (`src/systems/audio/canyonAcoustics.ts`) — wall tightness + surface
  wetness → lowpass, reverb send, early-reflection taps.
- `currentWetnessMuffle` (`src/systems/audio/wetnessMuffle.ts`) — survival wetness → SFX duck.

**Produces:**
- `loadSound` / `playSound` / `setAmbient` (beds marked `loop` are re-seamed after decode —
  `src/systems/audio/loopBuffer.ts`).
- `routeAcoustics(source, 'rapids' | 'bed')` — layers re-routed whenever the walls change;
  only the rapids stem carries early reflections.
- `getSpeedWindBuffer()` — the synthesized fallback loop for `SpeedWindAudio`.

**Driven by:**
- `useCanyonAcoustics` (`src/hooks/useCanyonAcoustics.ts`, mounted in `useExperienceLifecycle`)
  — biome `wallTightness` ≥ 0.35 enables acoustics (glacial / slot enclosed, delta open).
- `SpeedWindAudio` — speed-wind + close-gurgle on the AudioWorklet
  (`src/systems/audio/speedWindDsp.ts`), buffer loop when `addModule` fails.
- `RiverVoiceAudio` (#613) — the river's own voice: `emscripten/river_voice.cpp` in a standalone
  wasm (`watershed_voice.wasm`) inside an AudioWorklet, fed one 64-float VoiceFrame per SWE step by
  the sim worker over a `MessagePort` (`src/sim/riverVoiceFrame.ts`, `linkVoiceToSim.ts`). Pond,
  rapids and plunge sound different because of depth / speed / Froude / breaking near the listener,
  not because of a biome switch. Gain = River channel × a caption duck (`riverVoiceDuck.ts`),
  routed as the `rapids` stem. Silent off the `wasm-worker` SWE backend or without
  `AudioWorklet`. WASM.md, *watershed_voice*.

**Boundaries (Do NOT):**
- Do NOT fetch or decode before the unlock gesture — `loadSound` waits on
  `src/systems/audio/audioUnlock.ts` (Start click / Enter / pointer lock) so boot never
  contends with Rapier + WASM; `playSound` before unlock is a no-op.
- Do NOT point the speed-wind bed at `ambient_wind` (or any asset) — it is synthesized.
- Do NOT give two `SOUND_DEFS` file entries identical bytes — `soundDefs.test.ts` hashes
  `public/sounds/`; use `aliasOf`.
- Do NOT add Howler, a second listener, or audio middleware.
- Do NOT move river-voice samples or VoiceFrames through the main thread, or share them over a
  `SharedArrayBuffer` (no COOP/COEP): the worker posts frames straight to the worklet's port.

---

## The sim core (#521)

### `src/sim/core/SimCore.ts` + `experience/SimCoreTick.tsx` + `experience/simSystems.ts`

**Purpose:** The one fixed-step gameplay clock. A plain module (no React, no three objects in its
state): a 1/60 s accumulator and an ordered registry of systems `{ id, order, step(ctx, dt) }`.
Gameplay that used to be advanced by an assorted `useFrame`, a React effect or a component's own
delta is a registered system, so a real frame, a replay and a headless run execute the same code.

**Runs in:** `SimCoreTick` — one `useFrame` at priority **−90**: after `InputHubTick` (−100) has
produced this frame's `InputFrame`, before `SkyClockTick` (−85, sun placement only) and every
default-priority subscriber (the raft, TrackManager, the camera follow). It samples the camera, the vehicle
body, the segment frame and the paused flag into the run's core (`runSimCore().ctx`), then `advance(frameDelta)`.
Each run has its own core (#593, `docs/reference/RUN_CONTEXT.md`): the page's is the browser run's.
The main-thread Rapier world is stepped *by* the core (`physics-world`, below).

**The step:** `advance(delta)` turns a frame delta into 0..`SIM_MAX_SUBSTEPS` (5) calls of `step()`;
a backlog past the clamp is dropped, not owed. `step()` is the only place a system runs, with
`dt = SIM_DT` (1/60) — never the frame delta. `stepScripted(n)` (input/scriptedRun.ts) holds the core
in *scripted mode* while it advances n R3F frames: one `advance()` is exactly one step, so n frames are
n steps whatever the deltas' float residue (`SimCore.test.ts` pins the parity).

**`SimContext`:** `rng` (the one `createRng`, seed `SIM_RNG_SEED`; a stable function reseeded on every
`watershed-run-reset`, so a restart draws what the first run drew — the splash foam gate reads it),
`time` (sim seconds), `stepIndex`, `input` (the hub's frame), `segment` / `segmentIndex`, `paused`,
`camera {z, sane}`, `vehicle` (position, velocity, pose quaternion as plain numbers), `water`
(#522 A: the run's `launchHour`, the map's parsed `hydroEvents`, and `stageAt(x, z)` — the live SWE
stage η from `sweStageProbe.ts`, null outside the window or at Low quality) and `game` (#556 A: the
run state systems read and write — `ctx.game.state()` is a `SimGameView` (`sim/core/simGame.ts`):
paused / wipeout, segment, biome, stamina, gravity scale, spawn points, weather, and their setters.
`SimCoreTick` binds the Zustand store (`experience/simGameBinding.ts`) and its debug sink
(`ctx.debug`, #556 A.1: the runner step's snapshot goes to the harness taps through it, nothing
imports `debug/`); the headless harness binds the same store (ScoreSystem, the split recorder and
the survival layer read it directly, so a headless run has one source of truth, not two); a fresh core
holds a plain view and the silent sink, and tests that stage the store build theirs with
`testing/storeSimCore.ts`).

**Registration:** `SimCoreTick` registers the systems once per mount and again only when a debug
stage is toggled — its effect is keyed on `isStageEnabled` / `setStageFailure`, the two functions
the systems read (`SimDebugStages`), never on the whole controller, which `useDebugStages` rebuilds
on every stage loading / success report. Keyed on the controller it re-registered every system
about once a second, and a system with state of its own (the hazards' lifecycles, #578 A) went back
to dormant each time (`SimCoreTick.test.tsx`).

**Systems (order bands):** 10 `weather-director` · 20 `sky-clock` · 30 `chunk-biome` (ChunkManager's
biome detection and its 0.4 s sim-time debounce, which also commits the segment's `GameplayProfile`)
· 35 `gameplay-profile` (publishes the active profile) · 40 `survival` (`stepRunSurvival`) · 45 `hazards`
(the map's `hazards[]`, below) · 46 `lessons` (the map's `lessons[]`, below) · 90 `score` (score + the ghost's 10 Hz sample
clock, which splits are read off) · 92 `physics-world` (`physics/rapierWorldSimSystem.ts`:
bring the level's window up to date, `world.step`, drain the `EventQueue`, crack and shatter) · 93
`physics-events` (what broke, onto `gameEvents`: `trestleBreak`, `pillarBreak`); both registered by
`physics/PhysicsStage.tsx` and by `createHeadlessRun` · 95 `vehicle-runner` (the runner's physics step,
`vehicles/RunnerVehicle/runnerSimSystem.ts`, registered by RunnerVehicle for its mount) or
`vehicle-raft` (the raft's, `vehicles/RaftVehicle/raftSimSystem.ts`, registered by `useRaftControls`
for RaftVehicle's mount; one vehicle is mounted at a time) · 96 `vehicle-swimmer` (the raft's mode
machine, #624 A: capsize → swim → reboard and the portage carry, `vehicles/swimmer/swimmerSimSystem.ts`
over the pure `vehicles/vehicleMode.ts`, state in the `vehicle-mode` slot; registered with the raft by
`useRaftControls`, and by `createHeadlessRun` on a raft run) · 96 `vehicle-tuner` (damping, drift, wall
riding, the jump-press boost and the speed cap, `systems/vehicle/vehicleTunerSimSystem.ts`, registered
by TrackManager through `hooks/useVehicleTunerSim`; #577 A.2; it acts only while the player is aboard,
`vehicle-aboard`). The list lives in
`experience/simSystems.ts`; the world and the vehicles register from inside `<PhysicsStage>`.

**The kayak (#659):** `vehicle-kayak` takes the same vehicle slot (95) with `vehicle-swimmer` behind it,
registered by `useKayakControls` and by `createHeadlessRun` (`vehicleRigs.ts`). Eddies are not
scripted: `kayakWater.ts` reads the SWE surface velocity under each keel point (the TS twin of the
water-force kernel), so a difference across the hull turns it and slack water stops it. It steps on
the SimCore thread only, never in the Rapier worker: the worker answers a step per round trip, and a
run has to replay step for step. The tuner does not shape it (`registry.tuned: false`). Its boulders
are solid in the hull's world and raised in the SWE bed (`sweObstacles.ts`), so the eddies behind
them are the solver's. Low quality has no SWE field, so it has no eddies.

**The vehicle step (#556 A, #577 A):** world (92), then the vehicle (95), then the tuner (96), so the
vehicle reads the stepped body and its impulses ride the next world step; everything after the sim
step this frame (camera follow, lifecycle, water forces) reads the tuned body. The raft's step
(`RaftPhysicsStep.ts` over `raftPhysicsRuntime.ts`, state in `raftPhysicsState.ts`) reads the biome
through `ctx.game` and hands its paddle impulses to the Rapier worker once that owns the body; its
particles go to sinks the host passes (none headless), its camera follow and FOV are the host's
`syncRaftCamera` (`raftCameraSync.ts`), its wet-hull tint a per-frame host effect. The step reads the run
through `args.game` and calls no presentation: sounds, camera shake and collision bursts go out as
`vehicle-*` cues on `gameEvents` (`runnerCues.ts` / `raftCues.ts` subscribe them in the vehicle's
host); the camera follow and FOV kick are the host's per-frame `syncRunnerCamera` /
`updateRunnerFovKick`, gated on the step's `followCamera` flag. Shelf-launch scoring emits
`launch-started` / `launch-scored`; `systems/score/launchRewards.ts` applies them to the store.

**Boundaries (Do NOT):**
- Do NOT advance gameplay from a `useFrame` delta, a timer or a React effect — register a system.
- Do NOT call a system's `step` directly; the run's `SimCore.step()` is the one entry.
- Do NOT put a three object, a React ref or a component in `SimContext`.
- Do NOT call `stepRunSurvival` from anywhere but the `survival` system (the runner reads
  `getActiveSurvivalModifiers()`; the raft's `publishRaftSurvival` only reports its float).
- Do NOT tick a second SimCore for one run, or read the run's `ctx.rng` from a render path.
- Do NOT keep per-run state at module level: declare a `defineRunState` slot (`sim/core/runScope.ts`);
  `scripts/check-run-state.mjs` fails on unannotated module-level mutable state (#593).
- Do NOT import React, `GameState`, `hooks/`, `components/` (but a sibling), `ui/`, a `.tsx` or audio
  playback from `src/sim/`, a `*SimSystem.ts` or a vehicle `hooks/*Step.ts` — read `ctx.game`, emit a cue.
  `scripts/check-dependency-direction.mjs` checks the direct imports and the runtime import closure
  from the SimCore entries (`pnpm typecheck`).

**Known Pain:** the sample is taken before the vehicle's own step, so a system sees the body as the
last step left it (what the vehicle reads at the top of its step). TrackManager's treadmill and
the water forces (WaterForceSystem) are still `useFrame`s (#577), in a named order after SimCore
(`src/constants/framePriority.ts`, #660); an authored whirlpool's
pull is a system (`vortex`, 97: `systems/water/vortexSimSystem.ts`), so a headless run feels it too. On a display faster than 60 Hz the world, and the
bodies drawn from it, move at the sim rate.

**The headless harness (#556 B, `src/sim/headless/`):** the same step with no browser.
`createHeadlessRun({ mapId, launchHour?, seed?, conditions?, quality? })` builds, in Node, what the page
builds for the runner, inside a run of its own (`run.ctx`, #593): its `SimCore` with the page's own systems list (`experience/simSystems.ts`), the
world step (92, 93) over the same `createPhysicsHost` world and level as the page, the
runner (95) on the capsule `RunnerVehicle` mounts, the chunk treadmill (`MapSystem` + `ChunkManager`) with
each segment's hull and `LevelPhysicsPlan` built by `segmentMeshBuild` and published to the level, its bed registered
with `bathymetrySampler` and its erosion plane with `erosionField` (`segmentWorld.ts`), and the SWE
field on the shipped `watershed_native` pair (`nativeNode.ts`: `fs` bytes as `wasmBinary`, the browser's
loader, the glue's `ENVIRONMENT` untouched) with its router (`headlessWater.ts`). No three scene, no
React; `three` is used only for math and the camera object the runner steers by.
`stepHeadless(run, frames, input?, { commitEvery? })` is `stepScripted`'s frame without R3F — hub tick
(−100), SimCore (−90), then the page's named order (`src/constants/framePriority.ts`): the vehicle's camera
follow, the water (`sweHostFrame` + `applyWaterForces` = WaterForceSystem's body; SplashSystem's
disturbance gates), the treadmill's
`ChunkManager.update`, the lifecycle's HUD mirror and out-of-bounds check — on R3F's clock (timestamp
`simTimeSec + 1e-6`, delta = consecutive timestamps), which is what the SWE step and the force
turbulence read. `scriptedHeadlessInput(script)` wraps a `?input=script:` / `?replay=` script.
A run's state is its own (#593): one process holds any number of runs, stepped interleaved if you like
(`headless.interleave.campaign.test.ts`), and `readHeadless(run, fn)` reads one's state; `run.dispose()` drops it.
The page's React commits between 60-frame `stepScripted` batches, not between frames; `commitEvery: 60`
reproduces that cadence for treadmill mounts and erosion remeshes (default 1, a real 60 Hz game).
**What a headless run does not mount:** decorations and water meshes. Everything solid is there: it comes
from the segment's `LevelPhysicsPlan` (next section). **Pilots (#556 C, `src/sim/headless/pilots/`):**
a pilot is a `HeadlessInput` that reads the run (`run.body`, `getSegmentFrames()`, the store) and writes
the frame's `moveX` / `moveY` / buttons and the camera yaw (the runner steers by looking; the hub's axes
are digital): `centrelinePilot` (pure pursuit on the segments' sampled centreline, sprint on stamina, a
slower line in the air, a jump when wedged), `ghostPilot` (a `.wsghost` as a script), and
`runUntil(run, pilot, { maxFrames, until })` (60-frame batches; stops on `run.finish`, a wipeout, `until`
or the cap; the result carries frames, finished, the wipeout's segment / position / cause and the splits).
**Copies of component bodies** (a headless run cannot mount a component; the pin below
fails when one drifts from the page): `segmentWorld.ts` (TrackSegment's prop derivations),
`headlessWater.ts` (WaterForceSystem's and SplashSystem's frame). The vehicle tuner is not a copy:
the run registers the page's `vehicle-tuner` system (#577 A.2). The run's store is the real Zustand store
(`systems/GameState`): ScoreSystem, SplitRecorder and the survival layer still read it directly.
`scripts/check-dependency-direction.mjs` lets `src/sim/headless/` import any layer and lets nothing but
tests import it; it is Node-only (`tsconfig.test.json` typechecks it, `check-orphans` skips it).
`pnpm test:campaign` (vitest project `campaign`, environment `node`, `src/**/*.campaign.test.ts`) runs
it; `headless.campaign.test.ts` pins a headless run of the committed meander ghost
(`verification/fixtures/headless/meander_run.wsghost`) against what the browser replay smoke prints.

---

### `src/systems/hazards/` — set-pieces that read the water (#522 A)

**Purpose:** The skeleton every map hazard shares (log jam, ice bridge, dam-release surge, flash
flood). A map authors `hazards[]` (`level.schema.json`); each one runs
`dormant → armed → telegraph → active → spent` on the sim clock (`hazardLifecycle.ts`, a pure step):

- **arms** when it is live at the launch hour — its `hours`, or exactly the hours of the
  `hydroEventId` it follows, so the water and the set-piece agree — and the player is within
  `armDistance` (horizontal) of its anchor (segment frame + `centerT` / `lateralOffset`);
- **fires** on its trigger: `proximity {distance}`, `stage {above, distance?}` (the SWE stage at the
  anchor; with no field it falls back to `distance`), `delay {seconds}` after arming, or
  `load {distance, seconds, meltAbove?, meltGain?}` (#610: strain while the player is within
  `distance`, faster when the hour's melt flow — `headDischargeAtHour / ROUTING_NOMINAL_DISCHARGE`
  on the sim clock — runs above `meltAbove`; it gives way at `seconds`. The ice bridge's);
- **telegraphs** for `telegraphSeconds`, never under `HAZARD_MIN_TELEGRAPH_SECONDS` (1.5 s — the
  schema minimum and the parser's clamp);
- is **active** for `activeSeconds`: the first step the player is within `radius`, its
  `consequence {wetness, chill}` lands on the survival layer (`shockRunSurvival`) — never a reset;
- is **spent** for the rest of the run. A run reset puts every hazard back to dormant.

**Runs in:** SimCore's `hazards` system (order 45, `hazardSimSystem.ts`): after survival, before the
ghost clock; paused steps do not advance it; a hazard whose segment is off the treadmill has no
anchor and cannot arm.

**Produces:** `hazard-phase` (id, kind, phase, world anchor) and `hazard-hit` on `gameEvents` — the
hooks for telegraph audio / visuals (#522 B, F) — and the run's hazard log (`hazardLog.ts`: each
phase and hit on the ghost clock, like a split). The log rides in the `.wsghost` (`hazards[]`,
codec v5; the sample payload is unchanged, its header still says layout 4) and the replay smoke
compares it across replays.

**Releases (#578 A):** a hazard with a `release` (the hydro dam's 14:00 `damRelease`) sends water
while active. `hazardReleaseDischarge` (pure, in `hazardLifecycle.ts`) ramps its `discharge` open
over `rampSeconds`, holds, and ramps it shut; the runtime publishes it on `hazardLive.ts`, and
sweHost hands it to the river router each SWE step next to the weather (`RiverRouter.setRelease`;
on `wasm-worker` it rides the STEP's `SimRoute.release`, and `workerSweSim.stepRouted` now forwards
the weather too — it used to drop it, so the worker's router never heard the director;
`simWorker.integration.test.ts` runs both through the parity loop). It joins the chain's ABI-14 lateral plane
at the top of the hazard's reach, so the window's upstream edge, the water mesh and the hull all
read the one routed stage — no scripted wave, and the reaches above never hear it. One release at a
time (the first active); `registry.contract.test.ts` keeps a map from overlapping two. An active
release reaches the player only once the stage under them is up (`reachable`, ≥ half its `stage`;
no field: radius only). WGSL boots have no router, so there the release is telegraphed but carries
no water.

**Telegraph (#578 A.2):** `hazardLive.ts` (entry-side, store-free) also holds every armed /
telegraphing / active hazard with its sim-clock countdown. While any is up, the page mounts two
lazy chunks: `components/Hazards/HazardTelegraph.tsx` (a wall band at the predicted waterline and
a water-edge decal at the predicted surface, from the segment's hull floor —
`telegraphGeometry.ts` — in the `telegraphArmed/Warn/Active` palette keys; the dam horn,
`hornBuffer.ts` through `AudioManager.playSynthOneShot`, captioned; a `warn` rumble) and `components/HazardBanner.tsx` (glyph +
word + countdown, `--a11y-telegraph-*`). The caption layer captions the phases as before.

**Kinds (#610):** the lifecycle is one skeleton; what each kind *does* is data plus a small pure
model, so the four read alike in the log and the ghost and differ in the world.

| Kind | Water | What reaches the player | Cue | Authored in |
|------|-------|-------------------------|-----|-------------|
| `damRelease` | `release`, a gated trapezoid | the surge, once the stage under the body is up | dam horn | `hydro_dam.json` |
| `logJam` | a small `release` — the water the jam held back — receding after the break | a **log** overlapping the body | a groan | `lumber_flume.json` |
| `iceBridge` | none; gives way on a `load` trigger, sooner on a melt hour | an ice **chunk** overlapping the body as it lands | cracking | `glacial_source.json` |
| `flashFlood` | a hard, quick `release` that peaks then recedes | the surge, as the dam's | thunder | `meander_to_waterfall.json` |

**Authoring a surge (#610):** a `release` enters the router at the *top* of the hazard's segment, and its front
travels downstream at about a running pilot's pace, so a pilot who runs the reach can stay ahead of a short
surge. Author `radius` as the marked reach a player is meant to stay *outside* (the cautious pilot holds at
`radius` + 14 m, and a river carries a held body a few metres further in), and `activeSeconds` long enough
for the front to overtake a runner (`meander-flash-flood`: 55 m, 16 s). The campaign test pins both sides.

**Debris (#610):** a `logJam` and an `iceBridge` carry `debris` (`HazardDebris`: count, size, spread,
speed; defaults per kind in `hazardTypes.ts`). The plan — which lane each piece takes and when it lets
go — is drawn **once, when the hazard arms**, from one draw of the run's stream (`ctx.rng`) mixed with
the hazard's id (`hazardRuntime.ts`), so the jam the player watches telegraph is the jam that breaks, a
replay meets every piece where it was, and a map with no armed hazard leaves the stream untouched.
From then on `hazardDebris.ts` is arithmetic on the sim clock (`poseDebris`, pure, no integration): a
log sits in the jam, then runs `speed` m/s down the centreline polyline (`hazardPath.ts`, built from the
live segment frames, so it follows `?seed=`); a chunk hangs in the span, falls 9 m at `speed`, and
reaches the player from head height until 0.6 s after it lands. The player is reached by *overlap*
(`size` + 0.7 m) — it feeds the lifecycle's existing `reachable` input, so the lifecycle, the log, the
consequence and the baselines are untouched. The poses go to `hazardLive.debris` (one buffer, rewritten
in place) and `components/Hazards/HazardDebris.tsx` draws them (an `InstancedMesh` per hazard, the
shudder of the telegraph on the render clock; an ice chunk that has let go marks the water under it).

**Fairness:** the hazards live at the launch hour fold into the ghost's hydro hash
(`hazardFairness.ts` via raceFairness `currentRunFairness`); '' when none is, so other maps and
hours hash as before.

**Proof:** `damRelease.campaign.test.ts` runs the hydro release headless: the plain centreline
pilot is reached once the surge arrives, `pilots/cautious.ts` (holds short while it telegraphs
or is active) is not and carries on, 06:00 stays dormant, two runs log and checksum alike.

**Boundaries (Do NOT):**
- Do NOT step a hazard from a `useFrame`, a timer or a component: it is sim state.
- Do NOT reset the player from a hazard; consequences go through the survival layer.
- Do NOT author a telegraph under 1.5 s, or a `hydroEventId` that is not in the map's
  `hydroEvents[]` (`registry.contract.test.ts` checks both, plus the segment exists).
- Do NOT inject a release as an authored disk or a scripted wave: it goes through the router, so
  the mesh, the hull and the band agree. Do NOT author a `release.stage` the router does not
  produce (`hydroContrast.release.test.ts`).

---

### `src/systems/lessons/` — a taught reach (First Descent)

**Purpose:** Beats a map authors as data. `lessons[]` (`level.schema.json` 1.1.0) gives each one a
segment, a prompt key, the controls the prompt names and a completion predicate over what the player
does (`look`, `steer`, `strokes`, `hurdle`, `water`, `chill`, `recover`, …). A vehicle takes the
beats its registry row names (`vehicles/registry.ts`, `lessons`).

`waiting → active → done`; leaving the segment with a beat undone carries the player back to its
start, and after `LESSON_TUNING.REWIND_LIMIT` rewinds the beat is passed as skipped (no `learned`
River Stone). The last beat finishes the run.

**Runs in:** SimCore's `lessons` system (order 46, `lessonSimSystem.ts`; the runtime is a lazy
chunk). It has no `reset`: a respawn must not forget the lessons; a new run session does.

**Runs that have it** key apart (`first_descent~lesson:seed`, `utils/runContext.ts`), and the map is
`menuHidden`: offered by the Start menu's card, never part of the campaign chain or `campaign`
baselines. Its input scripts are held by `lessonRoute.campaign.test.ts` and `pnpm test:input-smoke:lesson`.

**The coach** (`src/ui/coach/`, `systems/coach/coachStore.ts`) is the HUD's side and only reads the
run: the lesson prompt, or a tip the first three times its situation happens, with the key or button
for the device in hand from one table (`controlTable.ts`) that the pause menu's controls page also
renders.

**Boundaries (Do NOT):**
- Do NOT step a lesson from a component, or let the coach write to the run.
- Do NOT name a key in a prompt string: add the control to `controlTable.ts`.

---

## The Living River (#464)

One run is one river on one day: a launch hour, a weather script and the day's melt inputs
(`RunConditions` in `runSession.ts`), all of it seeded and all of it stepped on the sim clock,
so a ghost replays the same river. Erosion (the bed remembering) is under SWE bathymetry
below; weather over a reach (lateral inflow, the squall front) under the upstream edge.

---

### `src/systems/weather/weatherDirector.ts` + `WeatherDirectorTick.tsx`

**Purpose:** The one owner of the run's weather. Steps the run's weather script
(`weatherScript.ts`: `[{ atReachFraction, weather, intensity, rampSeconds, overSegment? }]`)
against how far down the map the player is (`reachFraction.ts`), ramping between steps.

**Runs in:** SimCore's `weather-director` system (order 10, `weatherSimSystem.ts`), on the fixed sim
step while unpaused. `WeatherDirectorTick` only keeps the director's ambient weather in step with the
biome. Module state mutated in place; a step allocates nothing.

**Produces:**
- *River weather* (`getDirectorRiverWeather`, `getDirectorOverSegment`) — script only: the
  router's head or lateral discharge, the hull's snow drag, the surface slush.
- *Visual weather* — the river weather when it is not clear, else the ambient one (a reach
  manifest's, or the glacial biomes' snow); published to the store's `weather` slice, which
  `WeatherSystem` renders and everything else subscribes to.

**Boundaries (Do NOT):**
- Do NOT post `weather-update` window events or write the `weather` slice anywhere else —
  the director is its only writer.
- Do NOT step it on wall time; a replay must reach the same step on the same frame.
- Do NOT let ambient weather reach the water: it is visual only.
- Steps only advance: a respawn upstream does not bring an earlier sky back.

---

### `src/systems/sky/skyClock.ts` + `sunPosition.ts` + `SkyClockTick.tsx`

**Purpose:** The time of day. `hour = launchHour + elapsedSimSec × speedup / 3600` (default
1 real minute = 10 game minutes, per map in `maps/atmosphere.ts` with its latitude and day of
year); `sunPosition(hour, latitude, dayOfYear)` is NOAA's approximation (~60 lines, no
dependency). World frame: +X east, +Y up, −Z north.

**Runs in:** SimCore's `sky-clock` system (order 20, `skySimSystem.ts`), fixed step, unpaused only;
`SkyClockTick` (`useFrame` −85) places the sun refs. Reset per run by `runSession`.

**Produces:** `getSkyClock()` per frame — the sun vector and factors (`daylight`, `night`,
`golden`, `elevation01`) that `SceneLighting`, `EnhancedSky` (turbidity / horizon), fog, water
(`sunDirection`, `nightFactor`, deep colour / specular), post and the stars gate all read —
the TSL materials from the same uniforms. `subscribeSkyPhase()` for coarse React state (~every 5
game minutes). Night mode follows the clock (`useNightMode`); the `N` key only overrides it
under `?debug=1`.

**Boundaries (Do NOT):** Do NOT read `Date` or wall time for the sky; do NOT keep a second
time-of-day — `BiomeProvider`'s `timeOfDay` follows the clock's phase.

---

### `src/systems/daily/dailyRiver.ts` + `TodaysRiverCard.tsx`

**Purpose:** Today's River — one river per UTC day, the same for every client. `dailySeed`
is FNV-1a of the date; named sub-streams (`forkSeed(seed, 'map' | 'hour' | 'weather' | 'melt')`)
pick the map, a daylight launch hour, a weather pattern (clear, a squall over one reach,
showers, building, fog, flurries) and the melt inputs. No server, no date library.

**Produces:** `dailyRiverFor(dateKey)` → `{ dateKey, seed, mapId, launchHour, pattern,
conditions }`. The StartMenu's lazy card shows it above the map list with the 24 h flow
strip and today's best; RUN TODAY'S RIVER starts it with those conditions. Runs key as
`mapId@YYYY-MM-DD:seed` (`dailyRunKey`), so bests, the PB ghost and the fairness key are the
day's; `pruneDailyRecords` keeps a week.

**Boundaries (Do NOT):** Do NOT draw from a shared stream across the four picks (adding a
weather pattern must not move the day's map); do NOT read the local timezone.

---

### Replay — `?replay=<ghost>` (`src/input/replay.ts`, `sweChecksum.ts`)

**Purpose:** A `.wsghost` is a run: the v4 input track plus launch hour, seed, vehicle and
conditions. `?replay=` (same-origin) skips the menu, starts that river and feeds the input
track to `ScriptedSource` on the fixed 1/60 s scripted clock, holding the recorded look per
10 Hz window.

**Determinism contract:** two replays of one ghost produce identical split times, identical
hazard logs (#522 A) and identical SWE checksums (`checksumSweState`, FNV-1a over h/u/w bits, stored per split).
What makes it hold: a scripted or replay run steps SWE on the main thread
(`sweBackend` `scripted-run`); the SWE step-rate compare takes a 1e-6 s epsilon; weather, sky,
surge fronts and erosion refreshes all run on the solver / sim clock; adaptive LOD is off;
scripted runs neither load nor save the eroded bed. `pnpm test:replay-smoke` gates it in CI.

---

### Live race — `src/race/` (#671)

**Responsibility:** Two pages racing the same river over WebRTC: the room (`raceSession.ts`), what both have to agree on
(`raceContract.ts`), the wire, the friend's boat, the gap. A lazy chunk behind `raceRoomChunk.ts`; `runStages.ts` mounts its
stage for a race run. Protocol and limits: [`docs/reference/RACE.md`](./docs/reference/RACE.md).

**Constraint:** No sim layer reads it. `scripts/check-dependency-direction.mjs` bans `race` from `sim`, `systems`, `physics`,
`vehicles` and `terrain`; the friend is a `GhostBody` with no collider. The run clock (`experience/runClock/`) takes a start
time from the race and gives it steps; nothing else crosses.

---

## Level Physics (#657)

### `src/physics/levelWorld/` — one description, three worlds

**Purpose:** what is solid in a segment is one value, the **`LevelPhysicsPlan`**: a single transferable
buffer (`planFormat.ts`: a `Uint32` header, `Float32` body records, the floor trimesh) that is a pure
function of the segment's tile, placement buffer and seed. No three, no React. Browser page, the raft's
Rapier worker and a headless run all build their bodies from it, so they cannot disagree about the level.

| File | Holds |
|------|-------|
| `planFormat.ts` | The buffer, its fields and kinds (rock, log, boulder, plank, debris, pillar), `physicsPlanDigest` |
| `planInput.ts` / `planBuilder.ts` | What a plan is a function of; building it. Runs in `segmentMeshBuild`: on the sim worker with `BUILD_TILE`, or on the main thread, byte for byte the same (`planParity.test.ts`, every map's first 40 segments) |
| `levelPlans.ts` | The run's published plans and eroded floors (`level-plans` slot): the treadmill writes, the world reads |
| `floorCollar.ts` | The ramp around each floor's upstream edge (below) |
| `levelBodies.ts` | Rapier bodies from a plan. The one place a level collider is created, in every world |
| `LevelPhysicsWorld.ts` | The live window (5 behind, 1 ahead of the player's segment), breaking, the floor swap, the change feed the mirror follows |
| `pillarBreak.ts` / `hullShapes.ts` | Fragments of a shattered pillar; the hulls' unit point sets, shared with the meshes that draw them |

**The flow:** `useLevelPlan` (page) and `segmentWorld.ts` (headless) publish a segment's plan →
`physics-world` (92) opens and closes the window *inside* the step, by the segment the player is in, so
when React committed cannot change a run → `physics-events` (93) emits `trestleBreak` / `pillarBreak`.
A plank or pillar breaks when a tracked player body touches it at or above the record's `BREAK_SPEED`,
the speed read before the step (the solver has already spent it after). The page draws the bodies from
the world's poses through the instance pools (`components/LevelBodies.tsx`, `LevelFragments.tsx`).

**Seams.** Two neighbouring floors need not have the same cross-section: a glacial tube opens inside a wide
bank, a flat bed runs into a narrower V. `hullFloor` therefore gives every floor (as built and eroded) a
collar, its first row extruded outward and back up the river's slope. Where the profiles match it lies
outside the previous floor; where they do not, it is a ramp up the lip or a funnel into the tube, where
a runner used to slide past the mouth and out of the world. It is collision only, never drawn. For the
same reason a respawn goes through `respawnPoint` (`systems/map/respawnPoint.ts`): the bare path point
of a tube's first row is *under* its floor.

**A new obstacle** is one record kind in the plan (`planBuilder.ts`) and one draw in `LevelBodies.tsx`.

**The solver** is `@dimforge/rapier3d-deterministic`, named only in `src/physics/rapierModule.ts`: the same
steps give the same bits on every machine, which the `campaign-cross-arch` CI job checks on x64 and arm64.

**Boundaries (Do NOT):**
- Do NOT create a level collider from a component or a vehicle; add it to the plan.
- Do NOT read a rendered transform back into physics; the world's body is the only pose.
- Do NOT put anything in the plan that is not a function of its input (a clock, a store, `Math.random`).
- Do NOT change the record layout or what a kind means without bumping `PLAN_VERSION`: it is part of
  `SIM_FINGERPRINT`, so old `.wsrun` records are refused by name.

---

## Physics Worker (ADR v1)

### `src/physics/rapier.worker.ts` + `RapierWorkerProxy`

**Purpose:** Step the raft's Rapier rigid body off the render thread. **Default on** wherever
the browser exposes `Worker` + `WebAssembly`. Kill switches, in precedence order:
`?physicsWorker=0` (legacy alias `?raftWorker=0`) > capability detection > `?physicsWorker=1` >
Settings → Physics > default on. The decision is made once per vehicle mount by
`resolvePhysicsWorker` (`src/utils/physicsWorkerFlag.ts`); switching mid-session would strand
the Rapier body between two authorities.

**The worker's world is the level (#465 C2, #657 C.2).** There is no authored floor.
`attachLevelMirror` (`src/physics/levelMirror.ts`) follows the page's `LevelPhysicsWorld`: each
segment that goes live is sent whole, as its `LevelPhysicsPlan` buffer (`LEVEL` command), and the
worker builds the same bodies from it with the same `levelBodies.ts`; a floor swap, a broken plank
or a segment leaving the window is one more change. Floating debris is mirrored too: the page's
debris states ride every `STEP`, and the worker's copies are set to them before it steps.
`raftWorkerSession.ts` waits until the level is live (`whenLevelLive`), `INIT`s the worker at the
raft's current pose, attaches the mirror (ACKed), then hands the proxy to `RaftVehicle`; until then
the main-thread path owns the raft, and the worker takes over from wherever the page's raft is at that
moment. Once it owns the hull, a `setTranslation` through the vehicle ref (respawn, restart, the
harness's teleport) poses the worker's raft too (`raftHandle.ts`). The worker runs commands in arrival order, so a change posted
during `INIT` waits for it. Not mirrored: a shattered pillar's fragments.
Breaks (pillar cracks, trestle planks) are decided on the page's world, against the main-thread
body the worker's state overwrites each step.

**Who owns the raft's water force (#455 Phase B):** the **sim worker**. The Rapier worker does
not load `watershed_native` (no `workerWasm.ts` in its module graph —
`rapierWorkerGraph.test.ts`); its old native path resolved `public/` against its own script URL
and never loaded anyway. On the `wasm-worker` SWE backend `RaftVehicle` hands both workers one
end of a `MessageChannel` (`linkPhysicsToSim` → `CONNECT_SIM` / `CONNECT_PHYSICS`), so hull
state and force travel worker-to-worker (`src/sim/hullLinkProtocol.ts`,
`src/physics/hullLinkClient.ts`).

**Tick order (Rapier tick N, linked):**

```txt
1. Take the latest HULL_FORCE (from the state posted after tick N−1, computed on the sim
   worker's live field) — none yet, or older than HULL_FORCE_MAX_AGE (3) ticks → TS fallback
2. Apply water-force impulses (force × dt × 0.001)
3. Apply external impulses (paddle, etc.)
4. world.step()
5. Post HULL (post-step state + authored config) to the sim worker
6. postMessage body snapshot + force diagnostics to render thread
```

So forces computed on sim tick N are applied on Rapier tick N+1 — the state they were computed
for is the one tick N+1 starts from. Before Phase B the force came from a flow sample of the
main-thread *mirror* (already a message old), re-sampled and relayed through `STEP`.

**Data boundary:** hull sample = one `simForces.ts` sample (Float64, 17 values: position,
velocity, authored flow cap, flow scale, authored water level, mass/volume/drag/areas, time,
turbulence); result = the 8-float native output `[forceXYZ, buoyancy, drag, flow, turbulence,
submergedRatio]` + the flow sample used `[dirX, dirZ, speed, surfaceOffset, depth, flags]`.
`STEP`'s `waterForce.simFlow` tells the worker the tick params are authored (sim-sampled).

**Fallback (#467):** the Rapier worker computes no force. With no fresh link force (`wasm-main` /
`wgsl` backends, `?simWorker=0`, failed handshake, the first ticks, a stalled sim worker) it
applies the TS mirror force `RaftVehicle` computed on the main thread for the state that step
starts from (`hullMirrorForce.ts`, sent as `waterForce.mirror`) — the same
`calculateWaterForceFallback` on the same tick params and state that used to run inside the
worker; `waterForceAuthority.ts` `pickHullForce` takes exactly one. Parity of the TS twin with the
C++ path is pinned by `src/physics/__tests__/waterForceParity.test.ts`. Worker init failure or
an explicit off → the main-thread `WaterForceSystem` + Rapier path.

**Two force paths (#467, `waterForceAuthority.ts`):** `'sim-worker'` (forces.cpp in the sim
worker: debris + main-thread vehicle via `FORCES`, the Rapier raft via the hull link) or
`'ts-mirror'` (`calculateWaterForceFallback` on the main thread). `WaterForceSystem` is split into
`sweHost.ts` (the field) and `waterForceBridge.ts` (the forces); the main thread never calls
forces.cpp, even on `wasm-main` (its module only steps the field).

**Phase 2 protocol (collider registration):** `ADD_STATIC_COLLIDER`, `REMOVE_STATIC_COLLIDER`,
`CLEAR_STATIC_COLLIDERS` — segment treadmill meshes can be streamed without a second worker.

**Debug:** DebugPanel (`?debug=1`) has a *Physics worker* section: worker state + the reason
it resolved that way, active force path (`wasm` = from the sim worker / `fallback`), last
force-batch cost in µs, and the live SWE grid. `window.__watershed.physicsWorker` (dev) exposes
raw `waterForce` diagnostics (with `sampledFlow` when the sim worker computed it), `simLinked`
and the tick order.

## Sim Worker (#455)

### `src/sim/simWorker.ts` + `SimWorkerProxy` + `createWorkerSweSim`

**Purpose:** Run the SWE field — and everything that only feeds or reads it — off the render
thread, in one dedicated worker that owns its own `watershed_native` instance. Phase A: the
SWE step. **Phase B (shipped):** the river router and the water forces. Later: HUD chores (C;
the particle commands are gone — splash / mist / waterfall run as GPU compute) and an opt-in Atomics/SharedArrayBuffer fast path (D). Rapier stays in its own
worker: two workers, one for rigid bodies, one for the field.

**Backend (`sweBackend.ts`, once per session):** `wasm-worker` (default, on every renderer
backend), or `wasm-main` (`?simWorker=0`, no `Worker`, a scripted / replay run, or a failed
handshake → `demoteSweSimBackendToWasmMain`). `wgsl` is opt-in: `?swe=wgsl` on a native-WebGPU
boot (it stays on the main thread — it needs the renderer's `GPUDevice`, and the worker must
never request a second one). The renderer backend never picks the gameplay solver (#594 D.2b):
ghosts, splits and `test:campaign` all come from the bit-exact WASM stepper, and the GPU's
place is a visual field over it (#595 C). `wasm-main` and `wgsl` keep the whole pre-worker
path on the main thread (router, forces) unchanged.

**One sim thread (#661, a spike):** `?simThread=1` runs the runner's whole run (`createHeadlessRun`)
in this worker, from a bundle of its own (`src/sim/thread/`), and the page draws its poses
(`experience/SimThreadRunner.tsx`). Off by default, and this section describes the default. What it
measured and the plan it leads to: [`ADR_SIM_THREAD.md`](./docs/reference/ADR_SIM_THREAD.md).

**Clock:** the main thread still decides when to step and with what — `WaterForceSystem`
sends the same dt, splashes and hydro events it would hand the main-thread stepper, in the
same order. The worker runs `createWasmSweSim` on that stream, so the field is
**bit-identical** to `wasm-main` (`src/sim/simWorker.integration.test.ts`, real binary). A
decoupled fixed-dt worker loop is deliberately out: it would change the dt sequence and
therefore the field.

**Router (Phase B):** the main thread sends `ROUTER {reach, launchHour, forecast, H, g}` when
the run or its launch hour changes (same trigger as the main-thread rebuild) and the player's
chain index (`routingChainIndex`, pure JS) on every `SCROLL` / `STEP`. The worker keeps the
`RiverRouter` on its module, rates the edge *before* advancing it (the main-thread order),
advances it by the step's dt and steps with that `edgeEta`; entering cells take the same routed
state (`routedEdgeInflow`, shared code). A freshly placed window is filled only when a routed
state exists; the epoch advances either way. The router survives quality changes (grid
rebuilds) and is freed by `DISPOSE_ROUTER` on unmount.

**Forces (Phase B, `simForces.ts`):** after the frame's `STEP`, `WaterForceSystem` posts
`FORCES {seq, gridId, origin, samples}` for the vehicle (unless the Rapier worker owns it) and
every debris body — authored flow cap and water level, flow-independent config. The worker
samples the flow on its live grid (`sampleSWEFlow`, same function), stages the level
(`stagedWaterLevel`) and runs `computeWaterForcesBatch`, one native call per run of samples
whose configs are equal at float32 — the ABI takes one config per call, and each body has its
own sampled speed and stage; one call for all bodies needs a per-sample-config export (ABI
bump). Results come back in the request's buffer and are applied at the top of the next frame,
with the sampling frame's dt, to bodies still registered (`simForceRequests.ts`). Bit-identical
to a one-body-batch-per-body loop on the main thread over the same field (integration test). The
Rapier worker's hull arrives over its `MessagePort` (`HULL` → `HULL_FORCE`, see Physics
Worker); the worker tracks the window origin (`ORIGIN`, and on every `SCROLL`) so a hull lookup
never pairs the new index frame with the old origin.

**Segment meshes (#487 Phase B, `src/terrain/segmentMeshBuild.ts`):** a segment the treadmill
appends ahead of the camera (`SegmentData.buildAhead`, set by `ChunkManager.appendSegment`) asks
the live sim worker for its meshes: `BUILD_TILE {seq, spec}` carries the build context as
structured-clone data (`SegmentMeshSpec` — the path as its control points), the worker runs the
canyon / collision / wall / water builders on the same TypeScript terrain tile as the main
thread (`terrainTile.ts`; the C++ tile was retired at ABI 16) and answers `TILE {seq, meshes}` with every attribute array transferred; `useGeometries` wraps
them in `BufferGeometry` and `TrackSegment` mounts when they land (nothing renders in that slot
until then — the segment is ~150 m ahead). The builders are three-free (`segmentMeshBuild.ts`,
with exact ports of the curve / colour / plane / normals math in `meshMath.ts`, pinned against
three by `meshMath.test.ts`), so the worker chunk carries no three.js and the main thread runs
the very same code; `geometryBuilders.ts` only wraps their buffers. The boot and
restart pools (the ground under the player), sessions without a live sim worker, and a `TILE`
without meshes (the build threw) or a dead worker all build on the main thread, as before.
Worker meshes equal the main-thread build, every float and index (`terrainParity.test.ts`). The collision buffer still reaches the raft's Rapier worker through
the main thread (`useWorkerStaticCollider`): the main world needs it anyway, and it is ~10 KB.

**Main thread on `wasm-worker`, steady state:** no `computeWaterForcesBatch`, `routeReach*`,
`routedEdgeState`, `stepShallowWater*`, `applySWEEvent` or `scrollShallowWater` calls
(`WaterForceSystem.simWorker.test.tsx` spies on every one). Its module still serves gpu-chores
until Phase C. **Instances per session on WebGL2: two** (main + sim worker).

**Protocol (`simWorkerProtocol.ts`):** `INIT` (page-resolved glue/wasm URLs — a worker's own
location is its script, not the page) → `READY {abi}`; `CONFIGURE`, `COMMIT_BED`, `ORIGIN`,
`SCROLL {fill: inflow | routed}`, `STEP {route?}` (queued `addSurface` ops ride along, applied
one by one), `DISPOSE_GRID`; `ROUTER`, `DISPOSE_ROUTER`; `FORCES` ↔ `FORCES` result;
`CONNECT_PHYSICS {port}`; `FRAME {gridId, frameIndex, epoch, computeMicros, inflow, buffer}` ↔
`RETURN_FRAME`; `BUILD_TILE {seq, spec}` ↔ `TILE {seq, meshes, buildMicros}` (#487 B).

**Frames (`SimFrame.ts`):** η | u | w | b in one transferred `ArrayBuffer`. The main thread
copies it into a stable mirror (`workerSweSim.ts` — readers such as gpu-chores hold `h`
across awaits, so the mirror is never a transferable) and returns the buffer; the worker
pools two. The worker copies out of the WASM heap on publish, so no heap view crosses
threads. `b` is filled only when the worker's bed changed in a way the main thread cannot
reproduce — a scroll, or an authored braid carving it (`bed: true`, #467); a bed the main
thread just committed is already in its mirror, so steady-state frames skip both copies. `inflow` is the routed
state the worker last derived; the mirror fills scrolled-in cells with it until the next frame
replaces the whole mirror (cosmetic only).

**Latency / ordering:** a step's field lands one message later (`fieldVersion` bumps then).
`scroll()` and `commitBed()` apply to the mirror at once and bump the epoch; a frame from an
older epoch is discarded, so the mirror never pairs a field with a window or bed it was not
computed on (same rule as the WGSL readback). Force results are world-space and always computed
on a consistent (grid, origin) pair inside the worker, so they are applied, not dropped, across
a scroll. Debris forces trail the field by one frame; the raft's by one Rapier tick.

**Failure:** `Worker` construction throws, the module fails to load in the worker, a worker
script error, or no `READY` within the WASM init deadline + 2 s (`?wasmInitTimeout=`) → the
handshake rejects (memoized — never retried into a second worker) and `WaterForceSystem`
falls back to `wasm-main` with a console warning — forces and router included. A worker that
dies *after* its field has stepped turns SWE off (`fail-open`) and forces fall back to the TS
math on the main thread; the Rapier worker drops the stale hull force after
`HULL_FORCE_MAX_AGE` ticks. No JS stepper or force loop in the worker.

**Worker bundle:** `simWorkerGraph.test.ts` keeps the map registry, React and THREE out
(the reach arrives as data; `SWE_MEAN_DEPTH` and the default forecast live in leaf modules).

### SWE quality budgets — `src/systems/water/sweQuality.ts`

The SWE height field is a visual system and is budgeted by the live quality preset
(`useQualityPreset`, which LODManager may downgrade adaptively):

| Preset | Grid | Cell | Step rate | Displacement |
|--------|------|------|-----------|--------------|
| low | — | — | off | 0 |
| medium | 32×24 | 0.75 m | 30 Hz | 0.14 |
| high | 48×32 | 0.5 m | 60 Hz | 0.22 |
| ultra | 128×80 | 0.5 m | 60 Hz | 0.26 |

`WaterForceSystem` reallocates the grid + upload texture when the budget changes, steps at
most `stepHz` times per second, and publishes `displacementScale` through the height-field
snapshot to `FlowingWater`. `injectSWEDisturbance` no-ops while the budget is disabled, and
the pending queue is capped, so splashes can't accumulate work nobody drains.

**Constraint:** do NOT quality-gate the force math. Buoyancy / drag / flow are
gameplay-affecting and must run identically at every preset.

### SWE bathymetry — `src/systems/water/bathymetrySampler.ts`

The solver's bed field `b` is **sampled from the canyon**, not left at 0 (#374 Phase 2).
Each live `TrackSegment` publishes its **hull grid** (`SegmentBedGrid` — the collision tile's
`h` plane plus the path point of each row, from `buildSegmentMeshBuffers` on the main thread
or the sim worker) once its meshes exist (`useGeometries`), keyed by segment ID so a recycled
treadmill slot replaces its own entry. The sampler interpolates the hull's own triangles,
so the SWE bed and the Rapier trimesh are one surface (#487 C; `terrainBedAgreement.test.ts`
holds them to 1e-4 at 200 random points per segment). `WaterForceSystem.refreshBed()`
rasterizes the registered sources into `grid.b` before stepping — only when the
player-centred window slides a whole cell or the registered set changes, not every frame.
The same whole-cell move first scrolls `h`/`u`/`w`/`b` through the index frame
(`scrollShallowWater`, `sweScroll.ts`), so the field stays fixed in world space and this
rasterize only rewrites the bed of a window that is already in the new frame.

**Upstream edge (ABI 10):** the window's +Z (last-row) edge is not transmissive when routing is
available. `riverRouter.ts` routes the launch hour's `flowRate` (`flowForecast.computeFlowRate`,
× 40 m³/s) from the glacial head down the campaign chain (`routingReach.ts` geometry,
`emscripten/routing.cpp` numerics), and `WaterForceSystem` hands the routed stage at the
player's segment (`useGameStore.currentSegmentIndex`, run-session map) to the step as
`edgeEta`; the scroll fill and a freshly placed window take the same routed state. So the hour
changes η — and therefore the hull through `sampleSWEFlow` — at the boundary, not only through
authored `hydroEvents` disks. `applyForecastToSegmentParams` still reshapes the authored
channel; the edge adds the wave. The routing never runs in TypeScript.

**Weather over a reach (ABI 14, #464 D):** the WeatherDirector's river weather reaches the
router once per step (`setWeather`). Weather with no reach (`overSegment` unset) rains on the
head, as before. A storm the script sits over a segment is **lateral inflow** there:
`routeReachLateral` routes the day's own head hydrograph and adds the weather's runoff
(`weatherFlowRateDelta × 40 m³/s`) at the top of that chain segment — so that reach's edge
rises at once, the reaches below with the routed lag, the reaches above never
(`riverRouter.lateral.test.ts`). A zero lateral routes bit-identically to `routeReach`.

**Squall front:** when the river weather strengthens to a storm ≥ `SQUALL_SURGE_INTENSITY`
while the player is on or below the reach it sits over, `weatherSurge.ts` sends one `surge`
front (stage `0.25 × intensity`) through the window at its bore speed, in world z, entering on
the side it will cross from (a runner outruns a ~3 m/s bore and meets it ahead; a slow raft is
overtaken). One front per squall: the storm must ease below half the trigger to re-arm.

**Datum (#487 C):** one for every segment. The water sheet hangs `WATER_LEVEL` above the path
and the hull floor `floorHeight` above it, so `b = floorHeight − (WATER_LEVEL − H)`
(`BED_DATUM`): a cell dries exactly where the floor rises through the water sheet, and the bed
is continuous across segment joins. This used to be a per-segment re-datum against the
mid-segment thalweg, because the slot profile floated its floor ~4 m above the sheet; the slot
profile is now lowered onto the shared datum (`TERRAIN_SLOT_FLOOR_LIFT`, floor and wall shell
together). Rock noise is excluded (the hull has none). Cells no segment covers
get `BATHYMETRY_DRY_BED` (`H + 2`) — dry land, not open water. Every cell is rewritten on
each refresh, so a previous slot's bed cannot leak into the next window. The strongest
riffle crests reach the sheet and read shallow-to-dry, as the meshes show them.

**Erosion (#487 E):** the river works its bed. Each mounted segment registers its hull grid
as built with `erosionField.ts`, and every solver step `sweHost` hands the field (the h/u/w/b
mirror every backend keeps on the main thread) to `accumulateFieldErosion`: each hull vertex
inside the window integrates `dE/dt = 0.005·max(0, q − 0.12) − deposit(q)` with `q = |u|·d`
(`terrain/erosion.ts`; still water does nothing, slowed water drops what it carries). The floor
every consumer reads is `h − E` clamped to ±0.4 m: the trimesh and the bed take it at their own
vertices, the visual floor interpolates it over the hull's own triangles — the three agree to
1e-4 at every hull vertex (`erosion.test.ts`). A segment re-meshes (floor, trimesh swap,
bathymetry re-register) when its plane has moved 1 cm since its last mesh, at most every 3 s
of solver time — so a replay refreshes on the same step. `setSegmentFloor`
(`levelBodies.ts`) adds the new floor's trimesh to the segment's body before it removes the old one,
between two steps, so a body standing on a refreshing floor (the hydro basin under a dam release's
surge, #578 A) is never over a gap. The plane outlives the mount: it is
saved per `mapId:segmentIndex` (`PersistenceSystem` `erosion`, quantized and run-length
coded, ≤ 200 kB, oldest first out) and the next mount — later today or tomorrow's river —
starts from it. Scripted / replay runs neither load nor save it. After a storm, meander's
second bend has dug its outside flank ~5× a clear day and ~3× its inside
(`erosionBend.test.ts`, committed binary); `safeZones.test.ts` holds every authored envelope
to a body on the deepest pool dug the full 0.4 m.

The result: a slot canyon dries out a couple of metres off-centre, a delta/pond stays wet
across the whole window, at identical grid sizes. `?sweDebug=1` mounts `SWEBedDebugOverlay`
(`src/components/SWEBedDebugOverlay.tsx`), a false-color view of the sampled bed — blue deep,
cyan shallow, tan dry.

**Constraint:** `low` quality allocates no grid, so bathymetry upload is a no-op there.

### Authored hydroEvents — `src/systems/water/hydroEvents.ts`

Maps declare `hydroEvents[]` (launch-hour keyed inflow / vortex / braid / roughness / surge).
After each SWE step, `WaterForceSystem` applies active events onto the same grid
(`applySWEEvent` C++ ABI 8 — `surge` since ABI 14 — or TS fallback). Ghosts hash the live set
(`hydroFairness.ts`). A `surge` is a stage step moving downstream at the bore speed of its
height (`surgeFrontSpeed`): the host places the front on the run's solver clock
(`authoredSurgeFrontZ` — from `SURGE_RUN_IN` m above the segment centre to as far below, then
`SURGE_PAUSE_SECONDS` before the next), and the kernel paints a band across the whole window
that raises η to the stage and carries the water downstream.

**Playability contract (#398).** An authored hour has to be *seen and felt*:

| Kind | Mesh (η / b) | Hull (sampleSWEFlow → calculateWaterForce) |
|------|--------------|--------------------------------------------|
| `inflowPulse` | η rises | stage lifts `waterLevel` (buoyancy) + downstream momentum; stage also raises the speed cap by `SWE_STAGE_SPEED_BOOST` |
| `vortex` | η sink | swirl in `u,w` — **and** the `vortex` system stands down on that segment (`shouldApplyAuthoredVortexImpulse`), one field, one owner |
| `braid` | bed shoal (idempotent max, not an accumulation) | lateral push around the shoal |
| `roughness` | — | `u,w` damped, slower line |
| `surge` | η step crossing the window (only raises) | stage + downstream momentum as the front passes |

`hydroContrast.ts` measures both halves for a pair of hours and
`hydroContrast.test.ts` asserts `glacial` / `hydro` / `delta` clear
`HYDRO_CONTRAST_MARGINS` at 06:00 vs 14:00, as does the storm fixture
(`STORM_SURGE_FIXTURE`, a squall's front) on every backend. The lumber braid is authored only on
hours the forecast actually opens `washedOutGap`. `hydroHud.ts` turns the live set
into the HUD's hour board (`ForecastHUD`). `?hour=14` overrides the launch hour for
one page load (read-only, never written to persistence) so the same map can be
smoke-tested at both scouting hours.

**Constraint:** `h` is the free-surface *perturbation* η (swe.h ABI), zero at rest —
never seed it with the still depth. One sim backend per session, fixed at first use by
`resolveSweSimBackend()` (`sweBackend.ts`): the C++ WASM stepper, or on a native-WebGPU boot
(`?swe=wgsl`, device limits met) its WGSL twin `swe.wgsl` via `WgslSweSim.ts` on the
renderer's own `GPUDevice` — never both. `WaterForceSystem` drives either through `SweSim`
(`sweSim.ts`). On WGSL the field and every writer (splash delta, bed, `applySWEEvent` kernel) live on
the GPU; `h/u/w/b` readers see a mirror refreshed by async readback (one step behind) and
`fieldVersion` gates the height-texture upload. `?swe=wasm` pins the C++ stepper. `pnpm test:wgsl`
holds the two within 1e-5 on the host-smoke fixtures, the hull samples and the hydroContrast margins.
HeightmapFlow was deleted (#413) and must not come back.

---

## WASM Module

### `src/systems/water/{wasmAbi,wasmLoader,WatershedWasm,waterForceFallback}.ts` + `emscripten/`

**Layout:** `emscripten/common.h` (shared constants/types) + `forces.h`/`forces.cpp` (water force
math) + `swe.h`/`swe.cpp` (solver + SIMD grid sweeps) + `simdf32.h` + `chores.h`/`chores.cpp` (optional gpu-chores;
not SWE) + `routing.h`/`routing.cpp` + `bindings.cpp` (the plain C ABI: `extern "C" ws_*`
exports, the only Emscripten include) + `host_smoke.cpp` (host assert runner). TypeScript: `wasmAbi.ts` (the `WASM_ABI` export table and `bindNativeModule`), `wasmLoader.ts` (fetch once, hash once, instantiate — shared by `getWasm()` and the sim worker), `WatershedWasm.ts` (SWE grid / force batch heap helpers), `waterForceFallback.ts` (TS twin of `forces.cpp`). The loader requires `getVersion()` to equal `WASM_ABI_VERSION` (**20**) exactly — no floor since #533: every export is required at bind. `pnpm gen:abi` writes that number from `abi.def` and `gen-abi --check` holds every file to it; WASM.md has the version history. Since #467 the whole `swe.cpp` step is 4-wide (`simdf32.h`): lift + CFL max, a branchless HLL / hydrostatic reconstruction over four adjacent faces, and the per-cell gather with damping fused — bit-identical to the scalar scheme on the host. Every preset's step is held to `SWE_STEP_BUDGET_MS` by `pnpm profile:swe` / `profile:physics`. All compile/link flags live in `CMakeLists.txt`; `build.sh` and `COMPUTE_SOURCES` are the only
places a new compute translation unit must be registered. Host: `cmake -S emscripten -B emscripten/build-host`.

**Purpose:** Optional C++/WASM acceleration layer for computationally intensive physics:
Archimedes buoyancy, drag force, river-current flow force, and a nonlinear
well-balanced Shallow Water Equations (SWE) grid simulator (conservative finite
volume, HLL + hydrostatic reconstruction, wetting/drying). A pure-TypeScript fallback is provided
for every calculation so the game runs correctly when the WASM binary is absent.
SWE is **domain hydrology**, not gpu-chores. HUD reduce/hist/downsample live in
`src/rendering/gpuChores/` and optionally call `chores.cpp`. Independent of the renderer backend.

**Lazy-load pattern:**

```ts
import { getWasm } from '../systems/water/WatershedWasm';

// Call once (e.g., in a useEffect or game-init hook):
const wasm = await getWasm();

// Then use (forces go through the batch; ABI 15 has no single-body export):
const batch = createWaterForceBatch(wasm, 1);
```

`getWasm()` returns a `Promise<WatershedNativeModule>`. Subsequent calls return the
same cached promise (singleton pattern via module-level `_modulePromise`). The WASM
glue JS (`/watershed_native.js`) is loaded via a dynamic `import()` that bypasses
bundler resolution — it is served as a static asset from `public/`.

**JS fallbacks (pure TypeScript):**
- `buoyancyFallback(submergedVolume, density?, g?)` — matches C++ formula
- `dragForceFallback(vx, vy, vz, cd, area, density)` — matches C++ formula

These are used in unit tests and in any code path that does not need the SWE grid.

**Exports (key):**
- `getWasm()` → `Promise<WatershedNativeModule>`
- `createSWEGrid(mod, width, height, dx?)` → `SWEGrid` (allocates grid in WASM heap)
- `buoyancyFallback`, `dragForceFallback`
- Interfaces: `Vec3`, `WatershedNativeModule`, `SWEGrid`

**Current integration:** `LevelPhysicsWorld` registers floating debris into
`WaterForceSystem` (via `WaterForceRegistry`);
`WaterForceSystem` owns the lazy `getWasm()` load and falls back to the TS
implementations when the module is unavailable.

### Build

**Primary path — `build.sh`:**

```bash
bash scripts/emsdk-pinned.sh   # once: emcc 4.0.23 into ./emsdk
pnpm build:wasm                # runs emscripten/build.sh
```

Output written to `public/` (served as static assets by Vite):
- `public/watershed_native.js` — Emscripten glue (`_ws_*` C exports; ends with `WATERSHED_WASM_SHA`)
- `public/watershed_native.wasm` — WASM binary
- There is no threads variant: `--threads` was retired in #533 (no consumer; production sends no
  COOP/COEP, and the sim worker is the off-main-thread path — WASM.md, *Threads (retired)*)

**Toolchain pin (#467):** `pnpm build` no longer runs `build.sh` (the pair is committed;
`pnpm build:full` is the old chain). `build.sh` exits 1 when emcc is missing or differs from
`emscripten/EMCC_VERSION`; `WATERSHED_ALLOW_EMCC_MISMATCH=1` builds aside into
`emscripten/build/out/`, and `--debug` always builds aside, so nothing but a
pinned release build ever writes `public/` or the stamp.

**Pairing:** `public/watershed_native.{js,wasm}` are committed and must be rebuilt
from pinned emcc **4.0.23** in one `pnpm build:wasm`. CI instantiates that committed
pair (`createWatershedNative()` / `emscripten/smoke_test.mjs`) and
`git diff --exit-code`s the artifacts after rebuild. The loader rejects a mixed js+wasm pair
by hash before instantiating it (`WATERSHED_WASM_SHA` vs `WASM_BINARY_SHA`).

**Flags:**
| Flag | Effect |
|------|--------|
| _(none)_ | Single-threaded, `-O3`, SIMD |
| `--debug` | `-O0 -g3`, assertions, safe heap → `emscripten/build-debug/out/` |

**Alternative — CMake:** `emscripten/CMakeLists.txt` provides a CMake build path for
IDE integration, but `build.sh` is the canonical route used by `pnpm build:wasm`.

**Emscripten settings of note:**
- `MODULARIZE=1` + `EXPORT_NAME='createWatershedNative'` — module factory pattern
- `ALLOW_MEMORY_GROWTH=0` — one fixed 16 MiB heap; heap views are made once (see WASM.md, Linear memory budget)
- `EXPORT_ES6=1` — ES module output compatible with Vite
