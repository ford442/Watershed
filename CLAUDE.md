# CLAUDE.md — Watershed

**Watershed** is a high-octane, first-person downhill runner set in a river canyon system. The player slides/rafts from an alpine source to a valley delta, with procedurally-generated track segments driving the experience. Think: Sonic-speed meets survival sim, rendered in a web browser.

---

## Quick Start

```bash
pnpm install       # pnpm only — a preinstall guard refuses npm/yarn (pnpm-lock.yaml is the one lockfile)
pnpm start         # dev server on port 3000 (Vite)
pnpm test          # unit tests (Vitest + Testing Library) — behaviour only
pnpm test:perf     # wall-time / heap budgets (*.perf.test.ts), its own CI step
pnpm test:campaign # whole runs through SimCore in Node, no browser (src/sim/headless, #556 B), its own CI job
pnpm campaign      # the balance lab (#577): maps × vehicles × pilots × hours over worker threads → finish / time / deaths table; --baselines is the CI gate (docs/reference/BALANCE.md); --verify <file.wsrun> re-simulates a recorded run and checks its claim (docs/reference/RUN_RECORD.md)
pnpm lint          # ESLint (flat config, TS + react-hooks + R3F rules)
pnpm typecheck     # tsc --noEmit + the strict-buffers ratchet + the layout/dependency-direction/no-GLSL/segment-literal/typecheck-surface/orphan/tracked-junk guards + knip (unused files / exports / deps)
pnpm typecheck:native # emscripten/build tree + compile DB match the pinned emcc and CMake's Release flags (clean checkout: nothing to check)
pnpm typecheck:test  # tsc over the tests too (tsconfig.test.json; tsconfig.json has no vitest globals)
pnpm build         # production build → build/ (hidden sourcemaps → build-sourcemaps/); no emcc needed — ships the committed WASM pair
pnpm build:full    # build:wasm, then build — the deploy path (build_and_patch.py); needs the pinned emcc
pnpm build:wasm    # rebuild public/watershed_native.* + the river voice (src/systems/audio/riverVoice/watershed_voice.wasm) — needs emcc 4.0.23 (`bash scripts/emsdk-pinned.sh`)
pnpm build:assets  # assets/src/<pack>/*.glb → public/packs/<pack>/ (meshopt + baked LODs + manifest); `pnpm build` runs it first
pnpm build:icons   # assets/icons/icon.svg → public/icons/*.png (the install icons; committed)
pnpm check:assets  # CI: public/packs/ must be byte-identical to what assets/src/ builds to
pnpm build:textures # rock / concrete PBR sets → public/textures/*.ktx2 — needs the pinned ktx (`bash scripts/ktx-pinned.sh`, textures/KTX_VERSION)
pnpm league:build  # the Ghost League's verifier bundle → server/builds/; `pnpm league:start` runs the service (server/, #660; docs/reference/LEAGUE_SERVICE.md)
pnpm test:race-smoke # two browsers race each other over loopback WebRTC (#671; needs a build; docs/reference/RACE.md)
pnpm check:textures # CI: re-encode in a temp dir; public/textures/ byte-identical and within textureMaxBytes
```

> Requires WebGL 2.0. The build targets `es2022` (`build.target` in `vite.config.ts`; syntax floor Chrome 94). The production renderer is three's `WebGPURenderer` with NodeMaterial/TSL
> materials (#609): native WebGPU where a hardware adapter passes the probe (`?renderer=auto`), its WebGL2 backend otherwise (`?renderer=webgl` forces it). There is no GLSL / `WebGLRenderer` path:
> when neither node backend starts, boot throws `RendererUnavailableError` — see [`docs/reference/RENDERER.md`](./docs/reference/RENDERER.md).

---

## Stack at a Glance

| What | How |
|------|-----|
| Framework | React 19 + TypeScript |
| 3D rendering | Three.js 0.185 + React Three Fiber 9.8 |
| Physics | Rapier 0.19 (`@dimforge/rapier3d-deterministic`, WASM; named only in `src/physics/rapierModule.ts`) — [`SYSTEMS.md`, Level Physics](./SYSTEMS.md) |
| Build | Vite 7 |
| Shaders | NodeMaterial / TSL only (#609); no `ShaderMaterial` or `onBeforeCompile` in `src/` (`scripts/check-no-glsl.mjs`) |
| Package manager | pnpm only (`packageManager`, `preinstall` guard) |
| Saved data / offline | IndexedDB via idb-keyval (`systems/persistence/store.ts`); vite-plugin-pwa `injectManifest` + Workbox service worker (`platform/`) — [`docs/reference/OFFLINE.md`](./docs/reference/OFFLINE.md) |

---

## Directory Map

`server/` is the Ghost League's verification service, a pnpm workspace package deployed apart from the site (#660,
[`docs/reference/LEAGUE_SERVICE.md`](./docs/reference/LEAGUE_SERVICE.md)): it re-simulates submitted `.wsrun` files with `src/sim/headless/` bundled as it is.
It may import only headless and `systems/runRecord/` modules (dependency guard); its relative imports carry `.ts` (Node runs it directly).

Single canonical tree (matches `git ls-files src` layout; star-marked paths are primary touch points).

```
src/
├── App.tsx                      # Composition only (#521 C): boot → MenuShell → Experience
├── boot/                        # useRendererBoot (probe, envelope, crash guard, quality clamps) + RendererBoot (Canvas)
├── ui/                          # useGamePhase (menu / playing / paused, map pick) + MenuShell (loader, menus, options); coach/ (prompt HUD, binding table, First Descent offer, controls page)
├── harness/                     # Dev / test only, lazy behind their flags: dev toggles + overlays, ?replay= / ?river= autostart, the ?screenshot=1 harness API (which also starts Director mode)
├── director/                    # Director mode (lazy, off the precache): `?director=<ghost>` replays a run from cinematic cameras (chase / drone / water / flyby / auto / rails) and exports a 1080p60 MP4 (WebCodecs + mediabunny, OfflineAudioContext soundtrack) — docs/reference/DIRECTOR.md
├── bench/                       # The graphics benchmark (#683 A, lazy, off the precache): `?bench=1` / Options → Graphics → Run benchmark; four fixed flights × every preset → a report to paste and a recommended preset, on an ordinary run that saves nothing — docs/reference/RENDERER.md, *Benchmark*
├── race/                        # Race a friend (#671, lazy, off the precache): invite links → WebRTC → lobby, countdown, gap, results; the friend's boat is a ghost no sim layer may import — docs/reference/RACE.md
├── workshop/                    # River Workshop (lazy chunk, StartMenu → RIVER WORKSHOP; ?editor=1 opens it at boot): workshopStore (zustand + zundo undo/redo, LevelData as truth), editorSegments, inspector / biome / path / validation panels
│                                #   timeline/ (segments × biome / hazards / weather / gameplay / verify, drag-reorder), schemaForm/ (inspector fields derived from level.schema.json), verify/ (Verify river: headless novice in a worker, re-run on every edit, its line in the viewport), preview/ (lazy: live water on the selected reach, a run of its own on its own sim worker), share/ (link / file with Verify stamp + picture)
├── i18n/                        # ★ t() / useT() over typed catalogs (#566): en/*.ts is the key source (entry), locales/<id>.json lazy; format.ts on Intl. ESLint bans JSX literals in components/ + ui/
├── config/queryFlags.ts         # ★ The only reader of the query string (queryFlags / queryParam / editQuery); ESLint bans location.search elsewhere
├── platform/                    # Installable offline shell (#597 E): sw.ts (the service worker → build/sw.js), swRoutes / swPolicy (pure), lazy registration + update notice (startPlatform → serviceWorker), installPrompt (Start menu INSTALL)
├── Experience.tsx               # Scene root: LOD/Biome providers, InnerExperience
├── index.tsx                    # Entry: Rapier pre-init, global handlers
├── style.css                    # UI, loader, overlays
│
├── experience/                  # Scene composition split from legacy Experience
│   ├── InnerExperience.tsx      # Track, vehicle, post-processing wiring
│   ├── ExperienceUI.tsx           # HUD / menu shell
│   ├── SceneLighting.tsx
│   ├── VehicleMount.tsx
│   ├── WaterStack.tsx
│   ├── runClock/                # The run clock (#660 C, #671): a player's run in real time on whole fixed steps, so its `.wsrun` verifies (RUN_RECORD.md)
│   ├── league/                  # The league's use of it (lazy): what a finished league run sends, its status line
│   ├── constants.ts
│   └── hooks/                     # useExperienceWorld, lifecycle, inner state
│
├── components/
│   ├── TrackManager.tsx         # ★ Chunk treadmill (map-driven via MapSystem)
│   ├── TrackSegment/            # ★ Canyon chunk geometry + decorations
│   ├── FlowingWater.tsx         # ★ Water surface (TSL node material)
│   ├── EnhancedSky.tsx          # Biome sky + fog (useBiome)
│   ├── WaterReflection.tsx      # Planar reflection pass
│   ├── ReactiveAudio.tsx        # Biome/speed-reactive audio
│   ├── WeatherSystem.tsx        # Rain/snow/fog particles
│   ├── PostProcessingPipeline.tsx
│   ├── GameHUD.tsx / PauseMenu.tsx / Loader.tsx
│   ├── Environment/             # Biome decorations (~34 types, all `.tsx`), drawn through treadmill-wide pools (`rendering/instancing/`, #595 B)
│   ├── LevelBodies.tsx          # Draws the level's bodies (rocks, logs, planks, debris, pillars) from the world, through the pools
│   └── Obstacles/               # Rock geometry / variants, pillar break VFX
│
├── input/                       # ★ InputHub (#486): every device → one InputFrame per sim frame
│   ├── InputHub.ts / InputFrame.ts / InputHubTick.tsx   # merge + tick at useFrame −100
│   ├── sources/                 # KeyboardMouse, Gamepad (lazy), Touch (lazy), Scripted (?input=script:)
│   ├── haptics.ts (+ hapticsImpl) / pauseBus.ts / menuNav.ts / touchMode.ts / handheld.ts
│   └── InputLookApply.tsx       # gamepad right stick + touch drag → camera rotation
│
├── vehicles/
│   ├── vehicleKind.ts           # `VehicleKind`, declared once (#656); switch on it with assertNever — ESLint bans kind-to-kind ternaries
│   ├── registry.ts              # ★ What each vehicle is, as data (#659 A): floats / paddles / swims / water hull / HUD / ghost pose / run-key class / unlock
│   ├── vehicleRig.ts / rigs.ts / vehicleChunks.ts / useVehicleHost.ts  # One rig shape per vehicle, for the page and headless (#682 C)
│   ├── RunnerVehicle/           # ★ Default first-person runner
│   ├── RaftVehicle/             # Third-person raft mode
│   └── KayakVehicle/            # Third-person kayak (#659): keel samples on the SWE field, paddle strokes, edge, roll
│
├── systems/                     # Core game systems (see SYSTEMS.md)
│   ├── map/MapSystem.ts         # ★ JSON maps, chunk config, procedural fallback
│   ├── map/setPiece.ts          # ★ `setPieceAt(index)`: approach / waterfall / splash / slot / pond / rapids, from the map's own segments (#681); shake, FX, audio and score ask it, never a segment number
│   ├── map/ChunkManager.ts      # Segment pool / treadmill
│   ├── reach/ReachStreamer.ts   # Reach manifest streaming (ReachManager host: experience/)
│   ├── events/GameEvents.ts     # The one typed event bus (gameEvents.emit / on) — no window CustomEvents
│   ├── GameState.ts             # ★ One run's Zustand store — the only root *.ts (no barrel)
│   ├── session/                 # What outlives a run (#658 A): sessionStore (graphics settings mirror, render scale, ghost toggle), RunStoreBridge (useActiveRun / followRun: the page re-binds when a restart replaces the run)
│   ├── persistence/store.ts     # ★ The device's saved data: IndexedDB snapshot read before React mounts, sync storeGet / storeSet; ESLint owns localStorage here
│   ├── biome/BiomeSystem.tsx    # Biome look only: per-provider store (useBiomeStore / useBiomeSelector / useBiomeId / useBiomeTimeOfDay) + useBiomeSetters
│   ├── hazards/                 # Map set-piece hazards (#522): hazards[] → dormant/armed/telegraph/active/spent on SimCore, reads ctx.water
│   ├── gameplay/                # ★ GameplayProfile per segment (flow cap, surface, cold, wind) — gameplay never reads a palette (#521 B)
│   ├── expedition/              # Expedition (#684): the endless generated river. expeditionTables.ts is what a designer edits (bump EXPEDITION_VERSION with it), generateReach.ts pure (seed, depth, channel) → LevelData, the fork and the reserves on SimCore (lazy) — docs/reference/EXPEDITION.md
│   ├── lessons/                 # A taught reach's beats (map `lessons[]`) on SimCore; coach/ keeps what the player has been told (SYSTEMS.md)
│   ├── journey/                 # River Stones + unlocks (#611 A): stones.ts (pure: run → stones), journeyLedger (STORE_KEYS.journey), cosmetics / skyVariants, cosmeticsRuntime; cosmetic or access only, never stats
│   ├── league/                  # Ghost League client (#660 C): opt-in device key, submit queue, boards. Only in a build with VITE_LEAGUE_URL (`config/league.ts`: everything league hangs off that constant); screens in `ui/league/`
│   ├── runRecord/               # `.wsrun` (#642 A): runRecordTap (all the entry carries), RunRecorder (installed by headless runs and the ?screenshot=1 harness), the step log + codec, the file envelope — docs/reference/RUN_RECORD.md; `leagueContract.ts` is what the client and server/ agree on
│   ├── lod/LODManager.tsx       # LOD budgets + adaptive quality (render scale, then preset)
│   ├── lumber/trestleSpan.ts    # Breakable trestle deck (forecast + hydroEvents)
│   ├── water/waterSimSystem.ts / splashSimSystem.ts  # ★ The water's step, forces and contacts on SimCore (#682); SplashSystem.tsx draws them
│   ├── water/sweSwirl.ts        # Surface swirl owner — SWE sink vs authored drain
│   ├── water/sweQuality.ts      # SWE grid/step/displacement budget per quality preset
│   ├── water/sweScroll.ts       # SWE window cell lattice + scroll twin (keeps the moving field world-stable)
│   ├── water/riverRouter.ts     # Launch-hour discharge routed down the campaign chain → SWE upstream-edge stage
│   ├── map/routingReach.ts      # Campaign chain as (length, slope, width) per segment for the routing
│   ├── audio/AudioSystem.ts     # AudioManager facade over soundLibrary / sfxVoices / ambientBed / audioMix / acousticRouting / synthBuffers
│   ├── audio/riverVoice/        # The river's voice (#613): watershed_voice.wasm (C++, emscripten/river_voice.cpp) on an AudioWorklet, fed VoiceFrames by the sim worker
│   ├── audio/wetnessMuffle.ts / water/wasmLoader.ts (+ wasmAbi.ts)
│   ├── vehicle/VehicleSystem.ts # Friction table, impact tracker, raft steer (the old class hierarchy is gone)
│   └── …
│
├── maps/                        # Authored map JSON + registry.ts (menu metadata; `levelData` comes from the lazy levels.ts chunk via levelStore.ts — Node entries and the Workshop import levelsSync.ts)
├── configs/                     # biomes.ts (BiomeId, WATER_PROFILES, HUD labels), BiomePalettes.ts, TrackBiomes.ts
├── constants/                   # game.ts, weather.ts, waterFlow.ts, …
├── hooks/                       # useVehicleTunerSim, useDisposeOnReplace (★ any geometry / material a component builds itself: R3F never disposes it), … (no barrel)
├── materials/                   # Node materials + the hosts the scene calls (`requireNodeMaterials()`, nodeMaterials.ts)
│   ├── water/                   # ★ Water material host + node material
│   ├── river/ canyon/           # Surface hosts (RiverNodeMaterial / CanyonNodeMaterial, #256 path A)
│   └── tsl/                     # Shared TSL noise helpers
├── rendering/                   # createRenderer, gpuChores, WireframeDebug, rendererConfig
│   └── compute/                 # GPU particle fields (#595 A): one TSL kernel (emit / integrate / collide / die / spray gate), bursts + CPU reference, draw materials; the visual water field (#595 C); node renderer only
├── physics/                     # PhysicsStage (the page's one world), rapierModule, waterForceAuthority
│   └── levelWorld/              # ★ LevelPhysicsPlan (#657): a segment's solid things as one buffer, applied by page and headless alike
├── sim/                         # Sim worker (#455): SWE step, river router, water forces — proxy, protocol, SimFrame
│   ├── core/SimCore.ts          # ★ The one fixed-step gameplay clock + system registry (#521 A); ticked by experience/SimCoreTick
│   ├── thread/                  # The one-sim-thread spike (#661 A, `?simThread=1`, off by default): a whole headless run in the sim worker, drawn by experience/SimThreadRunner — docs/reference/ADR_SIM_THREAD.md
│   ├── core/runScope.ts         # ★ A run as a value (#593): `defineRunState` slots, `withRun`; the page holds one run, headless N (RUN_CONTEXT.md)
│   └── headless/                # ★ Node-only campaign harness (#556 B): createHeadlessRun + stepHeadless run SimCore, Rapier, the shipped WASM and the treadmill with no browser; only tests and `pnpm campaign` import it. pilots/ (player-observation drivers), report/ (RunReport, baselines, --set), campaign/ (the CLI's worker job), verify/ (`.wsrun` re-simulation: `pnpm campaign --verify`)
├── assets/                      # Authored packs (#536): packManifest (validator), AssetPack (loadPack), AssetRegistry (prop → pack), useAssetInstance
├── math/                        # scalar.ts (clamp/lerp/smoothstep), hash.ts (sinHash), random.ts (createRng: the one PRNG)
├── terrain/terrainTile.ts       # Canyon floor as a tile of planes — the one canyon-profile source (#487; TS-only since ABI 16)
├── terrain/segmentMeshBuild.ts  # Segment meshes as buffers, three-free — built on the sim worker for treadmill appends (#487 B)
├── terrain/placement.ts         # Segment props as one packed buffer, heights from sampleTile — rides BUILD_TILE with the meshes (#487 D); entry + step order, the format / writer / category families in placement/ (#559 C)
├── utils/                       # levelValidator, reachValidator, …
└── formats/                     # level.schema.json, reach.schema.json
```

Full file listing: `git ls-files src`

---

## Core Systems

### Reach / Biome / LOD Systems

Since April 2026, an orchestration layer wraps the track treadmill with streaming reaches,
biome-context transitions, and adaptive LOD. The live wiring runs in `Experience.tsx`:
`LODProvider` → `BiomeProvider` → `SunPositionProvider` → `InnerExperience`
(track / vehicle / `WaterStack`, whose `WaterForceSystem` + `SplashSystem` register the `water` and `splash` SimSystems and draw them).
A run's state flows through its Zustand store (`GameState.ts`); the player's settings mirror and render scale are the page's (`session/sessionStore.ts`).

**All details, contract cards, dependency graph, and architectural constraints are in
[`SYSTEMS.md`](./SYSTEMS.md).**

---

Watershed scene composition is split: providers in `Experience.tsx`, graph wiring in
`InnerExperience.tsx` / `WaterStack.tsx`. Contract details live in **[`SYSTEMS.md`](./SYSTEMS.md)**;
extended docs in **[`docs/reference/DOCUMENTATION_INDEX.md`](./docs/reference/DOCUMENTATION_INDEX.md)**.

### Track Treadmill (`TrackManager.tsx`)

- 7 active segments max, 10-slot pool (ID % 10 = pool index)
- Generates next segment when camera is within 150 units of the last point
- Each segment is 4 CatmullRom control points (~90–120 units long)
- `MapSystem`'s `getChunkConfig(id)` maps segment IDs to the active map's authored progression (procedural past its end)

**Set-pieces (#681).** What a segment is comes from the map: `setPieceAt` (`systems/map/setPiece.ts`, live: `liveSetPieceAt` / `useSetPiece`). A fall is `type: 'waterfall'`; its neighbours are the approach and splash pool; `effects.cameraShake` on the fall scales their rumble (0.5 = full); a `launchShelf` works on any segment (`systems/map/launchShelf.ts`, on the published segment frame; runner and raft, not the kayak; `legacyFrame` keeps the Meander's pre-#681 box). Gravity is the segment's authored `physics.gravityMultiplier`, else 1. `scripts/check-segment-literals.mjs` fails on `segmentIndex === 14`.

**Level script (the Meander, by its own segment numbers):**

| Segment | Phase | Notes |
|---------|-------|-------|
| 0–12 | The Meander | Gentle river (`canyonSummer`) |
| 13 | Approach | Steepens toward waterfall |
| 14 | The Waterfall | verticalBias -3.0, 400 particles, camera shake |
| 15 | Splash Pool | biome → `canyonAutumn`, width 70, 2 s transition |
| 16–18 | The Pond | Wide, foggy, fewer trees |
| 19+ | Autumn Rapids | High rock density, aggressive meander |

Canonical biome IDs (`BiomeId` in `src/configs/biomes.ts`): `canyonSummer`, `canyonAutumn`,
`slotCanyon`, `glacialMelt`, `glacier`, `delta`, …. Legacy map aliases (`summer`, `creek-summer`, …)
normalize only at load via `normalizeBiomeId`.

### Coordinate System

```
Y (up)
│    Canyon Rim (Y ~+15 rel. to river)
│    Water Level (Y = 0.5)
└──────────────────→ Z (forward / downstream, negative = ahead)
X (left/right)
```

Player spawns at `[0, -6, -10]` (`PLAYER_SPAWN` in `src/constants/game.ts`). The initial river centerline is around Y = -6 to -22 over the first two segments.
The centreline keeps descending (hundreds of metres by a map's set-pieces), so never author or check an
absolute world Y: OOB bounds, `safeZone` and survival waypoints are segment-relative via
`src/systems/map/segmentFrames.ts`.

### Vehicle Swap

The Start menu (or `?vehicle=runner|raft|kayak`) picks the vehicle. The kayak is a Journey unlock: finish `meander_to_waterfall`.

A vehicle is a `VehicleKind`, its own folder (body, `<kind>Rig.ts`, mount) and a row in three tables: `vehicles/registry.ts`, `vehicles/vehicleChunks.ts` (the page's mount) and `vehicles/rigs.ts` (body + rig for a headless run). The page and headless step the same rig in one Rapier world (#682). Read the registry; do not ask "is it the raft?".

### Water Shader (`FlowingWater.tsx`)

Built by `createWaterMaterial` (`src/materials/water/`) as the TSL node material. Two-layer fbm foam, Fresnel highlight, depth gradient, current streaks. Uniforms: `time`, `flowSpeed`, `waterColor`, `deepColor`, `foamColor`, `edgeHighlight`.

### River Surface Graph (`RiverNodeMaterial.ts`)

`copyStandardPropsToRiverMaterial(source, options)` (`src/materials/RiverNodeMaterial.ts`, reached through the `createRiverSurfaceMaterial` host) copies a `MeshStandardMaterial` onto a `MeshStandardNodeMaterial` and adds the river graph: **wetness** (darken surfaces near Y=0.5), **moss** (green on upward slopes), **caustics** (animated light patterns below water), plus triplanar / parallax albedo, cracks and stratification.

---

## Controls

| Input | Action |
|-------|--------|
| W / Space | Jump (runner) |
| A / D | Strafe |
| S | Backward |
| Mouse | Look |
| Right-click | Forward |
| ESC | Release pointer lock (pause). In fullscreen with Keyboard Lock: pause; hold to leave |
| F | Fullscreen (also Options → General → Display); `?debug=1` keeps F for the collider draw |
| Enter | Start / Resume |
| R | Open restart confirmation |
| Arrow keys | Same as WASD (movement alternates, not rebindable) |
| F3 | Movement readout: position, speed, live key/mouse input (`?debug=1` opens it at boot). Shift+F3 / its button records a 10 s trace on `?debug=1` / `?trace=1` |
| Gamepad (standard mapping) | Left stick move · right stick look · A jump · RB sprint · LB brake · X dodge · B swim stroke · LT/RT raft paddles (analog) · Start pause. Menus: d-pad/stick + A/B/Start. Rebind in Options → General |
| Touch (`(pointer: coarse)` or `?input=touch`) | Left half floating stick · right half look-drag · JUMP · pause · raft: L/R paddle buttons. Left-handed layout in Options → Comfort & Devices |
| Kayak (#659) | Q / E (triggers, touch paddle buttons) stroke left / right, W / S both blades, A / D edge; Jump (W / Space, pad A, touch JUMP) snaps the roll when the HUD says so. A missed roll swims, as the raft does |
| Raft overboard (#624) | After a capsize: V / pad B / a paddle (Q, E, triggers, touch paddle buttons) is a swim stroke; Jump (W / Space, pad A, touch JUMP) near the raft climbs aboard (hold, or toggle with the paddle setting), and takes a portage when one is offered |
| `F` `G` `P` `O` `N` | Developer toggles (collider draw, wireframes, snapshots, night) — **`?debug=1` only**; production never binds them |

**First Descent and the coach**: a new profile's Start menu offers the taught reach (`maps/first_descent.json`, `lessons[]`; a boat gets its own beats the first time it is picked). Any run shows a tip the first three times a roll window, a swim, a climb aboard, a portage, a dam-release telegraph or half cold comes up (reset: Options → General). Prompts and the pause menu's Controls page read one binding table (`ui/coach/controlTable.ts`). The screen is kept awake while a run plays.

**Comfort & Devices** (Options page, `useSettingsStore` v2): FOV 70–110, sprint FOV kick, camera shake %, vignette, speed blur / chromatic, reduced motion (`system` follows `prefers-reduced-motion`, which turns shake, FOV kick and speed effects off), left-handed touch, vibration + strength, gamepad dead zone + response curve. Consumers read the live, cached `getComfort()` (`systems/settings/comfortRuntime.ts`) — no re-render, no per-frame allocation.

**Accessibility & Assist** (Options pages, settings store v4, #558 — [`docs/reference/ACCESS.md`](./docs/reference/ACCESS.md)): UI scale 75–200 % (`--ui-scale`; UI CSS is rem, `scripts/px-to-rem.mjs --check`), colour-vision palettes, captions; assists (game speed, non-lethal survival, centreline guide, auto-jump, read the water) and hold / toggle. Every coloured HUD state also has a glyph and a word. Assisted runs key apart (`meander~a3:seed`), carry `assists` in the `.wsghost` and never race unassisted ghosts. The sim reads assists from the store-free `systems/settings/accessRuntime.ts`.

---

## Visual Target

See `concepts/01_kinetic_flume.png` — first-person POV, narrow mossy rock channel, white water rushing. That is the reference for the summer biome. `concepts/03_raft_journey.png` is the scale/mood target for the raft mode on the pond/delta section.

---

## Known Debug Artifacts — Resolved

The following previously-listed debug items have been cleaned up:

1. **`App.tsx` — Green debug overlay** — ✅ Removed. The always-visible "Canvas Ready / Loading Active" panel is gone from production builds.
2. **`RaftVehicle/` — Hotpink debug cube** — ✅ Removed. The pink `[0.3, 0.3, 0.3]` box is no longer present.
3. **`App.tsx` — `antialias`** — ✅ Fixed at context creation by `nodeRendererAntialias()` (`rendering/contextAttributes.ts`), deliberately *not* preset-aware, so a quality change can never remount the Canvas.
4. **`EnhancedSky.tsx` — Stars always rendered** — Stars are gated on time-of-day / biome; still visible at dusk by design.

Legacy top-level `Player` duals were removed; player movement lives under `src/vehicles/`.

---

## What Needs to Happen Before Writing Maps

Maps (authored segment sequences) require a stable visual baseline to test against. Here is the ordered path:

### Step 1 — Debug baseline
Debug artifacts listed above are resolved. If a regression is spotted, fix it before writing maps.

### Step 2 — Terrain visual quality ✅ (mostly; owner sign-off pending)
The floor and wall shade by **segment-relative height**: both builders write a `waterlineHeight`
attribute (floor: height above the row's water surface; wall: its `relY` convention), and the river
surface graph reads it (`heightAttribute`, option sets in `src/materials/river/surfaceRecipes.ts`). The
river descends hundreds of metres, so the old world-Y waterline only lined up on the first segments.
- **Waterline → rim grade** — ✅ the floor's vertex palette, plus a TSL grade on the wall against per-biome stops
  (`wallWaterlineTint` / `wallRimColor` in `BiomePalette`; strengths in `ROCK_SHADER.GRADE_*`)
- **Triplanar / secondary UV** — ✅ `uv2` + triplanar blend in `RiverNodeMaterial.ts`
- **Moss / lichen** — ✅ the wall's `mossMask` bands, plus a splash-zone band on floor and wall (normal · up × height band × noise, biome `rockMossColor`)
- **World normals** — ✅ fixed: the treadmill mirrors `planeGrid` along Z, so every floor / wall normal pointed down and away;
  both builders now flip the winding (`flipTriangleWinding`), and `geometryBuilders.test.ts` pins up / inward normals
- **Wet band** — ✅ darker, glossier (`WET_ROUGHNESS_DROP`) just above the waterline, lifted by the SWE window's stage
  (`components/TrackSegment/hooks/sweStageRise.ts`: wets fast, dries slowly), so a dam release wets the walls

### Step 3 — Water visual quality ✅ (owner sign-off pending)
- **Edge foam** — ✅ denser and clumped (`EDGE_FOAM_DENSITY`, `EDGE_FOAM_CLUMP_*` in `WATER_SHADER`), on the mesh edge and the SWE wet/dry contour alike
- **Camera-height turbulence** — ✅ per vertex in `waterNodeSurface.ts`: amplitude and foam grow with 1 / (camera height above that vertex's surface),
  clamped (`NEAR_TURB_*`), faded with horizontal distance; the `nearSurfaceTurbulence` gain is 0 under reduced motion

**Reference board:** `concepts/concepts.md` maps each biome to a mood frame and a `20_biome_*` pose in
`verification/visual_smoke.mjs` (`pnpm test:visual-smoke:biomes`, opt-in; a pose gates once the owner commits its PNG).

### Step 4 — Post-processing / atmosphere ✅ (mostly)
Shipped in `PostProcessingPipeline.tsx`, but **not** via `@react-three/postprocessing`: the one chain is three's node `RenderPipeline`
(`src/components/postProcessing/nodePostPipeline.ts`, per-frame params in `postFrameParams.ts`). Neither `@react-three/postprocessing` nor the standalone
`postprocessing` package is a dependency — both were dead weight (zero imports) and have been removed,
along with the `vendor-post` `manualChunks` bucket in `vite.config.ts`.
- **Bloom** — ✅ three's `BloomNode`
- **Vignette** — ✅ TSL, in `nodePostPipeline.ts`
- **ChromaticAberration** (subtle, speed-triggered) — ✅ custom TSL radial split
- **God rays** — ✅ TSL march over the scene depth
- **SSAO** — ✅ three's GTAO, gated by `EffectPresence.ssao` (`settingsDerive.ts`) — off on Low/Medium, on at High

### Step 5 — Map-driven TrackManager ✅
`systems/map/MapSystem.ts` + authored JSON in `src/maps/` feed `TrackManager` via `maps/registry.ts`. Change `ACTIVE_MAP_ID` or `?map=glacial` to swap maps without editing TrackManager.

### Step 6 — Author maps
With the above in place:
- A map is a JSON array of segment configs (position override, type, biome, decorations)
- `TrackManager` reads them in sequence then hands off to procedural generation
- Map files live in `src/maps/` (e.g., `meander_to_waterfall.json`)

---

## Performance Targets

| Metric | Target |
|--------|--------|
| FPS | 60 (all biomes) |
| Frame time | < 16.67 ms |
| Memory | < 300 MB post-load |
| Waterfall (400 particles) | ≥ 55 FPS |

---

## Testing

```bash
pnpm test                         # unit tests (Vitest), behaviour only
pnpm test:perf                    # wall-time / heap budgets, retried (*.perf.test.ts)
pnpm test:campaign                # headless runs in Node (SimCore + Rapier + the shipped WASM) pinned to the browser's splits / SWE checksums (*.campaign.test.ts)
pnpm campaign --baselines         # every map × cautious / racer / novice vs verification/campaign-baselines/ (a gameplay PR re-records them with --write, which also refreshes SIM_FINGERPRINT and the cross-arch run record, `--record-route --write`)
pnpm campaign --expedition --seeds 200  # every reach the expedition draws through the validators, the novice down one per seed and depth against the finish floors (#684; CI runs 3 seeds; BALANCE.md, Expedition)
pnpm campaign --verify run.wsrun  # re-simulate a `.wsrun` (#642 A: per-step input log + claim) headless; exit 1 unless verified (docs/reference/RUN_RECORD.md)
pnpm test:league                  # the league service against a real Postgres (`LEAGUE_TEST_DATABASE_URL`): records verified, tampered ones rejected, seasons, limits (#660)
pnpm test:league-smoke            # a league run in Chromium in real time against that service: join, race, outage, ranked, leave (needs a build made with VITE_LEAGUE_URL)
pnpm lint                         # ESLint — CI runs it with --max-warnings 0: no errors, no warnings
pnpm typecheck                    # tsc + repo layout / tracked-junk guards + knip
pnpm typecheck:test               # tsc over test files (tsconfig.test.json)
pnpm test:visual-smoke            # headless WebGL pixel gate (needs `pnpm preview`); includes the 390×844 touch layout (10_touch_layout) and a GPU-loss gate (`?debugGpuLoss=1`: forced WebGL2 context loss, plus a native-WebGPU device loss when a hardware adapter exists — `VISUAL_REQUIRE_WEBGPU=1` fails instead of skipping — must end with a new canvas drawing again)
pnpm test:warmup-report           # boot shader warm-up: programs the first 3 s of a run still compiled (`WARMUP_RUNS` boots, worst-run gate; needs `pnpm preview`)
pnpm test:input-smoke             # scripted keyboard-shaped run reaches segment 3, deterministic, and its `.wsrun` verifies headless to the page's splits + SWE checksums (needs `pnpm preview`); then `:lumber`, the collision route (#657 E): logs hit, a trestle plank broken, verified headless too; then `:raft` and `:kayak`, the delta in each boat, verified headless too, scores included
pnpm test:input-smoke:gamepad     # the same with a gamepad-shaped (analog) script
pnpm test:input-smoke:expedition  # 200 s of a generated river (#684), two forks: the page takes the channels the headless recording took, its record verified (part of test:input-smoke)
pnpm test:input-smoke:lesson      # First Descent from a new profile's offer card, keyboard / gamepad / touch scripts: all lessons done, each device's bindings named, verified headless (part of test:input-smoke)
pnpm test:replay-smoke            # that run and a delta raft run saved as .wsghosts, each ?replay= twice and once with ?waterField=0: identical splits + SWE checksums (needs `pnpm preview`)
pnpm test:director-smoke          # the same ghost exported by Director mode: frame N's splits + SWE checksums = the replay's; a playable 1080p60 MP4 (needs `pnpm preview`)
pnpm test:wgsl                    # WGSL SWE twin vs C++ WASM parity (headless Chromium WebGPU)
pnpm test:particle-compute        # GPU particle kernel + the visual water field's drivers on WebGPU + the WebGL2 node backend vs their CPU references, every particle material drawn (headless Chromium)
pnpm test:temporal-aa             # temporal AA on both backends: motion vectors vs CPU rays, resolved frames vs supersampled ones, ghosts (headless Chromium)
pnpm test:race-smoke              # two Chromium processes over loopback WebRTC: invite, lobby, race, both `.wsrun`s verified headless, gap readouts = the records' difference, rematch, a friend who vanishes (needs a build)
pnpm test:a11y                    # axe-core on every menu screen + clipped-control check at 100–200 % UI scale, and the race HUD over a two-browser race (nothing may lie over it) (needs `pnpm preview`)
pnpm test:bench-smoke             # `?bench=quick`: the benchmark's whole matrix to its report on a software renderer, only the accepted preset saved, back to the menu (needs `pnpm preview`)
pnpm test:offline-smoke           # installable + boots and starts a run with the server gone after one visit (its own preview of build/; needs `pnpm build`)
pnpm test:perf-trace              # scripted meander under ?trace=1: sim-step / segment build / mount p95 vs verification/perf-baselines/, heap + renderer-resource flatness, preset-walk recompiles, the waterfall pose; and the Workshop's live preview (edit → flood line ≤ 1 s); PERF_TRACE_MAPS=<map>|all|workshop|expedition to pick (`expedition`: twenty minutes, memory and frame cost as at two) (needs `pnpm preview`)
pnpm test:sim-thread              # today's page vs ?simThread=1 (#661 A): input-to-photon latency and thread times, reported; the scripted run on the sim thread must be the pinned one (needs `pnpm preview`)
```

**One timeline** (#559 D, [`docs/reference/TRACE.md`](./docs/reference/TRACE.md)): `?trace=1` records from boot, and on `?debug=1` F3 → **Record 10 s trace** (Shift+F3) downloads `watershed-<build>.trace.json` for ui.perfetto.dev. It covers main-thread frame phases, every SimSystem, the post passes, segment mounts, and the sim worker aligned to one clock, plus GPU and heap counters. Instrument with `traceName` / `traceStart` / `traceEnd` from `src/debug/trace/traceProbe.ts`. Intern the name at module scope; when not recording, a probe is a null check.

**Sim time.** Gameplay under `src/systems`, `src/vehicles`, `src/physics`, `src/sim` and `src/components/Obstacles` runs on the frame delta / R3F clock, never the wall clock — ESLint bans `setTimeout`, `setInterval`, `requestAnimationFrame`, `performance.now` and `Date.now` there (allowlist with reasons in `eslint.config.js`; metadata stamps and telemetry use `src/utils/wallClock.ts`). That is what keeps the input / replay smokes identical under load. A per-frame hook that touches the sim takes a named priority from `src/constants/framePriority.ts` (#660): mount order differs between a map, a player river and a headless run.

Manual checklist before every commit:
- [ ] Player spawns without falling through geometry
- [ ] WASD + mouse look functional after pointer lock
- [ ] Track generates as player moves toward negative Z
- [ ] Rock031 PBR textures visible (not gray fallback)
- [ ] No console errors
- [ ] Debug panel / wireframes are NOT visible

---

## Deployment

```bash
python3 build_and_patch.py    # pnpm build:full → build/, then invokes deploy.py
python3 deploy.py             # zips build/ and uploads to storage.noahcohn.com (Contabo)
pnpm verify:deploy            # after an upload: both live URLs decode as UTF-8 build/index.html + headless render; the manifest, sw.js and every precached file as built, and a real SW install scoped to the directory
```

`public/.htaccess` (copied into `build/`) owns the directory: `DirectoryIndex index.html`, a UTF-8 charset,
and no COOP/COEP (the web build is single-threaded). `sw.js` and `manifest.webmanifest` keep their names
across deploys, so they revalidate like `index.html`. See [`docs/reference/DEPLOY_AUDIT.md`](./docs/reference/DEPLOY_AUDIT.md)
and [`docs/reference/OFFLINE.md`](./docs/reference/OFFLINE.md).
The league service is its own deploy (`server/Dockerfile`), before the site's on a sim change.

---

## Biome Roadmap (per `docs/reference/plan.md`)

1. **Glacial Melt** (Source) — ice blue, narrow tube, ultra-fast, slush water
2. **Lumber Flume** (Forest) — mossy wood, breakable planks, gap jumps
3. **Hydro-Dam** (Industrial) — concrete, vortex drain mechanic
4. **Slot Canyon** (Current) — red rock, wall riding, summer → autumn
5. **Delta** (End) — wide, calm, sunset raft mode

---

## Key File Quick Reference

| File | What to touch |
|------|--------------|
| `src/Experience.tsx` | Scene providers, InnerExperience mount |
| `src/experience/InnerExperience.tsx` | Track, vehicle, lighting, post-processing |
| `src/components/TrackManager.tsx` | Segment pool, map-driven generation |
| `src/components/TrackSegment/` | Canyon geometry, decoration placement |
| `src/components/FlowingWater.tsx` | Water shader uniforms |
| `src/materials/water/createWaterMaterial.ts` | Water material host (TSL node material) |
| `src/materials/nodeMaterials.ts` | `loadNodeMaterials()` (awaited by the renderer factory) and `requireNodeMaterials()`, which every material host calls and which throws if the load has not resolved; a TSL build error propagates, there is no fallback |
| `src/rendering/createRenderer.ts` | `createGameRenderer`: native WebGPU → `WebGPURenderer` on WebGL2 → `RendererUnavailableError` (no `WebGLRenderer` rung); `surface: 'tool'` (the Workshop's Canvas) leaves diagnostics and the session GPU device alone |
| `src/rendering/rendererApi.ts` | WebGPU auto: adapter probe (timeout, fallback-adapter reject), crash-guard / capture rules, reversed-Z on native WebGPU (#609) |
| `src/rendering/deriveRendererContextOptions.ts` | Quality → DPR/shadows (live half); Canvas remount key |
| `src/rendering/renderScale.ts` | Adaptive render-scale valve (0.5–1.0 × `dprMax`), frame-time driven |
| `src/rendering/probeGraphicsCapability.ts` | Boot graphics negotiation — tier + frozen context envelope |
| `src/rendering/bootCrashGuard.ts` | Record of how the previous boot failed (`no-frame` / `context-lost` / `device-lost` / `renderer-throw`); any record keeps `auto` on WebGL2 |
| `src/rendering/RendererQualitySync.tsx` | Live quality apply (no Canvas remount) |
| `src/rendering/gpuChores/` | HUD hist/reduce/downsample (#369); SWE stays domain |
| `emscripten/routing.cpp` / `src/systems/water/riverRouter.ts` | Channel routing (C++) and its runtime clock; routed stage drives the SWE window's upstream edge (ABI 10); weather over a reach joins it as lateral inflow (ABI 14) |
| `src/systems/water/sweBackend.ts` / `sweSim.ts` | SWE solver per session: C++ WASM in the sim worker (`src/sim/`, #455; `?simWorker=0` → main thread), or, opt-in with `?swe=wgsl`, `swe.wgsl` (`WgslSweSim.ts`) on native WebGPU (#435) — the renderer backend never picks the gameplay solver (#594 D.2b) |
| `src/terrain/terrainTile.ts` | Canyon floor / tube fold / wall shell as planes; the canyon and hull builders read the tile on both threads (#487; the C++ twin was retired at ABI 16 — WASM.md, Terrain tiles) |
| `src/terrain/segmentMeshBuild.ts` | Canyon / collision / wall / water meshes as typed arrays; the sim worker builds treadmill appends with it (`BUILD_TILE`), `pnpm profile:spawn` measures mounts (#487 B) |
| `src/terrain/placement.ts` | All 31 prop categories as a pure function of (tile, frame, layout spec, seed): `sampleTile` heights in the tile datum, seed per map + segment, `snap: false` keeps an authored set-piece's legacy height (#487 D). The entry and the per-row step order; the buffer format + reader (`placement/format.ts`), writer, and one file per category family (rocks, vegetation, atmosphere, fauna, glacial, authored) live in `src/terrain/placement/` (#559 C) |
| `src/physics/levelWorld/planBuilder.ts` / `LevelPhysicsWorld.ts` | What is solid in a segment, and the one class that puts it in a Rapier world. A new obstacle is one plan record kind + one draw in `components/LevelBodies.tsx`; bump `PLAN_VERSION` when a record's meaning changes (it is in `SIM_FINGERPRINT`) |
| `src/rendering/instancing/InstancePools.tsx` / `instancePool.ts` | Decoration pools (#595 B): one InstancedMesh per kind × variant for every mounted segment (`<PooledInstances>`; `InstancePoolHost` in `TrackManager`), blocks in camera order, CPU prefix cull per camera to the fog's far end. `main/renderer draw calls` in `pnpm test:perf-trace` gates it |
| `src/rendering/sceneLightPool.tsx` | Fixed scene light count — segment content borrows pooled lights so a mount never recompiles every lit program (#487 B) |
| `src/utils/lazyModule.ts` / `lazyComponent.ts` | Entry-chunk budget tools: a dynamic import with a sync `get()`, and `React.lazy` + `preload()`; `build-budget.json` gates entry and boot JS |
| `src/assets/AssetRegistry.ts` / `scripts/build-assets.mjs` | Authored meshes: prop id → pack, primitive fallback until it lands; sources in `assets/src/`, output in `public/packs/` (`docs/reference/ASSET_PACKS.md`) |
| `src/rendering/compute/particleCompute.ts` | GPU particle field (#595 A): one TSL compute kernel; bursts / ring slots / the CPU reference the parity tests check against in `particleBursts.ts`, each host's fields + burst shapes in `particleRecipes.ts` (lazy, node-material cache), gate in `particleComputeGate.ts` (compute-capable node renderer + loaded modules; the CPU / WASM particle path and `?particles=cpu` are gone) |
| `src/rendering/compute/waterField.ts` / `waterFieldCore.ts` | Visual water field (#595 C): a fine (h, foam, spray) window stepped once per SWE frame (compute on native WebGPU, fragment ping-pong on WebGL2; 512² High / Ultra native, 256² Medium and WebGL2, off on Low, `?waterField=0`), its CPU reference, budget and window. Host `components/VisualWaterField.tsx` (lazy) publishes `waterFieldSnapshot.ts` for the water material and gates wall spray on it. Render-only: sim layers may not import it (dependency guard), and the replay smoke replays with it off (RENDERER.md, *Visual water field*) |
| `emscripten/river_voice.cpp` / `src/systems/audio/riverVoice/` | River voice (#613): the DSP core (own `voice_abi.def`, standalone wasm, no imports, fixed heap), the worklet loader, mix + caption duck; `src/sim/riverVoiceFrame.ts` builds the 64-float VoiceFrame on the sim worker (WASM.md, *watershed_voice*) |
| `src/materials/RiverNodeMaterial.ts` | River surface graph: wetness / moss / caustics / triplanar / stratification (`copyStandardPropsToRiverMaterial`) |
| `src/components/EnhancedSky.tsx` | Sky, fog biome transitions via the biome store (`useBiomeStore` / `useBiomeId`) |
| `src/vehicles/RunnerVehicle/` | Movement, camera, jump (default vehicle) |
| `src/vehicles/RaftVehicle/` | Raft buoyancy / paddle |
| `src/vehicles/KayakVehicle/` | `kayakSimSystem.ts` (the step), `kayakWater.ts` (forces on the keel points), `kayakRoll.ts` (capsize / roll machine), `kayakUnstick.ts`, `kayakBoulders.ts` (mid-channel rocks, stamped into the SWE bed by `systems/water/sweObstacles.ts`), `kayakTuning.ts` |
| `src/systems/water/readWater.ts` | "Read the water" (#659 C.3): tongue / eddy line / eddy from the surface field; the HUD chip names it, `materials/water/readWaterNode.ts` tints it |
| `src/components/PostProcessingPipeline.tsx` | Live post-processing stack (the node `RenderPipeline`; `nodePostPipeline.ts`, `aaTierFor` → none / smaa / traa, or msaa4 where history is not allowed) |
| `src/components/postProcessing/temporal/` | Temporal AA + upscaling (#669 A): jitter, the scene pass's `motion` output, the resolve, RCAS. Off under `?screenshot=1` and reduced motion (`?taa=1` / `?taa=0`). An opaque material that animates without moving its object needs `setMotionReactive` (RENDERER.md, *Temporal AA*) |
| `src/systems/map/MapSystem.ts` | Chunk interfaces, JSON maps, spawn calc |
| `src/maps/registry.ts` | Active map switch point |
| `src/maps/levelStore.ts` | The bundled levels as one lazy chunk (#680): App's `bootReady` waits for it; a menu chunk that reads a level loads with `withLevels` (BUILD_HYGIENE.md) |
| `src/systems/map/riverLayout.ts` | A level's river for anything that draws it without running it (Workshop viewport, share card), built by the treadmill's own builder — never lay one out along `waypoints` (#668 D) |
| `src/workshop/Workshop.tsx` / `workshopStore.ts` | River Workshop (player river editor): one lazy chunk (`workshopMaxBytes`), undo/redo store |
| `src/workshop/timeline/RiverTimeline.tsx` / `timelineOps.ts` | Workshop timeline: one column per segment, rows per track, pointer drag + Alt+Arrow reorder; ops remap hazards / hydro events / checkpoints / respawn on move, add, duplicate, delete. `LaunchHourAxis.tsx`: the 24 launch hours, what is live in each (read-only) |
| `src/workshop/schemaForm/` | Inspector fields generated from `level.schema.json` (the precompiled validator exports its schema; `scripts/compile-validators.mjs`), errors mapped per field |
| `src/workshop/verify/verifyRiver.worker.ts` | Verify river: `runReport` (novice) on the edited river in a lazy, non-precached worker — the one page module that imports `sim/headless/` |
| `src/workshop/preview/previewSession.ts` | Live reach preview (#658 B): a scoped run (`withRun`) with SWE, router and hazards, no vehicle; an edit is debounced 250 ms, rebuilds only the tiles whose build key changed and warm-restarts the window. May not import `sim/headless/`. `PERF_TRACE_MAPS=workshop pnpm test:perf-trace` gates edit → flood line at 1 s |
| `server/src/seasons/seasons.ts` / `server/src/verify/dispatcher.ts` | A sim change never re-ranks a board: a new build re-verifies the open boards' best runs and joins the season or closes it (#660 D) |
| `src/systems/expedition/expeditionTables.ts` | Every rule of the endless river: difficulty curve, biomes, beats, channel kinds, hazards, a seed's day, warmth and time. A change is a new `EXPEDITION_VERSION` |
| `src/ui/expedition/` / `src/experience/expedition/ExpeditionStage.tsx` | Expedition's panel, reserves, fork cards, results; the gates (all lazy) |
| `src/systems/journey/stones.ts` / `unlocks.ts` | River Stones per run (splits, hazards survived, no assists, daily streak) and the unlock catalog; the Journey screen is `src/ui/JourneyPanel.tsx` |
| `src/bench/benchPlan.ts` / `benchRun.ts` | The benchmark's poses and timings (a change bumps `BENCH_VERSION`), and the walk over an injected host; `benchStage.ts` is its hands on the live game |
| `src/director/DirectorStage.tsx` / `exportRun.ts` | Director mode: the stage on the R3F frame loop (camera lent for the render, restored bit for bit — `cameraSwap.ts`), the offline 60 Hz export loop; `docs/reference/DIRECTOR.md` |
| `src/race/raceSession.ts` / `raceContract.ts` | Race a friend (#671): the room's state machine, and what two pages have to agree on before a countdown |
| `src/experience/runClock/runClock.ts` | Steps a league or race run in real time on whole fixed steps; anything that reads the machine asks `isFixedClockRun()` (`input/fixedClock.ts`) |
| `src/systems/map/riverShare.ts` | `#river=` share link + `.wsriver` v2 (deflate) envelope; lazy (fflate); optional Verify stamp (kept only when its hash is the river's) and thumbnail |
| `src/systems/persistence/store.ts` | Saved data: one IndexedDB namespace (`STORE_KEYS`), sync reads from the boot snapshot, one-time migration from `localStorage`, fallback to it |
| `src/platform/sw.ts` / `scripts/precache-plan.mjs` | Service worker (Workbox, `injectManifest`) and what it precaches: the boot path + every lazy chunk a default player reaches, not the opt-in GPU backends (`precacheMaxBytes`) |
| `src/style.css` | All UI chrome |
