# WATERSHED Development Plan

## Current Status: Playable campaign on one SWE field (2026-08-27)

Spline treadmill, five authored maps, survival/ghost/forecast, Rapier+WASM worker, and nonlinear SWE (ABI 6+) are on `main`. Canyon bathymetry fills `b`; `sampleSWEFlow` feeds Rapier. The sixth-map gate is **met** (#398): `glacial`, `hydro` and `delta` author 06:00 vs 14:00 `hydroEvents[]` sets that move both the mesh (η / bed) and the Rapier hull sample, pinned by `src/systems/water/hydroContrast.test.ts` against the documented `HYDRO_CONTRAST_MARGINS`. A sixth map is still out of scope for the current board.

Active board: [#396](https://github.com/ford442/Watershed/issues/396) ABI 8, [#397](https://github.com/ford442/Watershed/issues/397) renderer/hygiene, [#398](https://github.com/ford442/Watershed/issues/398) hydroEvents quality, [#400](https://github.com/ford442/Watershed/issues/400) biome set-pieces. Later product: [#399](https://github.com/ford442/Watershed/issues/399) (native WebGPU + WGSL SWE). Closed [#374](https://github.com/ford442/Watershed/issues/374) was the SWE foundation; closed [#388](https://github.com/ford442/Watershed/issues/388) / [#391](https://github.com/ford442/Watershed/issues/391) were the previous board.

### Later picture (#399; succeeded #391)

A player who scouts 06:00 vs a 14:00 dam pulse should see the channel change, feel the hull change, and race a ghost whose splits moved **because the water moved**. Pipeline:

```
Authored maps + hydroEvents[]     → source terms / bed / braids
Forecast + dam-release keyframes  → inflow / stage for that hour
SWE (η, u, w, b)                  → mesh + Rapier (one field)
Ghost codec + launchHour          → you race a river, not a tape
```

Journey topology: `glacial → lumber → meander → hydro → delta`. Native WebGPU opened in #434; the WGSL SWE twin ([#435](https://github.com/ford442/Watershed/issues/435)) steps the field on native-WebGPU boots under `?swe=wgsl`, and C++ WASM everywhere else (the default on every renderer, #594 D.2b) — one backend per session. Optional Tauri/Capacitor or a pthread SWE worker is Phase E (documented follow-up); no Electron, no default-on COOP-COEP.

Historical notes below are still useful; unchecked items that contradict the board above are stale.

---

## Phase 1: Core Engine ✅ Largely complete

### Priority A: Treadmill/Chunking System ✅
- [x] Refactor track into reusable `TrackSegment` component (`TrackSegment/`)
- [x] Create `TrackManager` to orchestrate multiple segments (`TrackManager.tsx`)
- [x] Dynamic segment loading based on player position (`ChunkManager` / treadmill)
- [x] Segment unloading / recycle behind the player
- [x] Object pooling for segments
- [x] Map-driven configs via `MapSystem.ts` + `src/maps/` (procedural fallback remains)

### Priority B: Physics Optimization ✅ done
- [x] Create simplified collision geometry (low-poly walls)
- [x] Separate visual mesh from physics mesh (`buildCanyonGeometry` vs `buildCollisionGeometry`)
- [x] Profile and optimize Rapier physics performance (2026-09-10 — see baseline below)
- [x] Consider convex decomposition vs trimesh (2026-09-10 — **decision: keep trimesh, no action needed**, see below)

Collision mesh notes (`TrackSegment`):
- Visual canyon (`buildCanyonGeometry`) is collider-free; Rapier uses invisible `buildCollisionGeometry` (~1/4 XZ density, shared U-profile, no rock noise / vertex colors).
- Expected triangle reduction per segment ≈ 1/16 of the prior visual trimesh (e.g. ~48 m path: visual ~41×49 verts → collision ~11×13 verts).
- Friction still comes from `biomeProfile.wallFriction` with Flooded/HighFlow overrides; restitution unchanged for slot canyon.

#### Physics profiling baseline + trimesh-vs-decomposition decision (2026-09-10)

Instrumentation added: `src/debug/PhysicsPerfMonitor.tsx` wraps `useBeforePhysicsStep`/`useAfterPhysicsStep`
(from `@react-three/rapier`) directly around the live `<Physics>` world's own `world.step()` call — the
same hook points `@react-three/rapier` uses internally, so this times Rapier's own step cost, not
React/render work sharing the frame. It samples every 60 steps into `src/debug/physicsPerfMetrics.ts`
(module-level store, mirrors the existing `perfMetrics.ts` pattern) and surfaces avg/p95/max step time,
live rigid body/collider counts, and the summed active trimesh triangle count (via
`src/debug/physicsColliderRegistry.ts`, fed by `TrackSegmentCollisionMeshes.tsx`) in a new "Physics step"
section of `DebugPanel`. Press **O** in-game to console-dump the latest snapshot (mirrors the existing
F/G/P debug hotkeys in `App.tsx`).

Baseline capture: `npm run profile:physics` (`verification/physics_profile.mjs`, puppeteer + headless
SwiftShader, same harness as `visual_smoke.mjs`) — committed baseline at
`verification/output/physics-profile/report.json`:

| Case | Avg step | P95 step | Max step | Rigid bodies | Colliders | Active trimesh triangles |
|---|---|---|---|---|---|---|
| Default map, early treadmill window | 0.52 ms | 3.41 ms | 7.48 ms | 84 | 77 | 3,620 |
| Delta map (raft), early treadmill window | 0.27 ms | 0.70 ms | 1.49 ms | 87 | 81 | 3,580 |

Caveat: `window.__watershedScreenshot.teleportToSegment()` (used by `visual_smoke.mjs` for screenshots)
only repositions the vehicle and replays bookkeeping side effects — it does **not** force
`TrackManager`/`ChunkManager` to advance the mounted 7-segment collider pool to that segment index (real
pool advancement only happens via per-frame camera-distance travel in `ChunkManager.update`). So this
baseline reflects the treadmill's steady-state 7-segment active window near map start rather than a
specific late-game biome (waterfall/slot canyon) in isolation. That's an acceptable stand-in for a
go/no-go call here: `TrackManager` always holds ~7 active segments and `CANYON_COLLISION_SUBDIVISION_DIVISOR`
bounds collider triangle count per segment the same way regardless of biome (X density is fixed; Z density
scales only with each segment's ~90–120 unit path length), so total active collider triangle count and
step cost shouldn't vary by more than this same order of magnitude anywhere in the level script. All
numbers were captured under headless software (SwiftShader) rendering, which is much slower than a real
GPU — treat the *relative* cost (step time vs. the 16.67 ms/frame budget) as the signal, not the absolute
numbers as a production performance guarantee.

**Decision: keep the shared low-poly trimesh collider; convex decomposition is not worth it.** Even at
worst-observed (P95 3.41 ms, max 7.48 ms under slow headless software rendering), Rapier's own
`world.step()` consumes a small fraction of the 16.67 ms/60fps frame budget, and the active collider set
is already ~3,600 triangles across the whole 7-segment window (already reduced ~16× from the visual mesh
per the note above). Convex decomposition would add real authoring/build complexity (decomposition
tuning per segment shape, more colliders per RigidBody, extra build-time cost) to shave a cost that isn't
currently a bottleneck. Revisit only if profiling on real hardware during a future performance pass shows
physics step time approaching a meaningful fraction of frame budget (e.g. sustained P95 > ~2–3 ms on
target hardware, not headless SwiftShader).

### Priority C: Water Flow ✅ shipped (TypeScript + optional WASM)
- [x] Apply water forces to player/raft rigid body (`physics/WaterForces.ts`, `WaterForceSystem`, `WaterFlowForces.tsx`)
- [x] Optional Emscripten WASM path (`WatershedWasm` / SWE height field) with TS fallbacks
- [x] gpu-chores HUD helpers (`src/rendering/gpuChores/`; reduce/hist/downsample — not SWE)
- [ ] Flowmap-based displacement / normal reconstruction polish

---

## Phase 2: Gameplay Systems

### Player Mechanics
- [x] Implement momentum-based movement (`RunnerPhysicsStep.ts` downhill momentum reward)
- [x] Add slide/drift mechanics for turns (`MOVEMENT.SLIDE_SPEED_BOOST` in `RunnerPhysicsStep.ts`)
- [x] Create respawn system for out-of-bounds (`checkpointTable.ts` / survival respawn)
- [x] Add velocity-based camera effects (FOV kick — speed-based expansion + waterfall punch, `RunnerPhysicsStep.ts`)

### Track Generation
- [x] Design procedural spline generation algorithm (`THREE.CatmullRomCurve3` segment paths, `TrackManager.tsx`)
- [x] Create biome-specific track variations (`configs/TrackBiomes.ts`, `BiomeId` per segment)
- [x] Implement difficulty progression system (`MapSystem.ts` `difficulty` field, `ReachStreamer.ts`)
- [x] Add obstacle placement system (`components/Obstacles/` — rocks, breakable trestle, pillar VFX)

## Biomes & Journey — Prototype Concepts

Based on the move from a static map to an infinite, procedural system (via `TrackManager` and the `FlowingWater` shader), we can structure the experience as a descending "Journey" from Alpine Source to Valley Delta. Below are four immediate biomes to prototype, with concrete implementation notes tied to the current codebase.

1. The Glacial Melt (The Source)
	 - Vibe: Blinding white/blue, translucent ice, extremely fast, narrow.
	 - Scene: Start in a melting ice cave — walls are semi-transparent blue ice and water is slushy / low friction.
	 - Technical:
		 - Geometry: In `TrackSegment/` produce inward-curving walls (reduce track width and curve wall vertices inward) to form a tube/tunnel.
		 - Shader: Extend `FlowingWater.tsx` to expose `baseColor` and `roughness` variants; use a white/blue base and higher roughness for slush.
		 - Physics: In `TrackManager.tsx` / map JSON bias segment control points to steeper Y drops (e.g., direction.y < -0.8) to create high acceleration sections.

2. The Lumber Flume (Forest / Industrial)
	 - Vibe: Mossy wood, dappled sunlight, claustrophobic U-shaped flume.
	 - Scene: Wooden aqueducts that can break, launching the player.
	 - Exciting Interaction — The Jump:
		 - Code: Generate a "Gap" segment in `TrackManager.tsx` / map config (break continuity in spline or emit an air segment with no floor physics). Optionally spawn an invisible collider in the air for bounce or let gravity handle the fall.
		 - Props: Add wooden plank meshes and breakable colliders (simple kinematic rigid bodies).

3. The Hydro-Dam (Obstacle Course)
	 - Vibe: Concrete, rusty metal, calm pool then a violent overflow drain.
	 - Scene: A hydro pool with a vortex that sucks the player into an overflow pipe.
	 - Watery Interaction — The Vortex:
		 - Physics: Add a `CylinderCollider` sensor (Rapier) at pool center and apply centripetal impulses to player rigid body when inside.
		 - Shader: Update `FlowingWater.tsx` to accept a `center` uniform and apply a UV swirl around that center for visual feedback.

4. The Slot Canyon (Tech Demo)
	 - Vibe: Red rock, sharp shadows, extreme vertical walls.
	 - Scene: Narrow channel just big enough for the player; tall walls allow for risky wall-riding.
	 - Mechanic — Wall Riding:
		 - Physics/Materials: Increase friction on wall materials via `biomeProfile.wallFriction` / `TrackSegment` so players can ride walls during high-G turns.
		 - Design: Tune spline curvature and wall profiles to create bankable turns.

Summary: New Mechanics to Prototype
- Waterfalls: Segment where a spline goes nearly vertical — create a special segment type and ensure physics/colliders handle vertical drops.
- Obstacles: Place rocks/logs at `t` positions along splines (use `riverPath.getPoint(t)` during segment generation).
- Currents: Invisible trigger volumes that apply `rb.applyImpulse()` or `rb.addForce()` to push or pull players.

These changes leverage the existing spline-based generation and shader systems to tell a coherent environmental story from source to delta. Prioritize small, testable prototypes for each biome and iterate after playtesting.

## Flow Forecast (Environmental Simulation & Risk)

Introduce a `FlowForecast` tool that predicts how the channel will change hour-by-hour based on temperature, snowpack, and upstream dam releases. This is also a gameplay tool: players must scout portage routes and cache gear on high ground before the water rises. The primary tension is environmental change — e.g., returning to find your planned path now a Class V rapid where a bridge stood yesterday.

Implementation notes:
- Inputs: temperature, snowpack index, dam release schedule (prototype with simplified numeric model or CSV schedule).
- Simulation: discrete hourly steps that map inputs to a `flowRate` value which in turn adjusts segment parameters (width, slope), obstacle density, and difficulty rating.
- Track Effects: `TrackManager` flags segments as `Normal | HighFlow | Flooded | WashedOut`. When state changes occur, swap meshes/colliders, spawn rapids, or disable bridges.
- Portage Mechanics: generate `portageRoute` waypoints and `cache` spawn points on high ground; allow player to pre-place caches (items persist) and mark planned routes; failure to portage yields loss/respawn or environmental penalties.
- UI: add a preview tool for the next 24 hours with predicted hazards and alerts; optional player-facing map overlay for portage scouting.
- Data & Authoring: support both procedural forecasts and authored schedules for set-pieces (dam releases, storm windows).

### Status (v1)

- [x] Pure forecast → state mapping (`src/systems/map/flowForecast.ts`) with unit tests
- [x] ChunkManager + ReachNormalizer share `applyForecastToSegmentParams` (width / flowSpeed / rockDensity / particleCount / washedOutGap)
- [x] Forecast HUD: next-N segment risk strip + dam-release countdown
- [x] Survive elevated-flow segments for score bonus (`awardFloodSurviveBonus`)
- [x] v2 leftovers: spatial portage/cache waypoints are **authored** in `survivalMetadata.ts` (not generated from a 24h forecast mesh). Flooded/WashedOut hours offset those authored points toward high ground (`forecastCachePlacement.ts`). Do not invent a second hazard system.

Prototype Todo: ~~Implement a minimal `FlowForecast` simulation…~~ → v1 complete; cache *generation* from a forecast mesh stays deferred.

---

## Phase 3: Polish & Content

### Visual Effects
- [x] Implement water spray particles (RaftVehicle shed particles, wake VFX)
- [x] Add motion blur for speed sensation (FOV increase + speed-dependent camera dynamics)
- [x] Create environmental fog/atmosphere (canyon mist, volumetric god rays)
- [x] Design lighting for canyon ambiance (slot canyon god rays, sun shafts)
- [x] Canyon wall material with triplanar mapping and geological layering

### Movement & Controls (Q2 Epic #178 ✅)
- [x] Paddle input & thrust system with impulse-based steering
- [x] Drift mechanics (driftFlowScale, driftTorqueScale, lateralRetention)
- [x] Wall riding / wall boost in canyon sections
- [x] Dynamic camera: velocity lag, lean into turns, speed-dependent FOV
- [x] Collision response: elastic bounce, spin, temporary stun
- [x] Bank angle detection via raycasting for canyon wall assist

### Canyon Content (Q2 Epic #178 ✅)
- [x] Slot Canyon biome (segments 20–22) with photorealistic walls
- [x] Rock debris with physics colliders (instanced boulders)
- [x] God ray light shafts from narrow opening above
- [x] Enhanced mist/spray particles localized to canyon
- [x] Floating debris (physics-enabled driftwood)

### Audio
- [x] Rushing water ambiance (segment-aware via useSegmentAudio)
- [x] Speed-based wind sounds (`systems/audio/speedWind.ts` + `SpeedWindAudio`)
- [x] Collision/impact effects
- [x] Distinct foley payloads — 23 unique synthesized files replace the 6 sine stubs (`public/sounds/README.md`)
- [x] Speed-wind + close gurgle on an AudioWorklet (`systems/audio/speedWindDsp.ts`), buffer loop fallback
- [x] Canyon acoustics from biome wall tightness — early-reflection send on the rapids stem (`systems/audio/canyonAcoustics.ts`)
- [x] The river's voice from the SWE field (#613): C++ granular / modal water synth in its own wasm on an AudioWorklet, fed by the sim worker (`systems/audio/riverVoice/`, WASM.md)
- [x] SFX preload deferred to the first gesture (`systems/audio/audioUnlock.ts`) — no decode during boot

---

## Technical Debt & Notes

### Known Issues
- Trimesh colliders are expensive for long tracks (mitigated by chunking + simplified collision mesh)
- TSL is the only material path (#609): every material is a `NodeMaterial` on `WebGPURenderer` (native WebGPU on a hardware adapter, its WebGL2 backend otherwise), and the GLSL path is deleted. The TSL remainder (#387) targeted a stepped Three.js upgrade (r168 → r178 → r185): r171 is the production WebGPU path (`three/webgpu` + `three/tsl` import contract, `WebGPURenderer` + `NodeMaterial`); r183 renames `PostProcessing` to `RenderPipeline` (same API). Pin version numbers (e.g. r171, r183) when documenting TSL milestones — do not write "a future Three bump".

### Architecture Decisions
- **Spline-Based Tracks**: Chosen over heightmaps for explicit "beat" design
- **Segment System + MapSystem**: Authored maps with procedural fallback
- **React Three Fiber**: Declarative 3D scene management
- **Vehicles own the player**: `RunnerVehicle` / `RaftVehicle` (no top-level `Player` component)

---

## File Structure Overview

```
src/
├── Experience.tsx                 # LOD / Biome / SunPosition providers
├── experience/
│   ├── InnerExperience.tsx        # Track, vehicle, post-FX
│   └── WaterStack.tsx             # Splash + WaterForceSystem + reflection
├── components/
│   ├── TrackManager.tsx           # Segment orchestration (MapSystem)
│   ├── TrackSegment/              # Canyon chunk + decorations
│   ├── FlowingWater.tsx
│   └── PostProcessingPipeline.tsx
├── vehicles/RunnerVehicle/ + RaftVehicle/
├── systems/MapSystem.ts + …
├── App.tsx
└── index.tsx
```
