# Swarm state — atomic deploy + build identity (#416)

## #556 C — 2026-11-19 — green, PR open

**Objective:** headless pilots that drive the runner through a whole map with no browser (#556 C, runner only): `Pilot` / `centreline` / `ghost` / `runUntil`, the page's static obstacle colliders behind an option, and campaign tests that prove maps finishable.

### The segment-18 wipeout (B.2's open question), investigated first
Hold-forward never touches the canyon. The scripted meander runs on `x = 0.0` for the whole 84 s while the centreline wanders to `x = +529` by segment 18; the runner is in the air from the first second, falling at a constant **−8.1 m/s** (the browser's trace has the same fall: y −6.2 → −190.5 over 1360 frames, positions bit-exact), 130–260 m above a floor that drops faster than that. It never collides with anything, which is why only the first 24 s are pinned and why segments simply count by z.
- **Why −8.1 m/s:** VehicleTuner's `inWater` is `pos.y < WATER_LEVEL + threshold` on the *absolute* y (0.5), so a runner anywhere below the spawn is "in water": damping lerps to `linearDampingWater` (2.2) and terminal velocity under gravity −20 is ~9. A page quirk (same family as CLAUDE.md's "never check an absolute world Y"), reproduced because the pin needs it.
- **Why the wipeout at 84 s:** `lifecycleFrame`'s OOB check. At frame 5023 the runner crosses z −1598 into segment 19; that segment's ceiling is `max(pathYMax19, pathYMax18) + POSITION_SANE.yMax` = −951 + 250 = **−701** and the runner is at −698 (it had been under the 250 m ceiling of segments 15–18, which are higher up their own slopes). `isWipeout` flips, the body is respawned at segment 15's checkpoint `(352.8, −768, −1375)`. Cause: `above-envelope`. Not a collider, not the treadmill.
- Consequence for a pilot: it has to stay near the floor, i.e. steer on the centreline *and* not out-run its own fall. A pilot at run speed does the same thing hold-forward does: it clears segments 0–28 airborne and dies above segment 30's ceiling after the second waterfall (segment 29). `airSpeed` (below) is the fix.

### What it takes to finish (measured)
- **Launch hour.** The default (6) floods segments 0..6 and **washes out 7..12** (`openFloor`: no collider, a 600 m gap): not finishable on foot by any pilot (the first pilot run fell through segment 7). The tests run a clear day at launch hour 18, `temperature 0`, `snowpackIndex 0.3` (`Normal` throughout).
- **Steering is the yaw.** Runner movement is camera-relative and the hub's axes are digital (`> AXIS_PRESSED`), so the pilot holds `moveY = 1` and sets the camera yaw toward the aim point through `look()`.
- **Line.** Without the in-air rule a 14 m lookahead reaches segment 29 and dies above segment 30's ceiling (above). With the rule (`airSpeed 5`) and 14 m the pilot cuts the bend at the segment 18/19 seam, wedges on the bank (speed 0.4 m/s for 4 minutes, a jump tap then drops it through the seam: below-envelope); a 9 m lookahead with a faster in-air line finishes. Defaults are `lookahead 9`, `airSpeed 8`, `airLookahead 8`, `dropAbove 4`, sprint latch 0.5 / 0.08, `stuckFrames 45` → JUMP taps. Sweep on meander (clear day): lookahead 6 → finished 21660 frames, 6 + airSpeed 8 → 20460, 9 + airSpeed 8 → **20340**, 9 + airSpeed 5 → wipeout (below-envelope, seg 17).

### Files changed
| File | Change |
|---|---|
| `src/sim/headless/pilots/pilot.ts` | new: `PilotView` / `PilotCommand` / `PilotPolicy`, `createPilot` (an `InputSource` id `scripted` + `look()`), `yawToward` |
| `src/sim/headless/pilots/centreline.ts` | new: pure pursuit on the `FRAME_SAMPLES` polyline keyed `frame.index * 32 + j` (survives treadmill recycling), stamina-latched sprint, airborne line, stuck jump |
| `src/sim/headless/pilots/ghost.ts` | new: `ghostPilot(file)` = `replayPlanFromFile` + `scriptedHeadlessInput` (returns the plan too: the run must be created from it) |
| `src/sim/headless/pilots/runUntil.ts` | new: 60-frame batches; stops on `run.finish` / wipeout / `until` / `maxFrames`; the wipeout is observed at the frame it flips (store subscription), with position, envelope and cause |
| `src/sim/headless/pilots/pilots.campaign.test.ts` | new: ghost = B pin; centreline finishes meander (colliders off / on), hydro, delta; glacial, lumber `it.todo` with reasons; colliders default off |
| `src/sim/headless/segmentWorld.ts`, `createHeadlessRun.ts` | `ObstacleWorld` + `HeadlessRunOptions.obstacleColliders` (default off), `run.obstacles` |
| `scripts/strict-buffers.json` | + the four pilot files |
| `docs/reference/TESTING.md`, `SYSTEMS.md` | pilots, the obstacle option, what is still not mounted |

### Deviation from the brief: which colliders
The brief says to mount placement colliders (rocks, pillars, trestle) from `buildSegmentPlacements`. On the page those do not exist: TrackManager renders every `TrackSegment` with `usePooledStaticObstacles`, so `Rock` gets `transforms={[]}` for `placement.rocks` (the crumbling pillars are rocks with `crumbling`, so they go too). The rocks and logs a runner hits are the 16-slot `ObstaclePool` (`PooledObstacles.tsx`: one fixed body + cuboid per slot, friction 0.9 / 0.65, restitution 0.05). `ObstacleWorld` mounts that, with the page's own pool class. Mounting `buildSegmentPlacements` rocks would add colliders the page does not have, so a headless pilot would be tested against a harder world than a player. Pillars and the lumber trestle are **not** mounted (lumber is not finished anyway, below).

### Maps (clear day, launch hour 18, `centrelinePilot` defaults, colliders on and off give the same numbers)
| Map | Result |
|---|---|
| meander | **finished**, segment 38, 20340 frames (340 sim s) |
| hydro | **finished**, segment 15, 6780 frames |
| delta | **finished**, segment 21, 12900 frames |
| glacial | wipeout, frame 3904, segment 10, `above-envelope`: y −462 vs the authored ceiling −476 (`safeZone.yMax` 150 on segments 3–11): the airborne lag, narrower margin than the meander's 250 |
| lumber | wipeout, frame 22189, segment 37, `below-envelope`: 80 m under the segment's lowest centreline point; not investigated (the open-floor waterfall at segment 10 is crossed) |

The colliders-on meander is **identical** to colliders-off (20340 frames, finish step 20337): the pilot stays on the centreline and the pool puts rocks 1–5 m off the bank line; nothing is touched. That is a result, not a test of the colliders: `obstacleColliders` is only checked to mount (15 bodies at the start).

### Checks
| Check | Result |
|---|---|
| typecheck (guards + knip) / typecheck:test / lint `--max-warnings 0` | green |
| `pnpm test` | 2395 passed, 35 skipped |
| `pnpm test:campaign` | 16 passed + 2 todo (~16 s); the B pin (`headless.campaign.test.ts`, 5 tests) `===`, untouched |
| `pnpm build` + `check-build-manifest --chunks --budget` | see the PR (no app file changed; `src/sim/headless/` is not reachable from the entry) |

### Not done / BLOCKED
- **glacial, lumber** not finished (above). The centreline pilot has no gap logic (`openFloor` / `launchShelf` via `SegmentFrame.gapT`: it never needs to jump on the three finished maps) and no speed model for a `safeZone` tighter than the default.
- **`riskyLine`** (wall-ride, vortex, `openFloor` tags) — not started; needs the placement-style colliders the page does not have, so it waits on what D / #553 want to measure.
- **Raft pilot** — raft step still a `useFrame` (owner decision on VehicleTuner).
- Crumbling pillars and the lumber trestle colliders.
- The meander's default day (launch hour 6) has no finishing line for a pilot: 7..12 are open floor. Whether the page intends a 600 m gap on the default forecast is a design question for #553, not for this harness.

### Next
D: `RunReport` reads what is there: `RunResult` (splits, wipeout with cause), `SplitRecorder` checksums, `ctx.game` / `getActiveSurvivalState()` per step (stamina, wetness, chill), `getRecordedHazardLog`, `run.water.lastFlow`; its header carries the page quirks (`spareSlotsDropBedZero`) and the launch hour / conditions the run used (the finish depends on them).

---

## #556 B.3 — 2026-11-12 — green, PR open

**Objective:** the `campaign` vitest project + `pnpm test:campaign` (landed with B.1: the tests need it to run at all) and its own CI job, the docs, and the save-state for what comes next.

### Files changed
| File | Change |
|---|---|
| `.github/workflows/build.yml` | job `Headless campaign`: checkout, pnpm, Node 22, `pnpm install --frozen-lockfile`, `pnpm test:campaign` (10 min cap; ~6 s of tests). No browser, no emsdk, no build |
| `docs/reference/TESTING.md` | "Headless campaign" section: what it is, how the page's side is recorded, what it does not do |
| `CLAUDE.md` | `pnpm test:campaign` in Quick Start and Testing; `src/sim/headless/` in the directory map |
| `SYSTEMS.md` | (B.2) the harness paragraph |

### Checks (final tree)
typecheck (guards + knip), typecheck:test, lint `--max-warnings 0`, `pnpm test`, `pnpm test:perf`, `pnpm test:campaign` green; the build's file list and every chunk size equal B.1's (76 entries; hashes differ build to build by design), and the three browser smokes were re-run on the final build: input and gamepad splits 11400 / 15400 / 19500 / 23500 ms with all 38 per-second pose lines equal to base's, replay checksums `9a1952b8 36bb12c6 6280ddeb a4da233b` for the recording and both replays.

### Not done / BLOCKED
- **A.2 for the raft** (the brief's RAFT RULE): the raft step stays a `useFrame`; the harness is runner-only.
- **Phases C–E.** The harness runs a whole map (84 sim seconds of the meander in 4.4 s wall) but only the first 24 s are pinned to anything (the browser stops there).
- **Components untouched** (off limits), so three things stay as copies in the harness and one stays a bug: TrackSegment's prop derivation (`segmentWorld.ts`), WaterForceSystem's / SplashSystem's frame (`headlessWater.ts`), VehicleTuner's frame (`vehicleTunerFrame.ts`); and the spare-slot bed bug (B.2, item 3). Suggested follow-ups, each small: (1) `TrackManager` renders spare slots with `active={false}` and no `segmentId`; `TrackSegment` / `useGeometries` should skip the bathymetry effect when `!active` (fixes the bug; the pin then fails: flip `pageQuirks.spareSlotsDropBedZero`, re-record); (2) move the three component bodies into plain modules the components call and the harness imports; (3) #554 A.2: VehicleTuner as a SimSystem, then delete `vehicleTunerFrame.ts`.
- `CLOSURE_ALLOW` in `scripts/check-dependency-direction.mjs` still lists `InputHub -> zustand` (the ghost recorder reads the hub's latch); the issue's "ghost recorder gets the frame through ctx" is C's.
- 13 files under `src/vehicles`, `src/systems`, `src/sim` still mention `useGameStore` (list in the A.1 section): none is in the guard's runtime closure from the SimCore entries, and the harness binds the same store they read.

### Next — Phase C plan (pilots), not started
1. `src/sim/headless/pilots/pilot.ts`: a pilot is a `HeadlessInput` (`{ source: InputSource, look() }`, what `stepHeadless` already takes) built over a `HeadlessRun`: it reads `run.body`, `getSegmentFrames()` (`systems/map/segmentFrames.ts`) and the store, and writes `moveX` / `moveY` / buttons per `poll`, plus the camera yaw through `look()` (the runner's movement is camera-relative; the script's `headingYaw` is the hook).
2. `centreline`: pure pursuit on a lookahead point of the current segment frame's sampled centreline (`FRAME_SAMPLES` = 32 per segment) at a target speed (sprint on `RB` / stamina). `riskyLine`: the same on wall-ride, vortex and `openFloor` tags — needs placement colliders (below). `ghost`: `scriptedHeadlessInput(replayPlanFromFile(file).script)`, which is `replay.ts`'s conversion already.
3. `runUntil(run, pilot, { maxFrames, until })` in 60-frame batches, stopping on `run.finish` or `isWipeout`. A run with the script alone ends in a wipeout in segment 18 (B.2): that is the first thing a centreline pilot must fix, and the first acceptance test (every map finishable).
4. Pilots that touch things need them mounted: `terrain/placement.ts` already builds each segment's props as one buffer (`buildSegmentPlacements`); mount the colliders of the categories that have one (rocks, pillars, trestle) in `segmentWorld.ts`, behind an option so the B pin (which touches none) is unchanged.
5. The raft pilot needs the raft step on SimCore first (A follow-up).
6. D's `RunReport` reads what is already there: splits + checksums (`SplitRecorder`), stamina / wetness / chill per step (`ctx.game` and `getActiveSurvivalState()`), the hazard log (`getRecordedHazardLog`), flow at the vehicle (`run.water.lastFlow`). Its header must carry the page quirks the run used.

---

## #556 B.2 — 2026-11-12 — green, committed

**Objective:** `stepHeadless(run, frames, input)` = `stepScripted`'s frame without R3F, and the pin that makes a headless run the page's run (#556 B.2).

### The frame (`src/sim/headless/stepHeadless.ts`)
−100 hub tick + the script's camera look · −90 `sampleSimContext` + one fixed `simCore` step (scripted mode) · priority 0 in the page's mount order: the runner's camera follow, the water (`sweHostFrame` + forces, then the splash disturbances), VehicleTuner's frame, `ChunkManager.update` on the followed camera, the lifecycle's HUD mirror and OOB check. R3F's clock is reproduced: timestamp `simTimeSec + 1e-6`, delta = consecutive timestamps, `elapsedTime` = timestamp (the SWE step's dt and the force turbulence read them). `commitEvery` (default 1) says when React would have committed treadmill mounts / erosion remeshes; the browser smokes step 60 frames per task, so they commit every 60.

### The pin (`headless.campaign.test.ts`, 5 tests, ~4 s) — `===`, no tolerance
- **The committed ghost** (`verification/fixtures/headless/meander_run.wsghost`, what `pnpm test:replay-smoke` records) replayed headless through `replayPlanFromFile`: splits seg 0..3 at 11400 / 15400 / 19500 / 23500 ms and SWE checksums `9a1952b8 36bb12c6 6280ddeb a4da233b` = the smoke's.
- **The scripted meander frame by frame** against `verification/fixtures/headless/meander_trace.json` (recorded by the new `verification/headless_trace.mjs`, 150 rows, every 10th frame to 1500): the runner's position, speed, segment, and the water's flow at it (window origin, sampled speed, stage), then splits and checksums. While building the harness the first 700 frames were also compared every frame: positions bit-exact, flow identical.
- The **600-frame mark** is the 10 s row of that trace. The brief asked for "a 600-frame headless run reproduces the browser replay's SWE checksums and splits exactly"; no split lands inside 600 frames (the first, segment 0, is at 11.4 s = frame 684: the runner starts in the lead-in at segment −3 and the first `segment-enter` is segment 0), so the splits and checksums are pinned over the whole 24 s run and the 600-frame mark by pose + flow.
- Same numbers with `commitEvery` 1 and 60; a second run in the same process reads the same numbers; and what the run reads without the page quirk below.

### What it took to match (things the page does that are not in the files the brief named)
1. **`VehicleTuner` shapes the runner.** TrackManager mounts it with `raftRef={vehicleRef}`, so on the page the runner's water damping lerps to `linearDampingWater` (2.2), a wall ray applies friction, a speed cap clamps — every frame, from a component, outside SimCore. Without it the runner is at 32 m/s at t=1 s instead of 22 (`vehicleTunerFrame.ts` is a copy; #554 A.2's decision should be: register it as a SimSystem, then delete the copy).
2. **The forecast is baked into the pool.** The 24 h forecast from the launch hour floods segments 0..6 at hour 6 (`typeOverride: 'pond'`, wider water, a pond floor box under each): the harness builds the treadmill with it, as TrackManager does.
3. **A page bug: no SWE bed under segment 0.** The pool renders 10 `TrackSegment` slots for 7 live segments; the 3 spare ones get no `segmentId`, TrackSegment defaults it to 0, and their `useGeometries` effect (no meshes → no bed) runs `unregisterSegmentBathymetry(0)`. Segment 0's hull still collides, but the SWE sees no floor there, on a fresh pool, in every run. Found because the headless checksums matched at segments 2 and 3 and not at 0 and 1; flow at the runner matched for 679 frames and diverged exactly where segment 0 starts; omitting only segment 0's bed reproduced all four checksums. Reproduced on purpose (`pageQuirks.spareSlotsDropBedZero`, default on); the test shows the run without it (`65fcb57e 118b1329 6280ddeb a4da233b`). Fix is in `components/` (off limits here): pass a segment id only for live slots, or skip the effect when `active` is false. The pin fails the day the page is fixed; flip the quirk's default, re-record (`verification/headless_trace.mjs`, `pnpm test:replay-smoke`).
4. The SWE disturbance order matters (splash after the water frame, as mounted); the first R3F delta is `dt + 1e-6`; the segment-flow module default is 1 on a first run (`resetRunSession` only runs on a restart).

### Files changed
| File | Change |
|---|---|
| `src/sim/headless/stepHeadless.ts`, `headless.campaign.test.ts` | new |
| `verification/fixtures/headless/{meander_trace.json,meander_run.wsghost}`, `verification/headless_trace.mjs` | the browser's side of the pin and the script that records it |
| `scripts/strict-buffers.json` | + stepHeadless |
| `SYSTEMS.md` | "The headless harness" in the sim-core section; the `ctx.game` paragraph says the harness uses the store |

### Checks
| Check | Result |
|---|---|
| typecheck / typecheck:test / lint `--max-warnings 0` | green |
| test:campaign | 10 passed (5 structure + 5 pin), ~6 s wall |
| bundle | no app file changed since B.1: the build's 76-entry file list and every size equal B.1's (hashes differ build to build: `BUILD_IDENTITY` carries a timestamp and a random byte); the three smokes re-run on this final build too |

### Measured, for the C plan
The keyboard script (hold forward, never steer) through the whole meander headless: segment 17 at 80 s of sim time on `x = 0.0`, then out of bounds in segment 18 at 84 s (`isWipeout`, runner at `(352.8, -768, -1375)`; cause not investigated); 84 sim seconds take 4.4 s of wall time. So a script does not finish the map, and a `centreline` pilot is what will.

### Not done / BLOCKED
- Pin covers the first 24 s of one map (the browser cannot go further in SwiftShader today: #556's premise). The rest of the harness runs (the meander to segment 18 above) but is not pinned against anything.
- Obstacles / pillars / decorations are not mounted; the raft is not on the harness.

### Next
B.3: the CI job and the docs.

---

## #556 B.1 — 2026-11-12 — green, committed

**Objective:** `src/sim/headless/createHeadlessRun.ts`: SimCore + a Rapier world + the shipped WASM field + the router + the chunk treadmill + the page's systems list, with no three scene and no React (#556 B.1). Not stepped yet (that is B.2); this commit is what a run is built of, plus the guards that keep it out of the app.

### What a headless run is built of (and where it stands in for a component)
| Page | Headless (`src/sim/headless/`) |
|---|---|
| `<Physics gravity=[0,-20,0]>` + `RapierSimStep` | `@dimforge/rapier3d-compat` world with the library's defaults; `createRapierWorldSimSystem` steps it (92) |
| `RunnerVehicle` body / capsule | `createPlayerBody` (dynamic, damping .35 / .9, capsule .4 / .5, friction .04, restitution .15); `createRunnerSimSystem` (95) |
| `TrackManager` + `ChunkManager` | the same `ChunkManager` / `ProceduralMapManager`, callbacks as TrackManager's (segment entry, journey end, forecast) |
| `TrackSegment` / `useGeometries` / `TrackSegmentCollisionMeshes` | `segmentWorld.ts`: `buildSegmentMeshBuffers`, fixed trimesh body per hull, `registerSegmentBathymetry`, `registerSegmentErosion`, the pond floor box |
| `WaterForceSystem` + `SplashSystem` | `headlessWater.ts`: `sweHostFrame` + `applyWaterForces` (their plain modules) and SplashSystem's SWE-disturbance gates |
| `VehicleTuner` (mounted for the runner too) | `vehicleTunerFrame.ts` (copy: water damping, wall ray, speed cap) |
| `SimCoreTick`'s sample | `experience/simContextSample.ts`, moved out of SimCoreTick unchanged and shared |
| watershed_native.wasm | `nativeNode.ts`: `fs` bytes as `wasmBinary` through the browser's own loader (stamp + ABI checked); the glue's `ENVIRONMENT` untouched — no worker-like global was needed |

### Files changed
| File | Change |
|---|---|
| `src/sim/headless/{nativeNode,segmentWorld,headlessWater,vehicleTunerFrame,createHeadlessRun}.ts` (+ `createHeadlessRun.campaign.test.ts`) | new |
| `src/experience/simContextSample.ts`, `SimCoreTick.tsx` | the sample leaves SimCoreTick (scratch argument object, no per-frame allocation) |
| `src/experience/simSystems.ts`, `scoreSimSystem.ts` | systems take `SimDebugStages` (`isStageEnabled` / `setStageFailure`), not the whole stage controller |
| `scripts/check-dependency-direction.mjs` | `src/sim/headless/` is a composition root (may import any layer, exempt from the sim rules) and **nothing but tests may import it** (checked against every edge kind; a component importing it fails) |
| `scripts/check-orphans.mjs`, `tsconfig.json`, `eslint.config.js` | headless is Node-only: skipped by the orphan walk, excluded from the app tsconfig (typechecked by `tsconfig.test.json`), outside the type-aware lint block. The sim-time ESLint ban already covers `src/sim/**`, headless included |
| `src/sim/singleNativeInstance.test.ts` | does not scan `src/sim/headless` (it loads the pair through the one loader, as the page's two owners do) |
| `vitest.config.ts`, `package.json` | `campaign` project (`src/**/*.campaign.test.ts`, environment `node`, no DOM setup) excluded from `unit`; `pnpm test:campaign` |
| `scripts/strict-buffers.json` | the five headless files opted in (clean under `noUncheckedIndexedAccess`) |
| `build-budget.json` | entry 757,000 → 758,000 B, boot 2,096,000 → 2,097,000 B: main 756,709 → 757,017 B (+0.3 kB, A.1's sink ~150 B + the shared sample ~170 B); reason in both notes |

### Checks (ruler = base `9bce4a0`)
| Check | Base | This step |
|---|---|---|
| typecheck (guards + knip) / typecheck:test / lint `--max-warnings 0` | green | green |
| test / test:perf / test:campaign | not run on base / n/a / n/a | 2348 passed + 32 skipped / 4 passed / 5 passed |
| input-smoke, gamepad, replay-smoke | splits 11400 / 15400 / 19500 / 23500; replay checksums `9a1952b8 36bb12c6 6280ddeb a4da233b` | identical: splits 11400 / 15400 / 19500 / 23500 ms, replay checksums `9a1952b8 36bb12c6 6280ddeb a4da233b` (recording and both replays), all 38 per-second pose / speed lines of the two input smokes equal base's |
| build: entry / boot JS | 756,709 B / 2,095,873 B | 757,017 B / 2,096,181 B (ceilings raised, see above) |

### Not done / BLOCKED
- Stepping (`stepHeadless`) and the pin against the browser: B.2.
- Decorations, pooled obstacles, pillars and their colliders are not mounted headless (a pilot that drives into a rock will not collide); water meshes, particles and audio are not either.
- `segmentWorld.ts`, `headlessWater.ts` and `vehicleTunerFrame.ts` are **copies of component bodies** (TrackSegment's prop derivation, WaterForceSystem / SplashSystem's frame, VehicleTuner's frame). Components are off limits here; the pin (B.2) is what catches drift. Follow-up: have the components call the extracted functions.

### Next
B.2: `stepHeadless` and the pin against the browser's splits and SWE checksums.

---

## #556 A.1 (remainder) — 2026-11-12 — green, committed

**Objective:** #556 Phases A + B ("the campaign without a browser"). The brief was written before PR #565 merged; **A.1–A.3 were already on `main`** (`a6cfb0a` / `08b1671` / `5d3e299`): vehicle cues as `gameEvents`, the runner step as SimCore's `vehicle-runner` system (95) beside `physics-world` (92), `ctx.game` (`SimGameView`), and the dependency guard with its runtime-closure check. This step is the one piece of A.1 still open on the base: `RunnerPhysicsStep` still imported `debug/debugTaps`.

### Base / ruler
Branched from `main` `9bce4a0` (after #560 and #565; `git log origin/main` has "#554 foundation" and "#556 A"). Measured before the first edit (`pnpm build`, `pnpm preview`, three smokes): input and gamepad splits seg 0 11400 / seg 1 15400 / seg 2 19500 / seg 3 23500 ms (speed 18.94 / 19.00 / 19.00 / 19.00), per-second poses (keyboard t=24 s `(0.0, -201.5, -464.2)`, gamepad `(0.0, -188.3, -464.2)`), replay SWE checksums `9a1952b8 36bb12c6 6280ddeb a4da233b` for the recording and both replays. = the brief's numbers.

### Files changed
| File | Change |
|---|---|
| `src/sim/core/SimCore.ts` (+test) | `SimContext.debug: SimDebugSink` (`physicsDebug(snapshot)`), default `NO_DEBUG_SINK`; `resetForTests` restores it |
| `src/vehicles/RunnerVehicle/hooks/RunnerPhysicsStep.ts` | no `debug/debugTaps` import: the two snapshot publishes go through `args.debug` |
| `src/vehicles/RunnerVehicle/runnerSimSystem.ts` | passes `ctx.debug` into the step |
| `src/experience/simGameBinding.ts`, `SimCoreTick.tsx` | `tapSimDebug` binds the sink to `setDebugTap('physicsDebug', …)` in the browser |
| `RunnerPhysicsStep.test.ts`, `runnerStep.alloc.perf.test.ts` | pass `NO_DEBUG_SINK` |

### Checks (ruler = base)
| Check | Base | This step |
|---|---|---|
| typecheck / typecheck:test / lint (0 warnings) | green | green |
| test / test:perf | not run on the untouched base | 2348 passed + 32 skipped / 4 passed |
| input-smoke, gamepad, replay-smoke | splits + poses + checksums above | identical |

### Not done / BLOCKED
- Raft step stays as is (brief's RAFT RULE; #565 already moved its side effects to `raft-*` cues).
- 13 non-test files under `src/vehicles`, `src/systems`, `src/sim` mention `useGameStore` (`RunnerVehicle.tsx`, `raftPhysicsRuntime`, `useRaftControls`, `persistenceBootstrap`, `BiomeSystem`, `LODManager`, `SplitRecorder`, `WeatherDirectorTick`, `sweHost`, `ScoreSystem`, `launchRewards`, `GameState` itself, and a comment in `simGame`). The brief said 17, the issue 14: #565 moved the runner step, the weather, sky, profile and score reads onto `ctx.game`. None is in the guard's runtime closure from the SimCore entries; the ones a headless run needs are listed in the B.1 section.

### Next
B.1 `createHeadlessRun`.

---

## #534 Phase E — 2026-11-05 — PR open — GLSL post chain on three's `renderer.setEffects`

**Objective:** Replace the GLSL `EffectComposer` with three r185's own HDR output (`outputBufferType: HalfFloatType` + `renderer.setEffects`), keep the #519 carry-overs fixed in the rebuilt chain, and fold in the High → Medium frame-time trace (#534 acceptance 2, #519 C).

### Files changed
| File | Notes |
|---|---|
| `src/components/PostProcessingPipeline.tsx` | `createComposerDriver` → `EffectsDriver` over `gl.setEffects`; `SceneRenderPass` owns scene-target MSAA + the one shadow update + publishes scene depth; `DisplayTransformPass` (in-chain grade before SMAA, blit made identity); install / `detach` per renderer; `setSize` no-op |
| `src/components/PostProcessingPipeline.composer.test.ts` | rewritten for the effect list (9 tests) |
| `src/rendering/createRenderer.ts` (+ test) | `outputBufferType: HalfFloatType`; test fails without it |
| `src/experience/shaderWarmupRun.ts` | warm drivers `detach()` after their draw |
| `src/debug/postParity.ts` | HalfFloat renderer; "no grade" frame via NoToneMapping + linear |
| `src/harness/screenshotApi.ts`, `src/vite-env.d.ts` (+ test) | `setQuality` for the trace |
| `verification/quality_drop_trace.mjs` | new: links + rAF across a High → Medium drop |
| `docs/reference/RENDERER.md`, `RENDERER_CONTRACT.md`, `CLAUDE.md`, two header comments | chain docs, trace result |

### Checks (vs untouched `main` `ca10220`, recorded first)
| Check | Result |
|---|---|
| typecheck (+ strict-buffers, guards, knip) / typecheck:test | exit 0 / exit 0 |
| lint | 0 errors, 18 warnings (= ratchet) |
| test / test:perf | 2171 passed, 32 skipped / 4 passed |
| entry / boot / total JS | 746,342 → 742,987 B / 2,030 → 2,027 kB / 3,744 → 3,741 kB (budget unchanged) |
| post-parity | identical to 4 decimals (grade 0.4509, bloom 0.5786, grade+smaa 0.5786, god rays 0.4682) |
| replay-smoke | identical: 4 splits by 24.0 s, checksums 9a1952b8 36bb12c6 6280ddeb a4da233b |
| input-smoke / gamepad | identical splits (seg 0 11400, seg 1 15400, seg 2 19500, seg 3 23500 ms) |
| visual-smoke | required pass, 0 hard / 0 soft page errors; best-effort shots move run to run on `main` too (e.g. `04_delta_open_water` 3.6% main, 6.4% / 2.65% here) |

**Gamepad smoke flake on main too:** one of two runs "scripted run never went live" with a 404 on both `main` and this branch; reruns pass with identical splits.
**Rapier page errors** (`unreachable`, Rust aliasing) appeared in some non-scripted trace runs on both `main` and this branch; unchanged, not papered over.

### Measured: High → Medium drop (`quality_drop_trace.mjs`, SwiftShader, no KHR_parallel_shader_compile, 3 runs each)
- Boot at High, menu warm-up allowed (≈183 links before Start); first 3 s of the run: 13–21 links.
- The drop: **21–24 links, all `SHADOWMAP_TYPE_BASIC`, inside one 5–7 s frame**, `main` and E alike. No `deleteProgram` around it.
- Tried and reverted: prelink the live scene under the new shadow type with `compileAsync`, commit after (plus Canvas `shadows` pinned to the committed mode). It linked 28–30 ahead and the draw still linked 23 (2 shadow-pass `MeshDepthMaterial`s; the rest source-identical to prelinked programs → three program keys differ off-source). No gain, so not shipped.
- GPU memory at ultra DPR 2: not measured (no GPU here; owner reads it in DevTools).

### Not done / BLOCKED
- No synchronous compile on High → Medium: **open**. Next: unminified dev build logging `getProgramCacheKey` for prelink vs draw to find the off-source key part; `compile()` cannot build shadow depth materials.
- R3F default loop "back in charge": not done; the parameter `useFrame` must run after camera updates, so the priority-1 render stays (RENDERER.md).
- `nodePostPipeline.ts`'s 8 casts (#548 out-of-scope list): untouched; the node pipeline was out of E's scope.
- Correction for later work: `shaderWarmup.ts`'s header says recompiling a material under another shadow type releases the first program; r185 keeps every program per material until `dispose`.

### Next
Watch CI on the PR; then the drop-key investigation above as its own issue.

---

## #534 Phases A–D — record — already on `main` (`4a4f812`, 2026-11-04)

Found merged before this session started; #534 closed 2026-11-04 13:36 UTC. One commit covered A–D (not one per sub-item).
- **A:** hardware / capture envelopes `antialias: false, stencil: false` (`EDITOR_ENVELOPE` keeps MSAA); node path antialias from the post AA tier; AA-tier latch (`AA_TIER_HOLD_FRAMES`); `frameRenderInfo.ts` owns `info.autoReset`; rock anisotropy `min(max, 8)` (4 on low); `soft` = `PCFShadowMap`.
- **B:** `ShaderWarmup.tsx` + lazy `shaderWarmupRun` chunk; reported first-3 s programs 65 → 19–20.
- **C:** `RapierWorkerProxy` `error` / `messageerror` / init deadline / `protocolVersion`; worker-404 → raft `onFallback` test; sim proxy `messageerror`.
- **D:** hashed Basis transcoder (`public/basis/` gone); `watershed_native.wasm` preload; explicit `.htaccess` cache policy; drei split (−3.7 kB); `build-budget.json` raised with its note.
- **Gaps vs the acceptance list (owner's call 2026-11-05):** GPU-memory number needs real hardware (owner, DevTools); visual baselines were not re-recorded and do not need to be (visual smoke green on `main` since); the High → Medium trace was folded into Phase E (above).

---


## Phase E — 2026-09-16 — complete — HEAPF32 views survive memory growth

**Objective:** Rebind HEAPF32 views at the three listed sites; tests simulate growth; pick strategy from a benchmark.

### #415 verification (do not trust the issue state)
GitHub issue #415 is **closed completed** (2026-09-15) with `closed_by_pull_requests.total_count = 0`. Tree before this phase still captured views once. This phase implements the three in-scope sites only.

### Files changed
| File | Notes |
|---|---|
| `src/systems/water/WatershedWasm.ts` | `heapF32()`; SWE getters; water-force batch refresh |
| `src/physics/physicsWorkerWaterForces.ts` | `refreshPhysicsWorkerWaterBatch` at tick start |
| `src/systems/water/WatershedWasm.test.ts` | growth tests |
| `src/physics/__tests__/physicsWorkerWaterForces.heap.test.ts` | new |
| `verification/heapf32_bench.mjs` | new |

### Benchmark (200_000 iters, this machine)
| Strategy | ns/op |
|---|---|
| always-new 8-float | 123.2 |
| **heapF32 lazy 8-float** | **98.0** ← used on the frame-hot water-force path |
| always-new 32×32 SWE | 95.4 |
| heapF32 lazy 32×32 SWE | 135.3 |
| heapF32 after simulated growth | 239.8 |

Lazy wins on the 8-float path. SWE keeps lazy getters so `grid.h[i]` in `WaterForceSystem` (untouched) rebinds on growth; 40 ns/op either way is noise vs the solver.

### Checks
| Check | Result |
|---|---|
| `pnpm typecheck` | exit 0 |
| `pnpm lint` | exit 0 — **0 errors, 296 warnings** (back to baseline after removing one unused `rel`) |
| `pnpm test` | **882 passed / 5 skipped** |
| `node emscripten/smoke_test.mjs` | abi=8 |
| markdown paths | 29 files validated |

### Leftover #415 surface (out of this swarm's file list)
`SplashSystem.tsx` SoA views, `WaterfallParticles.tsx`, `gpuChores/watershedHost.ts`. Owner may reopen #415 for those or file a follow-up.

### BLOCKED — needs owner
Same as Phase A: `DEPLOY_TOKEN` unset. **Closing #416 is Noah's step:** authenticated `python3 deploy.py`, then `curl -sSI https://test.1ink.us/watershed/` (directory URL) must be UTF-8 with current `build-id`, assets named by that document exist in the same `build/`, glue/wasm sizes match HEAD as a pair, entry bundle contains `WasmInitTimeoutError` and `negotiateBootGraphics`.

### Next
None for this swarm. Owner: `--list-remote` with token, then real deploy, then close #416 on the external fetch.

---

## Phase D — 2026-09-16 — complete — verify_deploy seen to fail and to pass

**Objective:** `verification/verify_deploy.mjs` fetches the **directory URL**, fails today's live server, passes a coherent local `build/`.

### Files
`verification/verify_deploy.mjs`, `verification/verify_deploy.test.mjs` (4 tests), `package.json` script `verify:deploy`.

### Evidence — FAIL against live (`node verification/verify_deploy.mjs --skip-zip`)

```
Fetching DIRECTORY URL  https://test.1ink.us/watershed/
directory encoding=utf-16le bytes=1438
FAIL  directory URL is not UTF-8 (got utf-16le, 1438 bytes)
FAIL  directory URL carries no <meta name="build-id">
FAIL  asset … index-8Gl23hpQ.js absent from build/
FAIL  watershed_native.js size live=26999 HEAD/build=27029
FAIL  watershed_native.wasm size live=33817 HEAD/build=33840
FAIL  served entry bundle missing WasmInitTimeoutError
FAIL  served entry bundle missing negotiateBootGraphics
VERDICT: NOT LIVE  (12 check(s) failed)
```

### Evidence — PASS against local static server

`python3 -m http.server 4180 --directory build` then
`node verification/verify_deploy.mjs --url http://127.0.0.1:4180/ --skip-zip`

```
directory encoding=utf-8 bytes=812
ok    build-id matches 61c6ce9 4d5ade0f0dc990a0 2026-09-16T22:28:53.069Z n129
ok    glue/wasm pair sizes both equal HEAD/build
ok    entry bundle contains WasmInitTimeoutError
ok    entry bundle contains negotiateBootGraphics
VERDICT: LIVE
```

A verifier that has never been seen to fail is not a verifier. Both transcripts recorded.

### Checks (this phase, before E)
typecheck 0 / lint 0 errors 296 warnings / tests include +4 verify_deploy predicates.

---

## Phase C — 2026-09-16 — complete — atomic public passengers + boot stamp assert

**Objective:** Size-skip only Vite hashed `assets/*`; glue/wasm are one unit; `--dry-run` lists every upload with sizes and warns when the sizes endpoint is down; boot hashes served glue+wasm against `WASM_ARTIFACT_STAMP`.

### Files changed
| File | Notes |
|---|---|
| `deploy.py` | hashed-asset skip; `NATIVE_PAIR` force-upload invariant; `--manifest`; dry-run per-file sizes + WARNING on 403 |
| `src/systems/water/WatershedWasm.ts` | `hashGlueWasmPair` + `assertLoadedArtifactStamp` after ABI check |
| `src/systems/water/WatershedWasm.test.ts` | +3 tests (mismatch rejects, match resolves, hasher stable) |
| `emscripten/build.sh` | stamp written for `--threads` too (still glue+wasm only) |

### Checks
| Check | Result |
|---|---|
| `pnpm typecheck` | exit 0 |
| `pnpm lint` | exit 0 — **0 errors**, 296 warnings |
| `pnpm test` | **873 passed / 5 skipped** |
| `pnpm exec vite build` | already green this session (index.html 820, BUILD_ID present) |
| `node emscripten/smoke_test.mjs` | `abi=8` |

Python `hashlib.sha256(glue+wasm).hexdigest()[:16]` == `4d5ade0f0dc990a0` == `WASM_ARTIFACT_STAMP`.

### Evidence — `python3 deploy.py --dry-run` (token unset, sizes HTTP 403)

```
WARNING: sizes endpoint unreachable (HTTP 403). Skip set is empty;
  this dry-run lists a full upload and does not match an authenticated
  run's skip set. DirectoryIndex clones cannot be computed either.
```

Would upload 52 files including:

```
          55  BUILD_ID
         820  index.html
       27029  watershed_native.js
       33840  watershed_native.wasm
     1796857  assets/index-CPn7khiA.js
```

Glue 27029 and wasm 33840 both listed (pair). Unhashed passengers always `+`, never `=`.

### BLOCKED — needs owner
Same token. An authenticated dry-run is the first time skip-vs-upload is real; the 403 fallback still lists everything.

### Next
**Phase D** — `verification/verify_deploy.mjs` fetching `https://test.1ink.us/watershed/` (directory URL). First step: write the script so it fails on today's UTF-16 directory doc.

---

## Phase B — 2026-09-16 — complete — BUILD_IDENTITY that cannot be size-invariant

**Objective:** Stamp a per-build identity into the JS bundle, `index.html` `<meta name="build-id">`, and unhashed `build/BUILD_ID`; log it at WASM init.

### Files changed
| File | Notes |
|---|---|
| `src/buildIdentity.ts` | new, 6 lines — `BUILD_IDENTITY` from `__WATERSHED_BUILD_IDENTITY__` |
| `vite.config.ts` | `define` + `transformIndexHtml` + `closeBundle` writes `build/BUILD_ID` |
| `index.html` | `<meta name="build-id" content="__WATERSHED_BUILD_ID__" />` |
| `src/systems/water/WatershedWasm.ts` | logs `[Watershed WASM] build-id=...` next to init started |

Identity string: `<shortSha> <WASM_ARTIFACT_STAMP> <ISO> n<0-255>`. The trailing nonce is 1–3 digits because ISO-8601-with-ms is fixed-width (two consecutive Vite builds both produced **807** then both **820** bytes until the nonce). Phase C still never size-skips `index.html`.

### Checks
| Check | Result |
|---|---|
| `pnpm typecheck` | exit 0 |
| `pnpm lint` | exit 0 — **0 errors**, 296 warnings |
| `pnpm test` | **870 passed / 5 skipped** — logs show `build-id=61c6ce9 4d5ade0f0dc990a0 2026-09-16T22:15:51.603Z` |
| `pnpm exec vite build` | exit 0; `build/index.html` 820+ bytes with meta; `build/BUILD_ID` matches meta |
| `node emscripten/smoke_test.mjs` | `abi=8` |

### Evidence
`build/index.html` (first identity build):

```html
<meta name="build-id" content="61c6ce9 4d5ade0f0dc990a0 2026-09-16T22:16:57.994Z" />
```

`build/BUILD_ID` identical. UTF-8, no BOM. Meta match True. Pre-identity `index.html` was 718 bytes; with meta it is 807–820+.

`curl -sS https://test.1ink.us/watershed/BUILD_ID` will answer "what is live?" after Noah's deploy. Not live yet.

### BLOCKED — needs owner
Same as Phase A: no `DEPLOY_TOKEN`. Identity is local-only until an authenticated deploy.

### Next
**Phase C** — skip only hashed `assets/*`; glue/wasm pair invariant; honest `--dry-run`; boot stamp assert vs `WASM_ARTIFACT_STAMP`.

First concrete step: replace `build_zip` size-skip predicate.

---

## Phase A — 2026-09-16 — complete — name the shadow, own the directory URL

**Objective:** `deploy.py --list-remote` prints the remote size map (overlap vs orphans); a deploy clones UTF-8 `index.html` onto remote-only DirectoryIndex candidates so `/watershed/` is the pipeline's responsibility.

### Files changed
| File | Lines (this pass) |
|---|---|
| `deploy.py` | 390 lines total; +200 / −15 vs previous |

`--list-remote` groups the sizes map into (a) paths also in `build/` and (b) remote-only orphans with a running byte total, then lists DirectoryIndex shadow candidates (root size 1438, `index|default|home|welcome*.htm(l)`, any other remote-only root `*.htm(l)`). `build_zip` never size-skips `index.html`. When the sizes map is present, extra zip members clone `build/index.html` bytes onto those shadow paths.

### Checks
| Check | Result |
|---|---|
| `pnpm typecheck` | exit 0 — 0 untyped modules; systems-layout ok; glsl-hosts 13/1 residual |
| `pnpm lint` | exit 0 — **0 errors**, 296 warnings (backlog; not grown by this phase) |
| `pnpm test` | **870 passed / 5 skipped** (875 total; baseline in the brief was 827/5 — this branch already had more tests) |
| `pnpm build` | exit 0. `emcc 6.0.3 != pinned 3.1.56` warning (pre-existing skip-unless-require path); stamp stayed `4d5ade0f0dc990a0`, glue 27029 / wasm 33840, `public/` not dirtied |
| `node emscripten/smoke_test.mjs` | `watershed_native smoke ok (buoyancy=6258.66 abi=8)` |

### Evidence
`--list-remote` with no token (expected):

```
=== Remote listing for 'watershed' ===

BLOCKED — needs owner: DEPLOY_TOKEN is not set.
Export the deploy token and re-run:
  python3 deploy.py --list-remote
The 1438-byte root HTML file is the DirectoryIndex shadow that
https://test.1ink.us/watershed/ actually serves.
```

exit 1. No fake listing. Sizes GET is not attempted without a token.

`--dry-run` (sizes HTTP 403 fallback): 52 files, 9001.5 KB, includes `index.html` and `watershed_native.{js,wasm}`. No DirectoryIndex clones (size map unavailable). Printed:

```
! sizes map unavailable — DirectoryIndex clones cannot be computed.
  index.html will still upload; the UTF-16 shadow will not be overwritten
  until --list-remote succeeds and a deploy re-runs with a size map.
```

Live headers reconfirmed this session: `/watershed/` 1438 UTF-16LE `ff fe` mtime 12:21:30; `/watershed/index.html` 718 UTF-8 mtime 12:21:58. Guessed names (`index.htm`, `default.htm`, `default.html`, `Index.html`, ~30 others) all 404.

### BLOCKED — needs owner

`DEPLOY_TOKEN` is unset in this sandbox (expected). Owner action that unblocks naming the shadow:

1. `export DEPLOY_TOKEN="<token from VPS env>"` (do not commit it).
2. `python3 deploy.py --list-remote`
3. Find the 1438-byte **root** HTML file. Confirm with `curl -sSI https://test.1ink.us/watershed/<name>` — `last-modified` must be Fri, 14 Aug 2026 12:21:30, length 1438, body starts `ff fe`.
4. Authenticated `python3 deploy.py` so that path is overwritten with UTF-8 `index.html` bytes.

Closing #416 still requires that authenticated deploy plus an external fetch of the **directory URL**. Not this swarm's step.

### Next
**Phase B** — `BUILD_IDENTITY` in `vite.config.ts` `define`, `src/buildIdentity.ts`, `<meta name="build-id">` in the Vite template, `build/BUILD_ID` unhashed text file, log once from `WatershedWasm.ts` beside `[Watershed WASM] init started`.

First concrete step: read `WASM_ARTIFACT_STAMP` from `src/systems/water/wasmArtifactStamp.ts` and wire `__WATERSHED_BUILD_IDENTITY__`.

---

## Iteration 2 — 2026-08-13T01:15:00Z — complete

### Batch: fauna → flora → water → weather → composites (all 38 modules)

**Converted (.jsx → .tsx):**
- Fauna: `Bats`, `Birds`, `Dragonflies`, `Fireflies`, `Fish`
- Flora: `Cactus`, `DesertSage`, `Ferns`, `Foliage`, `Grass`, `Mushrooms`, `Reeds`, `Wildflowers`, `CanyonGrass`, `Vegetation`
- Water-adjacent: `Rapids`, `RockFoam`, `WaterLilies`, `WaterfallImpactZone`, `WaterfallParticles`, `WaterfallSheet`, `Driftwood`, `FloatingDebris`
- Weather/atmos: `Mist`, `IceSpray`, `Icicles`, `FallingLeaves`, `SunShafts`, `Rainbow`, `CanyonDust`, `IceSheets`, `CanyonBackground`, `Pebbles`, `Pinecone`
- Composites: `CanyonDecorations`, `PooledObstacles`, `TreeSystem`, `VFX/SplashParticles`

### Allowlist / typecheck surface
| Metric | Value |
|--------|-------|
| `scripts/untyped-allowlist.json` length | **0** |
| `tsconfig.typecheck.json` `.jsx` exclude | **removed** |
| Shared props | `src/components/Environment/types.ts` (`BiomeDecorationProps`, component-specific props) |

### Schema debt
| Item | Status |
|------|--------|
| `KNOWN_LEVEL_SCHEMA_DEBT` | **[]** |
| `level.schema.json` | `decorations` optional; segment `index` min **-10** (pre-roll); `assertLevelData` uses AJV only |
| `meander_to_waterfall.json` | segment 13 explicit `decorations: {}` |

### Checks (final)
| Check | Status |
|-------|--------|
| `pnpm typecheck` | ✅ exit 0 |
| `pnpm test` | ✅ 533 passed, 2 skipped |
| `pnpm build` | ✅ exit 0 |

### Also touched (ride-along)
- `package.json` — `"type": "module"`
- `AGENTS.md` — typed-surface table updated

### Next batch
None — arc complete. P1 content wave can inherit `BiomeDecorationProps` from `Environment/types.ts`.

---
## #371 Phase A — 2026-08-19 — complete

- Archived: src/PLAN.md, src/systems/PLAN.md, src/components/PLAN.md → docs/archive/src-*-PLAN.md
- README roadmap: unchecked only #369 #370 #372 #373 #374 #375
- CODE_HEALTH_GUIDE: VehicleMount mount diagram; quiet-boot golden rule
- typecheck: 0 | test: 0 (644 passed) | root systems/*.ts count: 79
- Deferred: none (docs-only)
- Next: Phase B — namespace src/systems/ into domain folders + CI guard

---
## #371 Phase B — 2026-08-19 — complete

- Namespaced systems into journey/ survival/ ghost/ water/ reach/ score/ audio/ map/ persistence/ settings/ pools/ vehicle/ lighting/
- Thin systems/index.ts (Biome/LOD/Splash/GameState only); removed PostProcessing export
- Added scripts/check-systems-layout.mjs; wired into pnpm typecheck
- typecheck: 0 | test: 0 (644 passed) | root systems/*.ts count: 79
- Deferred root tsx: BiomeSystem, LODManager, SplashSystem (+ PostProcessing until Phase D)
- Next: Phase C1 — split RunnerPhysicsStep.ts under 650 lines

---
## #371 Phase C — 2026-08-19 — complete

- RunnerPhysicsStep 601 (runnerGroundRay + runnerAirControl)
- FlowingWater 627 (waterUniforms.ts)
- BiomePalettes 26 facade + configs/palettes/*
- TrackSegmentMeshes 576 (collision + decorations + propLayouts)
- ChunkManager 550 (chunkForecastApply.ts)
- typecheck: 0 | test: 0 (653 passed) | root systems/*.ts: 79
- Deferred: BiomeSystem/LODManager/SplashSystem still at root; PostProcessing until D
- Next: Phase D — delete PostProcessing dual; strip GameHUD/TrackManager/MapSystem debug

---
## #371 Phase D — 2026-08-19 — complete (DoD)

- Deleted src/systems/PostProcessing.tsx; CI no longer allows it
- GameHUD: silent WASM smoke (panel kept, no console.info/warn)
- TrackManager: removed __watershedMapInfo + Map binding confirmed log
- MapSystem: removed ProceduralMapManager bound console.log only
- typecheck: 0 | test: 0 (653 passed) | root systems/*.ts: 80
- Deferred (intentional): BiomeSystem.tsx, LODManager.tsx, SplashSystem.tsx at systems root
- DoD: navigation honest — no lying PLAN.md under src; systems namespaced; hosts <650; duals/debug gone
- Next: none for #371 (ready for PR / close issue)

---
## #402 WASM init hang — 2026-09-02T18:30:00Z — complete

### Phase 0 — Reproduce (iteration 1)

**Headless preview probe** (`pnpm build` + `pnpm preview` + Puppeteer/SwiftShader):
- Start-menu visual-smoke **passed** (required gate `00_start_menu`).
- Page reaches canvas + DOM (`rootChildCount=3`) but **no `[Watershed WASM]` console lines** pre-fix (logging did not exist).
- `wasm-smoke-status` / `wasm-init-banner` not present on start menu (GameHUD `Html` overlay needs in-game WebGL boot; start button stayed disabled >120s in headless asset prep).
- **Deploy hang not reproduced headlessly** — proceed on static audit: unbounded `factory()` await, `_initError` only in catch, singleton parks all six call sites.

### Phase 1–2 — Deadline + observability

| File | Change |
|------|--------|
| `src/systems/water/WatershedWasm.ts` | `WASM_INIT_TIMEOUT_MS=8000`, `resolveWasmInitTimeoutMs`, `WasmInitTimeoutError`, `raceWithDeadline`, structured `[Watershed WASM]` logs, reject-on-failure singleton |
| `src/physics/workerWasm.ts` | Same deadline; resolves `null` on timeout/failure (worker contract) |
| `src/components/GameHUD.tsx` | Distinguish timeout vs throw banner text |
| `src/components/GameHUD.test.tsx` | Timeout banner case; partial mock via `importActual` |
| `src/systems/water/WatershedWasm.test.ts` | `resolveWasmInitTimeoutMs` + deadline rejection tests |

**Promise shape:** `getWasm()` **rejects** on failure; `getWorkerWasm()` **resolves null**. All six call sites already `.catch()` — no call-site edits required.

### Phase 3 — Memory ceiling

| File | Change |
|------|--------|
| `emscripten/CMakeLists.txt` | `MAXIMUM_MEMORY=256 MiB` (kept `INITIAL_MEMORY=64 MiB`) |
| `WASM.md` | Linear memory budget table + init deadline cross-ref |
| `docs/reference/WASM.md` | Cross-ref to memory budget |

**ASSERTIONS (Release):** kept `ASSERTIONS=0` — no rebuild size delta measured; timeout + `MAXIMUM_MEMORY` are the primary guards.

### Phase 4 — ABI 8 rebuild (emcc present)

- `pnpm build:wasm` → `public/watershed_native.{js,wasm}`, stamp `4d5ade0f0dc990a0`, `getVersion()===8`
- `emscripten/smoke_test.mjs` — floor ABI 8, `applySWEEvent` vs TS twin parity
- Header comment fixed (currently 8)

### Checks (final)

| Check | Status |
|-------|--------|
| `pnpm typecheck` | ✅ exit 0 |
| `pnpm test` | ✅ 827 passed, 5 skipped |
| `pnpm build` | ✅ exit 0 |
| `pnpm test:visual-smoke` | ✅ required gate passed; baselines unmoved |
| `node emscripten/smoke_test.mjs` | ✅ `abi=8` |
| `pnpm test:native` | ✅ `watershed_host_smoke ok` |
| `WATERSHED_WASM_INTEGRATION=1 pnpm test:wasm` | ✅ 2 passed |

### Behavioural timeout proof

- **Unit:** `getWasm init deadline` test — 50ms env override, never-settling factory → `WasmInitTimeoutError`, `peekWasmInitError()` set, `[Watershed WASM] timed-out(50ms)`.
- **HUD:** `GameHUD.test.tsx` — timeout banner text distinct from throw.
- **Browser headless:** `?wasmInitTimeout=1` + Start click blocked (start button disabled 120s waiting on assets in SwiftShader). Deferred to unit/integration coverage above.

### Deferred

- Release `ASSERTIONS=1` size measurement (low priority; timeout is primary fix).
- In-browser `?wasmInitTimeout=1` demo on real GPU (headless boot path blocked).

### Next

None — #402 DoD met. Ready for deploy verification on test.1ink.us.

---
## #387 TSL migration — 2026-08-27 — complete

### Hosts migrated (dedicated `createVfxMaterials` + `VfxNodeMaterials` twins)
EnhancedSky (verified), WeatherSystem (dead shader dedupe), SplashSystem bow-wave, PondFog, Rainbow, WaterfallSheet, WaterfallImpactZone, SunShafts (+ motes), Mist, Fireflies, CanyonDust, RockFoam, Fish/Dragonflies (`updateCritterMaterialTime`).

### Allowlist (`scripts/glsl-hosts-allowlist.json`)
- **13** construction sites: **10 dual**, **1 residual** (`PostProcessingPipeline.tsx`), **2 dormant** (`CausticsMaterial`, `EnhancedWaterMaterial`)
- Removed `createBackendShaderMaterial.ts` from allowlist; GLSL construction consolidated in `vfxDualFactory.ts`

### Checks
| Check | Status |
|-------|--------|
| `pnpm typecheck` | ✅ exit 0 — `[glsl-hosts] ok — 13 construction sites; residual 1/1` |
| `pnpm test` | ✅ 798 passed, 5 skipped |
| `pnpm test:visual-smoke` | ✅ Visual smoke passed (required gate) |
| `pnpm test:visual-smoke:tsl` | see post-install run |

### Next
Phase E native WebGPU flip remains gated on `POST_STACK_PORTED` + empty residual (post stack only).


---
## #434 B2 — P1–P4 — 2026-09-23 — complete (verified on main a3a9ce7)

**Objective:** three/@types/three → 0.185.0; node RenderPipeline post twin so no residual GLSL host remains.

**Landed:** P1 `474f2e8` (exact pins 0.185.0), P2+P3 `87e0b76` (`src/components/postProcessing/nodePostPipeline.ts` + loader + `postFrameParams.ts`; `POST_STACK_PORTED = true`; `PostProcessingPipeline.tsx` reclassified `dual`, `maxResidual: 0`), P4 docs (CLAUDE.md stack table + RENDERER.md). Note: P2 and P3 shared one commit upstream.

**Re-verification this session (no code changes):**
| Check | Result |
|---|---|
| `pnpm install` | ok |
| `pnpm typecheck` | ok — `[glsl-hosts] 13 construction sites; residual 0/0` |
| `pnpm lint` | 0 errors / 275 warnings (baseline 280, not risen) |
| `pnpm test` | 1025 passed / 5 skipped |
| `pnpm build` | ok |
| `pnpm test:visual-smoke` | passed (required gate), baselines unmoved |
| `pnpm test:visual-smoke:tsl` | passed, 0 hard page errors; glacial shot soft-skipped (SwiftShader F-8) |

Smoke needs `PUPPETEER_EXECUTABLE_PATH=/opt/pw-browsers/chromium` in this container (puppeteer's bundled Chrome is not installed).

**Baselines re-blessed:** none.
**Open risks:** `forceWebGL` still true by design; native WebGPU flip is phase C. Headless TSL smoke runs on SwiftShader, so the node-post look is only checked coarsely.
**Next step:** #434 phase C — flip `forceWebGL` behind `canEnableNativeWebgpu()`.


---
## #485 Phase A — 2026-10-15 — complete (branch `payload-485`, worktree `/root/watershed-485`, from main 54d7695)

**Objective:** stop shipping `three.webgpu.js` (the node renderer/builder stack) in the GLSL entry chunk; add a CI guard so it cannot come back.

**Context:** PR #488 (`wasm-467`) is still OPEN — not merged into this branch. When it merges, `git merge origin/main` before the next phase (it touches `WatershedWasm.ts` → `wasmLoader.ts`/`wasmAbi.ts`, `build.sh`, `package.json` scripts, `public/.htaccess` CSP block). The main checkout `/root/watershed` has unrelated uncommitted work on `wasm-banner-friendly`; it was deliberately not touched — all work is in the worktree.

| File | Change |
|---|---|
| `src/materials/vfx/createVfxMaterials.ts` | `import * as VfxNodes` → `vfxNodes()` reading `getLoadedNodeMaterials().vfx` (throws if unloaded → `createDualVfxMaterial` catches → GLSL fallback) |
| `scripts/check-build-manifest.mjs` | `--chunks` (+ `--build-log <file>`): eager chunks must hold no WGSLNodeBuilder / WebGLBackend / NodeBuilder / `isWebGPURenderer = true` marker; build log must have 0 "will not move module into another chunk" |
| `.github/workflows/build.yml` | "Build without Emscripten": build step now `pnpm build 2>&1 \| tee build.log` (shell: bash ⇒ pipefail), new step "Chunk guard" |

**Audit result:** the only GLSL-reachable static path to `three/tsl` → `three.webgpu.js` was `createVfxMaterials.ts → VfxNodeMaterials.ts`. Other `three/webgpu` imports under `src/` are `import type` (erased) or in `nodePostPipeline.ts` (own chunk, still lazy) / `debug/postParity.ts` (not imported by anything in the app graph).

**Deviation from the brief:** the issue says to fail if the entry contains the literal `WebGPURenderer`. A healthy entry legitimately has that string (`isWebGPURenderer` flag reads in createRenderer/RendererQualitySync, a diagnostic label), so a literal grep can never pass. The guard checks definition markers that exist only inside `three.webgpu.js` (verified: 0 in entry/vendor-three, >0 in the new `three.webgpu-*.js` chunk).

**Chunk table (plain `pnpm exec vite build`):**

| Chunk | Before raw | After raw | After gzip |
|---|---|---|---|
| `index-*.js` (entry) | 1,891 kB | **1,197 kB** | 396 kB |
| `three.webgpu-*.js` (new, lazy) | — (inside entry) | 673 kB | 190 kB |
| `vendor-three-*.js` | 1,124 kB | 1,124 kB | 315 kB |
| `vendor-rapier-*.js` | 2,237 kB | 2,237 kB | 830 kB |
| `rapier.worker-*.js` | 2,243 kB | 2,243 kB | 833 kB |
| `nodePostPipeline-*.js` | 72 kB | 72 kB | 43 kB |
| "will not move module" warnings | 2 | **0** | |

**Checks:**

| Check | Result |
|---|---|
| `pnpm typecheck` | ✅ exit 0 |
| `pnpm lint` | ✅ 0 errors / 254 warnings (limit 254) |
| `pnpm test` | ✅ 1465 passed / 26 skipped. 3 "Unhandled Errors" (`window is not defined` from a ChunkManager biome-debounce timer after `src/maps/safeZones.test.ts` teardown) make vitest exit 1 — **flaky on pristine main too** (reproduced 1 in 2 runs with my changes stashed) |
| `vite build` | ✅ 0 "will not move module" warnings |
| `check-build-manifest.mjs --chunks --build-log` | ✅ pass; fails on the baseline build log (2 warnings) as intended |
| `test:visual-smoke` | ✅ required passed, 0 hard errors (topdown shots skip: SwiftShader/F-8, as documented) |
| `test:visual-smoke:tsl` | ✅ required passed, 0 hard errors; no "falling back to GLSL" warnings in log |
| `verify_deploy --url http://127.0.0.1:4179/ --skip-zip` | ⚠ 3 FAIL, all `Cross-Origin-Embedder-Policy: require-corp` — sent by `vite preview` by config (`preview.headers`), unrelated to this change. Everything else ok (assets sha match, build-id, render boots). |

**Env notes:** `/opt/pw-browsers/chromium` does not exist here; use `PUPPETEER_EXECUTABLE_PATH=/opt/google/chrome/chrome`. Port 4173 is held by another process; previews run on 4179 `--strictPort`. `pgrep -f <script>` inside a wait loop matches its own shell — poll the output file instead.

**Open risks:** `vfxNodes()` throwing instead of returning null relies on `createDualVfxMaterial`'s try/catch — true for all 12 call sites (all inside `tslBuild` closures). Entry is still 1,197 kB (> 700 kB budget); remaining weight is app code + ajv + DebugPanel/editor (Phase C).

**Next step:** Phase B — one Rapier. Finding: `@dimforge/rapier3d-compat@0.19.2`'s `init()` takes NO arguments (the issue's `init({module_or_path})` does not exist on -compat) and `@react-three/rapier@2.2.0` hard-codes `await import('@dimforge/rapier3d-compat'); await r.init()` with a peer-dep pin; the non-compat package has no `init()`. Plan: build-only Vite plugin (main + `worker.plugins`) that rewrites the single base64 literal in `rapier3d-compat/rapier.mjs` into a `fetch()` of the hashed `rapier_wasm3d_bg.wasm` asset (asserting decoded bytes == the shipped .wasm), drop `vendor-rapier` from manualChunks, preload the wasm via `transformIndexHtml`.


---
## #485 Phase B — 2026-10-15 — complete (on top of Phase A `ddaa403`)

**Objective:** one Rapier — the 1.57 MB wasm becomes one hashed asset shared by the main-thread `<Physics>` world and `rapier.worker.ts`; `vendor-rapier` chunk gone; preload via `<link rel=preload as=fetch crossorigin>`.

**How (and why neither of the issue's two options was used):** `@dimforge/rapier3d-compat@0.19.2`'s `init()` takes **no argument** (`init(): Promise<void>`; `module_or_path` does not exist on -compat — the issue's alternative is not available as written), and `@react-three/rapier@2.2.0` hard-codes `await import('@dimforge/rapier3d-compat'); await r.init()` against a peer-dep pin, while non-compat `@dimforge/rapier3d` has no `init()`. Swapping packages would need a Vite alias + `init` shim + `vite-plugin-wasm`/`top-level-await` in both bundles. Instead: `vite.config.ts` `rapierWasmAssetPlugin` (build only, registered in `plugins` and `worker.plugins`) rewrites the single `yield xA(lg.toByteArray("<2.09M-char base64>").buffer)` decode site in `rapier.mjs` into `xA(import.meta.ROLLUP_FILE_URL_<ref>)` — the glue's own wasm-bindgen loader already accepts a URL (fetch + instantiateStreaming). The plugin hard-fails the build if the pattern matches ≠ 1 time or if the literal does not decode byte-for-byte to the package's `rapier_wasm3d_bg.wasm`. No new dependencies. Dev (optimizeDeps) and vitest keep the stock package. `rapierWasmPreloadPlugin` injects the preload tag with the hashed name (`transformIndexHtml`, `order: 'post'`, from `ctx.bundle`).

| File | Change |
|---|---|
| `vite.config.ts` | `rapierWasmAssetPlugin`, `rapierWasmPreloadPlugin`, `worker.plugins`, `vendor-rapier` removed from `manualChunks` (no literal modulepreload existed in `index.html`; Vite's injected one goes with the chunk) |
| `src/physics/rapierWorkerGraph.test.ts` | +3 tests on the real `build/` (skipped when no build): exactly one `.wasm`, byte-equal to the package; no Rapier-sized (≥100k) base64 run in any chunk, none / `data:application/wasm` in the worker, worker < 400 kB; worker and entry both reference the same hashed file |

**Chunk table (plain `vite build`):**

| Chunk | A (before B) raw | B raw | B gzip |
|---|---|---|---|
| `rapier_wasm3d_bg-*.wasm` (one asset) | — | 1,569 kB | 587 kB |
| `vendor-rapier-*.js` | 2,237 kB | **gone** | |
| `rapier.worker-*.js` | 2,243 kB | **149 kB** | 28 kB |
| `index-*.js` (entry; now holds rapier JS ~145 kB) | 1,197 kB | 1,342 kB | 422 kB |
| `vendor-three-*.js` | 1,124 kB | 1,124 kB | 315 kB |
| `three.webgpu-*.js` (lazy) | 673 kB | 673 kB | 190 kB |
| **Total JS** | 7,676 kB | **3,490 kB** | 1,041 kB |

**Runtime evidence (counting proxy in front of `vite preview`, puppeteer, `?vehicle=raft` — the Rapier worker only exists for the raft):** exactly 1 network fetch of the wasm; the worker's own resource entry is `initiatorType: fetch, transferSize: 0` (cache hit). Caveat: raw `vite preview` adds `Vary: Origin`; the preload (CORS, sends `Origin`) and the worker fetch (no `Origin`) then mismatch and the worker revalidates (304, 300 B). Apache static files send no `Vary: Origin`, so production should be the 1 + cache case; re-check on the live URL once the directory deploy is fixed. Chrome also prints "preloaded but not used within a few seconds" on SwiftShader (entry parse > 3 s before Physics mounts); on real hardware Rapier mounts sooner — warning only, not an error.

**Checks:**

| Check | Result |
|---|---|
| `pnpm typecheck` | ✅ |
| `pnpm lint` | ✅ 0 errors / 254 warnings |
| `pnpm test` | ✅ 1468 passed / 26 skipped (+3 new). 1 unhandled ChunkManager-timer error from `safeZones.test.ts` — same flake as pristine main |
| `vite build` + `check-build-manifest --chunks --build-log` | ✅ 0 warnings, pass |
| `test:visual-smoke` / `:tsl` | ✅ / ✅ — 0 hard errors |
| `verify_deploy --url http://127.0.0.1:4179/ --skip-zip` | ⚠ same 3 preview-only COEP FAILs as phase A; asset list now includes `assets/rapier_wasm3d_bg-*.wasm` size+sha ok |

**Open risks:** the plugin regex is tied to rapier3d-compat 0.19.2's minified shape (exact pin via `pnpm.overrides`); a bump fails the build loudly, by design. `index-*.js` grew 145 kB because the rapier JS glue moved into the entry (still < 1.5 MB per chunk). Entry is 1,342 kB vs the 700 kB budget → Phase C.

**Next step:** Phase D — `build-budget.json` + `--budget`, `chunkSizeWarningLimit`, CI step, `.htaccess` cache section, `verify_deploy` cache-header assertions (skipped on localhost). Ceiling for the entry = today's number (1,342 kB) because A+B did not reach 700 kB; tighten in C.


---
## #485 Phase D — 2026-10-15 — complete (on top of Phase B `8ee62e2`; phase C code was being written in the same worktree and is committed separately)

**Objective:** budget gate with the numbers in the log + cache policy for hashed assets.

| File | Change |
|---|---|
| `build-budget.json` (new) | `entryMaxBytes` 1,343,000 (today's 1,342,039 B rounded up to the next kB — a `+0` ceiling would flake on the build-identity string), `entryTargetBytes` 700,000 (informational), `vendorThreeMaxBytes` 1,200,000, `chunkMaxBytes` 1,500,000, `totalJsMaxBytes` 3,500,000, `singleCopyWasm: ["rapier_wasm3d_bg"]` |
| `scripts/check-build-manifest.mjs` | `--budget [--budget-file f]`: table (raw / gzip / ceiling / status per JS chunk, total JS, wasm counted once by sha with duplicates listed, entry-target gap); fails on entry / vendor-three / per-chunk / total ceilings and on a second copy of a `singleCopyWasm` name. Entry = the module script `index.html` boots |
| `vite.config.ts` | `build.chunkSizeWarningLimit` = `ceil(chunkMaxBytes / 1000)` read from `build-budget.json` (single source) |
| `.github/workflows/build.yml` | step "Payload budget" after "Chunk guard" in "Build without Emscripten" |
| `public/.htaccess` | own `# --- Cache policy (#485 D)` section, IfModule-guarded: `immutable` 1 year for `-[A-Za-z0-9_-]{8}\.(js\|css\|wasm)$`, `no-cache` for `index.html` / `BUILD_ID` / `watershed_native.*` (`Header set`, not `always`, so a 404 is never pinned) |
| `verification/verify_deploy.mjs` (+ test) | exported `checkCacheControl`, `checkHtaccessCachePolicy`, `isLocalUrl`, `HASHED_ASSET_RE`, `REVALIDATED_RE`; live headers asserted for directory URL, index.html, BUILD_ID, every hashed asset the page names, `watershed_native.*`; **skipped with a note on localhost / 127.0.0.1 / ::1**; static check that the shipped .htaccess carries both rules (separate function from `checkHtaccess`, so #488's CSP edit of that one merges cleanly). +5 tests |
| `docs/reference/BUILD_HYGIENE.md` | new §10 "Boot payload gate (#485)" |

**Proof the gates bite:** with a temp budget 200 kB under the entry → `FAIL … entry … is 1342039 B, over the 1142039 B ceiling (+200000 B)`, exit 1. Live-header path exercised through a header-injecting proxy on the machine's non-loopback IP: apache-like headers → all `ok`; raw → 9 FAILs; loopback → skipped note.

**Numbers in the log (current build):** entry 1,342 kB (1,343 ceiling) · vendor-three 1,124 kB (1,200) · biggest chunk 1,342 kB (1,500) · total JS 3,490 kB (3,500) · unique wasm 2,136 kB. The Basis transcoder wasm (527 kB) ships twice, byte-identical (`public/basis/` + a hashed asset) — reported as "x2 (counted once)", **not fixed (out of scope)**.

**Checks:** typecheck ✅ · lint ✅ 0 err / 254 warn · test ✅ 1473 passed (1 unhandled ChunkManager-timer error = same pre-existing flake) · `vite build` 0 chunk-size warnings · `check-build-manifest --chunks --budget` ✅ · `test:visual-smoke` ✅ · `:tsl` ✅ (0 hard errors both) · `verify_deploy` local: same 3 preview-only COEP FAILs, cache assertions skipped as designed.

**Open risks:** no Apache on this box (only nginx) — the `.htaccess` directives are verified by regex + predicate tests + proxy, not by a real httpd; the live URL still fails `verify:deploy` for the owner-side reasons in #469–471, so the cache headers cannot be confirmed live yet. The 'immutable' regex also matches any unhashed file named `x-<8 chars>.js` (none exist today).

**Next step:** Phase C.


---
## #485 Phase C — 2026-10-15 — complete with two acceptance numbers NOT met (see "Not met")

**Objective:** validators and dev tools out of the entry; `ajv` / `ajv-formats` / `fast-uri` / `three-stdlib` out of the production graph; deps tidied; `pnpm build:analyze`.

| File | Change |
|---|---|
| `scripts/compile-validators.mjs` (new), `package.json` `compile:validators` | `ajv/dist/standalone` → `src/formats/{level,reach}.validate.js` (+ `.d.ts`), self-contained (the one runtime helper, `ucs2length`, inlined; any other `require` fails the generator). Trims: `verbose` off, `schemaPath` blanked, annotation text stripped (~54 kB minified for the pair). `--check` mode. |
| `src/formats/valueAtPointer.ts` (new) | `err.data` → value at `instancePath` (verbose is off) |
| `src/utils/levelValidator.ts`, `reachValidator.ts` | import the precompiled validator; public API unchanged |
| `src/formats/validators.drift.test.ts` (new) | checked-in output == regenerated; no import/require; verdict + errors (instancePath/keyword/params/message, `schemaPath===""`) + recovered value equal a verbose Ajv on the full schema over authored maps and thousands of mutants |
| `src/systems/persistence/PersistenceSystem.ts` | Ajv removed; hand-written `isPersistencePayload` guard reproducing `persistence.schema.json` incl. Ajv quirks (undefined = absent, extra keys rejected even if undefined, sparse-array holes invalid, `strict:false` ⇒ any `typeof number`) |
| `src/systems/persistence/PersistenceSystem.guard.test.ts` (new) | guard vs Ajv on ~1.1 k mutations of every field — it found 3 divergences while writing (inherited keys via `in`, array holes, non-strict numbers); all fixed |
| `src/App.tsx`, `src/experience/InnerExperience.tsx` | `DebugPanel`, `PhysicsPerfMonitor` → `React.lazy` + `Suspense`; the monitor mounts for `?debug=1` or `?cleanTest=1` (`pnpm profile:physics` reads `window.__watershedPhysicsPerf` with `cleanTest=1` and no `debug`) |
| 8 × `src/components/Environment/*` | `mergeBufferGeometries` (three-stdlib) → `BufferGeometryUtils.mergeGeometries` |
| `package.json`, `pnpm-lock.yaml` | `@testing-library/*`, `@types/react{,-dom}`, `@webgpu/types`, `typescript`, `ajv` → devDependencies; `three-stdlib`, `ajv-formats` removed; `rollup-plugin-visualizer@^7.1.1` (dev) |
| `vite.config.ts`, `.gitignore` | `ANALYZE=1` ⇒ visualizer treemap + raw-data into `build-analyze/` (top-level-await import; **config stays a plain object — `vitest.config.ts` does `mergeConfig(viteConfig, …)` and an async/callback config broke the whole suite**) |
| `scripts/untyped-allowlist.json` | +2 generated `.js` (the typecheck-surface guard wants untyped JS listed; allowlist was `[]`). Not on the brief's allow-list but it is the guard's own instruction |
| `build-budget.json`, `scripts/check-build-manifest.mjs` | ceilings set to today's numbers (see below); `totalJsTargetBytes` gap printed |
| `docs/reference/BUILD_HYGIENE.md` | §10 extended |

**Decisions the brief did not anticipate**
- **`VehicleTuner` was NOT lazy-gated.** It is not a dev tool: it is the raft's boost / drift / wall-riding physics (`TrackManager` mounts it whenever there is a raft). Gating it on `?debug=` would remove gameplay. Left static.
- **`LevelEditor/*` and `WasmWaterForceTest` needed no change:** already dynamic imports and absent from the production bundle (`import.meta.env.DEV`-gated); verified with the module graph.
- **Precompiling does not shrink the raw entry.** Generated validators (185 kB min, trimmed) ≈ Ajv + schema JSON (181 kB); gzip falls 422 → 390 kB, raw is +12 kB vs after-B. Both validators remain on the boot path: `src/maps/registry.ts` validates the 8 bundled maps at import (`assertLevelData`) and `ReachStreamer.ts` imports `reachValidator` — both outside the brief's allowed files (registry.ts also has uncommitted edits in the main checkout). Moving either off the boot path is worth ~237 kB raw / ~22 kB gzip.

**Chunk table (plain `vite build`):**

| Chunk | After B raw | After C raw | After C gzip |
|---|---|---|---|
| `index-*.js` (entry) | 1,342 kB | 1,355 kB | 390 kB |
| `vendor-three-*.js` | 1,124 kB | 1,120 kB | 315 kB |
| `three.webgpu-*.js` (lazy) | 673 kB | 673 kB | 190 kB |
| `rapier.worker-*.js` | 149 kB | 149 kB | 28 kB |
| `DebugPanel-*.js` (lazy, new) | in entry | 12 kB | 4 kB |
| **Total JS** | 3,490 kB | **3,512 kB** | **1,014 kB** |

**Checks:** typecheck ✅ · lint ✅ 0 err / **254** warn (an `eslint-disable` header on the generated files cost 2 until removed) · test ✅ **1485 passed**, no unhandled errors this run · `vite build` 0 warnings · `check-build-manifest --chunks --budget` ✅ · `test:visual-smoke` ✅ · `:tsl` ✅ (0 hard errors both) · `verify_deploy` local: same 3 preview-only COEP FAILs. Lazy-chunk probe (puppeteer, raft): plain → no Debug/PhysicsPerf chunks fetched, no errors; `?debug=1` → both chunks + panel text; `?cleanTest=1` → PhysicsPerfMonitor + `__watershedPhysicsPerf` set. `pnpm why -P ajv fast-uri ajv-formats` → empty. `pnpm audit --prod`: 2 moderate `fflate` advisories (via drei→three-stdlib and drei→maath→@types/three); `fflate` is tree-shaken to 0 bytes, no `unzipSync` in any chunk ⇒ not browser-reachable; the fast-uri advisory is gone.

**Not met (issue acceptance):**
1. Total JS ≤ 3.5 MB raw: **3,512 kB** (12 kB over). gzip ≤ 1.3 MB: met (1,014 kB).
2. `three-stdlib` absent from the production module graph: **not possible from this repo** — drei and @react-three/rapier depend on it; ~17 kB of it stays in `vendor-three`. Our direct dependency and all 8 imports are gone.
3. Entry ≤ 700 kB (brief's budget target): 1,355 kB. Ceilings in `build-budget.json` are today's numbers (rounded up), targets are printed on every run.

**Open risks:** `schemaPath` is blank on schema errors (nothing reads it); the persistence guard's "any typeof number" quirk is deliberately identical to the old non-strict Ajv, so `NaN`/`Infinity` pass where the schema has no bounds.

**Next step:** finish — push `payload-485`, open the PR. If #488 has merged, merge `origin/main` first (conflict surface: `package.json` scripts, `public/.htaccess`, `vite.config.ts`).

## #521 Phase 0 — 2026-10-28T13:15Z — complete — visual-smoke launcher gets 120 s + one retry

**Objective:** CI run 351 on main e875a7c failed only "Visual smoke (WebGL)": `TimeoutError: Timed out after 30000 ms while waiting for the WS endpoint URL` in `launchBrowser()`. Give a cold Chrome 120 s and retry once with `dumpio`.

| File | Change |
|---|---|
| `verification/visual_smoke.mjs` | `launchBrowser()`: `timeout: 120_000`; one retry with `dumpio: true` (Chrome stderr in the job log). CHROME_ARGS, shots, thresholds, baselines untouched. |

| Check | Result |
|---|---|
| `node verification/visual_smoke.mjs` (local preview, CI=true, chromium 1243) | exit 0 — required passed, native-fetched-once pass, 0 hard page errors; best-effort pixel diffs informational (same set as before the change class: SwiftShader) |
| `pnpm lint --max-warnings 138` | exit 0, 0 errors / 138 warnings |

**Ruler diff:** n/a. **Next:** branch `sim-core-521` from origin/main (launcher fix is not a dependency). **Owner decisions:** none.
Lives on branch `visual-smoke-launch-0` / PR #527 (not a dependency of this branch). `verification/visual_smoke.mjs` `launchBrowser()` only: `timeout: 120_000` and one retry with `dumpio: true`. CI run 351 on main e875a7c had failed only "Visual smoke (WebGL)" with a 30 s WS-endpoint timeout. Local `node verification/visual_smoke.mjs`: exit 0; `pnpm lint --max-warnings 138`: 0 errors / 138 warnings.

## Ruler (main e875a7c)

Recorded on untouched main (build of origin/main sources, `vite preview` on :4173, chromium 1243, `CI=true`). Each script ran two pages; the two runs agree inside each script. Raw tables are not committed (they live in the session scratchpad); this is everything the gate compares.

**`pnpm test:input-smoke` (keyboard, `meander_run.json`) — splits**

| seg | split | speed |
|---|---|---|
| 0 | 11400 ms | 18.94 |
| 1 | 15400 ms | 19.00 |
| 2 | 19500 ms | 19.00 |
| 3 | 23500 ms | 19.00 |

Position track (t = 1…24 s, pos y, z): 1 s (−11.4, −23.0) · 6 s (−52.5, −122.6) · 11 s (−93.9, −217.3) · 12 s (−102.2, −236.3) · 24 s (−201.5, −464.2); speed 22.26 → 18.94 by 7 s, 19.00 from 15 s.

**`pnpm test:input-smoke:gamepad` (`meander_run_gamepad.json`)** — same four splits and speeds; track differs from the keyboard run from t = 11 s: 11 s (−82.1, −217.3) · 12 s (−89.1, −236.3) · 24 s (−188.3, −464.2).

**`pnpm test:replay-smoke` (record + 2 replays) — SWE checksums at each split**

| seg | split | swe checksum |
|---|---|---|
| 0 | 11400 ms | 60d32732 |
| 1 | 15400 ms | 7b3a2e41 |
| 2 | 19500 ms | b3a6136c |
| 3 | 23500 ms | 61bede48 |

Recorded run and both replays agree.

## #521 Phase A — 2026-10-28T13:56Z — complete — SimCore and the system registry

**Objective:** one fixed-step registry for gameplay; `stepScripted` and the frame share its `step`; weather, sky, ChunkManager biome detection, survival, pillar timing and scoring/splits' ghost clock become registered systems; `SimContext.rng` replaces the splash foam gate's module-level stream and is reseeded per run.

**Files changed**

| File | Change |
|---|---|
| `src/sim/core/SimCore.ts` (+ `.test.ts`) | new: `SimCore` (1/60 accumulator, `SIM_MAX_SUBSTEPS` 5, ordered registry, scripted mode, run `reset`), `SimContext`, `simCore` singleton |
| `src/experience/SimCoreTick.tsx` | new: the one `useFrame`, priority **−90** (after `InputHubTick` −100, before `SkyClockTick` −85), samples camera / vehicle / segment frame / paused into the context and calls `simCore.advance(delta)`; registers the systems on mount, `simCore.reset()` on `watershed-run-reset` |
| `src/experience/simSystems.ts` (+ test), `scoreSimSystem.ts` (+ test) | new: the composition list; `score` system (order 90) = `tickScoreSystem` + `tickGhostRecording` moved out of the lifecycle's frame block |
| `src/experience/InnerExperience.tsx` | mounts `SimCoreTick` ahead of `WeatherDirectorTick` / `SkyClockTick` |
| `src/experience/hooks/useExperienceLifecycle.ts` | score + ghost calls removed (HUD mirror, distance, OOB envelope stay) |
| `src/input/scriptedRun.ts` | `stepRootFrames` holds `simCore` in scripted mode for the run: n frames = n steps |
| `src/systems/weather/weatherSimSystem.ts` (+ test) | new `weather-director` system (order 10); `WeatherDirectorTick.tsx` keeps only the ambient sync |
| `src/systems/sky/skySimSystem.ts` (+ test) | new `sky-clock` system (order 20); `SkyClockTick.tsx` keeps only the sun placement |
| `src/systems/map/ChunkManager.ts`, `chunkBiomeSystem.ts`, `ChunkManager.biomeDebounce.test.ts` | `detectBiome(z, dt)` split out of `update()`; `chunk-biome` system (order 30); `getLiveChunkManager()`; `update()` keeps a dead `_dt` param because TrackManager (outside this brief's file list) still passes its delta |
| `src/systems/journey/runSession.ts`, `survivalSystem.ts` (+ test), 2 journey tests | `stepRunSurvival` (the old body, called only by the `survival` system, order 40); `tickRunSurvival` is now the vehicles' read-back and the raft's `inWater` publisher — the vehicle files are outside the brief's list, so their call sites are unchanged |
| `src/components/Obstacles/pillarSimClock.ts`, `pillarSimSystem.ts` (+ test), `Rock.tsx`, `PillarFragmentPool.tsx` | crack timers and debris age advanced by the `pillars` system (order 50); components only read them |
| `src/systems/water/SplashSystem.tsx` | foam gate draws `simCore.ctx.rng` (seed `0x5f0a3e71`, the seed it always had; reseeded each run) |
| `SYSTEMS.md` | SimCore contract card; weather / sky cards point at the registry |
| `build-budget.json` | entry 737,000 → 741,000 B, boot JS 2,024,000 → 2,027,000, total JS 3,637,000 → 3,638,000 (reasons in the note fields) |

**Checks (final tree of this phase)**

| Command | Result |
|---|---|
| `pnpm typecheck` (+ layout, dependency-direction, glsl, fixed-heap, orphan guards) | exit 0 |
| `pnpm typecheck:test` | exit 0 |
| `pnpm lint --max-warnings 138` | exit 0 — 0 errors / 138 warnings (a `no-this-alias` error in the first draft was fixed) |
| `pnpm test` | exit 0 — 1939 passed, 32 skipped (main: 1898; +41) |
| `pnpm test:perf` | exit 0 — 2 passed |
| `pnpm build && node scripts/check-build-manifest.mjs --chunks --budget` | exit 0 after the budget raise: entry 740,019 B (main 736,10x), boot JS 2,026,356 B, total JS 3,637,635 B |
| `test:input-smoke`, `:gamepad`, `test:replay-smoke` | exit 0, **identical** to the ruler (every split, speed, position row and SWE checksum) |
| `node verification/visual_smoke.mjs` | exit 0 — required shots pass, native-fetched-once pass, 0 hard page errors; best-effort diffs informational (same family as before) |

**Ruler diff:** identical. One honest note: the first run of `test:input-smoke` after the first build had run 2 fail with "scripted run never went live" (two 404 console lines, readiness `scripted:false`); run 1 on that page was identical and an immediate rerun of the whole script passed, identical. Not reproduced since (the later full pass was clean); treat as a harness flake, but it is the one thing I would watch.

**Design calls the owner may want to revisit**
- **Survival is sampled, not published.** `SimCoreTick` reads the runner's body at the top of the tick (the numbers the vehicle itself reads at the top of its step — Rapier has not stepped in between), so survival and the cold-biome movement multiplier are bit-identical to the ruler. The raft cannot be sampled that way (its `isFloating` lives in its hull state), so it publishes `inWater` through `tickRunSurvival` and the system uses last step's value.
- **`tickRunSurvival` no longer integrates.** The runner and raft files that call it are outside this brief's file list; they still pass `dt` / `windSpeed` / the runner's `inWater`, which are now ignored. Follow-up: have them read `getActiveSurvivalModifiers` and drop the dead arguments.
- **`ChunkManager.update(z, _dt)`** keeps an unused second parameter for the same reason (TrackManager passes its delta).
- **Real frames are now fixed-step.** At 144 Hz a frame may run 0 steps; below ~12 fps a frame runs at most 5 and drops the rest (sim time slows instead of spiralling). Weather, sky, survival, the biome debounce, pillar timers and the ghost clock all follow.
- `SYSTEMS.md` is outside the brief's list; I edited it because the brief says to document the −90 priority and the old cards named the removed ticks.
- `src/systems/GameState.ts` still has a comment naming `WeatherDirectorTick` as the weather writer (not in the file list; comment only).

**Next:** Phase B (GameplayProfile; BiomeSystem visual-only). Phase 0 PR is #527.

## #521 Phases B–F — 2026-10-28 — complete — branch `claude/practical-gauss-wnlvu7`

**Ruler:** every verified commit reproduced main `c6896c4` exactly — input-smoke and gamepad track (48 rows, both runs), replay-smoke splits and SWE checksums `60d32732 7b3a2e41 b3a6136c 61bede48`. Verified at `6c25ff2` (B), `64ef786` (C3/D/F vehicles), `82fcb74` (C1/C2/C4/E/F lint), `b2eb323` (vehicle functions ≤ 120 lines) and the final tip. Visual smoke at `c16f389`: required passed, 0 hard page errors, best-effort SwiftShader diffs as before.

| Phase | What landed | Acceptance |
|---|---|---|
| B | `GameplayProfile` (flowCap, surface, ambientTemp, windDry) per segment, resolved by MapSystem, committed by ChunkManager's debounce, published by SimCore `gameplay-profile` (35); BiomeSystem visual-only (per-provider store, selector hooks, setters context) | palette `flowSpeed` no longer moves water force, the profile does (`WaterForceSystem.flowCap.test.tsx`); ≤ 3 re-renders across a 2 s fade (`BiomeSystem.renders.test.tsx`) |
| E | `src/config/queryFlags.ts`; ESLint bans `location.search` elsewhere | `?debug=1` ≡ `?debug=true` |
| D | runner step on a reused scratch; debug snapshot only with `debugGlobals`; ChunkManager / WaterForceSystem / envelope / splash per-frame allocations gone; R3F allocation rules are errors in the sim dirs | runner step ≤ 17 B/step (was ~3 KB; one boxed number left, site moves with V8 inlining) — `runnerStep.alloc.perf.test.ts`, budget < 24 B |
| C | App.tsx 875 → 107 (boot/, ui/, harness/ lazy); useExperienceWorld harness API lazy; AudioManager facade + 6 modules; no function in src/vehicles > 120 lines | as stated |
| F | type-aware promise rules; knip in `pnpm typecheck`; VehicleSystem collapsed to friction table + impact tracker + raft steer; DefaultMapManager / JSONLevelLoader module-private; ~100 dead exports deleted | lint 138 → 19 warnings (CI `--max-warnings 19`) |

**Owner decisions / judgement calls:**
- `GAMEPLAY_PROFILE_BLEND_SEC` is **0**. A 1 s blend from the camera's segment moved the ruler at t≈5 s (the meander run starts in a glacier prelude); the issue's identical-smokes rule won. The blend is implemented and tested (`createGameplayProfileSimSystem({ blendSec })`); enabling it is a tuning change.
- Per-biome friction was never applied (`setSurfaceMaterial` wrote to `body.colliders`, which Rapier bodies lack). The profile's `surface` now only picks the impact sound / burst; `MATERIAL_FRICTION` is kept (`@public`) for a future wiring.
- DefaultMapManager is the live procedural fallback, so it is module-private rather than deleted.
- Budget: entry 740,020 → 737,815 B (ceiling lowered to 738,000), boot JS ceiling 2,025,000; total JS 3,637,636 → 3,643,816 B (ceiling raised to 3,644,000 — lazy-chunk overhead).
- Harness flake: under CPU load the second page of an input smoke twice "never went live" (as Phase A saw once); quiet reruns pass identically.

## #521 follow-up — 2026-11-04 — complete — branch `claude/great-ride-kadoq7`

**Objective:** close the one acceptance line B–F left open (runner step "0 bytes per frame"; it measured ≤ 17 B/step) and the Phase A loose ends.

| File | Change |
|---|---|
| `src/systems/map/segmentFrames.ts` | `indexOfSpanAt(spans, at)` / `findSegmentFrameAt(frames, at)` read `at.z` inside; `indexOfSpanAtZ` / `findSegmentFrameAtZ` keep their signatures (z written into a module probe); `resolveSegmentEnvelopeInto` uses the position form. The 16 B was `pos.z` boxed into the non-inlined lookup (no frame published) |
| `src/experience/SimCoreTick.tsx` | `ctx.segment` via `findSegmentFrameAt(…, camera.position)` |
| `runnerStep.alloc.perf.test.ts` | runs with no frame and under one; budget < 24 → < 2 B/step (fixed 4,344 B window overhead; old code fails the no-frame case at 16.87) |
| `ChunkManager.ts`, `TrackManager.tsx`, debounce test | dead `_dt` parameter of `update()` removed |
| `GameState.ts` | weather comment names the `weather-director` sim system, not `WeatherDirectorTick` |
| `docs/reference/ALLOCATION_BASELINE.md` | #521 D table: 0 B/step, what the last box was |

`tickRunSurvival`'s dead vehicle arguments (Phase A note) were already gone on main.

**Checks:** typecheck (+ guards, knip) ✅ · typecheck:test ✅ · lint 0 err / 19 warn ✅ · test 1964 passed ✅ · test:perf 4 passed (0.87 B/step both cases) ✅ · build + `check-build-manifest --chunks --budget` ✅ (entry 738 kB) · input-smoke, gamepad, replay-smoke **identical** to the ruler (splits 11400/15400/19500/23500, SWE `60d32732 7b3a2e41 b3a6136c 61bede48`).

## [2026-11-25 18:24] #577 A.4 — blocked

**Files touched:** `docs/archive/swarm/swarm-state.md` only.

**What was done:** Inspected the main-branch headless run lifecycle and shared state.
`createHeadlessRun` resets the singleton `simCore`, run session, segment frames,
bathymetry, erosion, recorders and game store; `stepHeadless` reads the singleton
input hub, `simCore` and game store. A second run therefore cannot be interleaved
with the first without isolating those dependencies.

**Measurements:** No frames, hashes or timings measured; no simulation code changed.
Main inspected at `68cf455`. `pnpm` is not installed in this environment, so the
requested validation sequence was not run.

**Blockers:** A.4 explicitly requires run-scoped ownership of `runSession.ts` and
the sim-side singletons, but the permitted paths exclude `src/systems/journey/`,
`src/systems/weather/`, `src/systems/water/`, `src/systems/GameState.ts`, and
other affected consumers. A context confined to the permitted paths cannot make
the existing singleton readers run-scoped. B follows A in the issue's required
order; C and D follow B, and E follows D. No later independent phase was identified.

**Next step:** Obtain approval to extend the permitted paths for A.4 and its
dependent consumers, then implement run isolation and verify two different maps
interleaved against their solo runs before proceeding to B.

## [2026-12-16 15:20] #639 remainder — done, awaiting CI (PR open; #639 stays open)

**Branch:** `claude/639-remainder` from main `80936b1`, with the three open PRs merged in (`--no-ff`; none of them merged on GitHub): #643 `9779263`, #644 `857c91c`, #645 `603d080` + `fa91460`.

| #639 item | Commit | Path |
|---|---|---|
| A clang-format + board | `9779263` (#643) | `emscripten/*.cpp`, `docs/reference/BOARD.md` |
| B segment-build p95 report-only | `857c91c` (#644) | `verification/perf-baselines/` |
| B.3 spawn profile off the gated job | `a7341dd` | `.github/workflows/build.yml` (`spawn-profile`) |
| C.1 offline rock textures | `603d080`, `fa91460` (#645) | `src/platform/`, `src/rendering/ktx2Textures.ts`, `build-budget.json` |
| C.2 honest offline smoke | `dcdd83f` | `verification/offline_smoke.mjs` |
| C.3 Node 24 actions | `65da1af` | `.github/workflows/build.yml`, `.github/actions/browser-suite/action.yml` |
| D deploy workflow | `38dab1f` | `.github/workflows/deploy.yml`, `docs/reference/DEPLOY_AUDIT.md` |

**Root cause (C.2):** the offline smoke clicked START while the button was disabled. START re-disables ("PREPARING…") for ~7 s while the world's assets load, so the click was swallowed (0 click events in a spy), not a slow menu exit; and `__watershedScreenshot` exists before any run, so the old "run started" test passed with the menu up. Now it passes only when the menu has gone and the run is live (body moved, hub ticks and run clock advanced, still live 8 s later); a timeout fails. Bite tests: a dead START handler and a world that never mounts both pass the old smoke and fail the new one; both reverted.

**Measured:** install, typecheck (+guards, knip), typecheck:test, lint `--max-warnings 0`, lint:native, `pnpm test` (365 files, 3053 tests), build, `check-build-manifest --budget` (total JS 4,827 kB, precache 6,491 kB, inside the ceilings), `test:offline-smoke` (live run, 0 failed requests, 0 console problems) all exit 0. `scripts/build-workflow.test.ts` 28 tests; `actionlint` clean.

**Not verified:** no workflow ran on GitHub, so the PR's CI is the first run of the Node 24 bumps, the `spawn-profile` job and `deploy.yml` (never dispatched, no secret created, nothing uploaded). The "offline smoke fails on main (KTX2)" acceptance line is a CI race that did not reproduce locally. #626 still needs a hardware-GPU render.

**Note:** `scripts/validate-markdown-paths.js` rejects a root `.swarm-state.md`, which the task asked for; the check was run with the file parked, and the validator was not edited.

## [2026-12-30 15:25] #681 set-pieces — stopped, no PR (#689 already covers it)

**Branch:** `set-pieces-681` from main `e3e6e67`, pushed. ford442/Watershed#689 was opened after this work started, so no second PR was opened.

| #681 item | Commit | Path |
|---|---|---|
| 0 pin gravity and the meander | `a734804` | `src/sim/headless/meanderRuler.campaign.test.ts` |
| 1 set-piece profile per segment | `5c07947` | `src/systems/map/setPiece.ts` |
| 2 definite gravity | `6fa6030` | `src/sim/headless/setPieces.campaign.test.ts`, `src/maps/meander_to_waterfall.ts` |
| 3 launch shelf from data | `c4f9ab6` | `src/systems/map/shelfTrigger.ts` |
| 4 presentation reads the profile | `fec79bc` | `src/systems/map/setPieceEffects.ts` |
| sim fingerprint | `17d21e8` | `src/experience/simTunables.ts` |
| 5 guard | `422e44f` | `scripts/check-segment-index.mjs` |
| docs | `082c80a` | `SYSTEMS.md` |
| 6 baselines and rivals | `d58cfdb` | `verification/campaign-baselines/`, `public/rivals/` |

**Passed at `d58cfdb`:** typecheck, typecheck:test, lint, `pnpm test` (3499), test:perf, build and budget (total JS 5,769 kB), route input smokes, replay smoke.

**Red:** one campaign test, the `--override` case in `src/sim/headless/report/runReport.campaign.test.ts` (1.5 x gravity no longer moves hydro's finish past the 5 % tolerance).

**Not run:** perf-trace, warm-up report, preset walk, director, gamepad and lesson smokes.

**Next step:** the owner decides between this branch and #689. If this one: fix the red test, then open the PR.

## [2026-12-30 17:07] #681 follow-up to #689 — PR from set-pieces-681

#689 merged first and closed #681; main was merged into the branch taking main's tree (`0d20511`), which supersedes the entry above.

| item | Commit | Path |
|---|---|---|
| Meander shelf as before #681 (`legacyFrame`) | `18e671e` | `src/systems/map/launchShelf.ts`, `src/maps/meander_to_waterfall.json` |
| Gravity 1.0 unless authored | `18e671e` | `src/systems/map/setPiece.ts` |

**Passed at `18e671e`:** typecheck, typecheck:test, lint, `pnpm test` (3513), build and budget, test:perf, test:campaign (109), route input smokes, replay smoke. 99 baselines unchanged; `SIM_FINGERPRINT` 74a92b6f.

**Red on main, not touched:** `node scripts/board.mjs --check` (BOARD.md not regenerated when #681 closed).

**Next step:** the owner reviews the PR; playtest the Meander's shelf.
