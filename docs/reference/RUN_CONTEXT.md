# RunContext — one value owns a run (#593)

A **run** is a value. Everything a run has — its fixed-step clock, its event
bus, its input hub, its session, its game store, its water registries, its
recorders — lives in that value, not in the process. The browser holds one; the
headless harness holds any number, interleaved, each reading only its own
state. "Reset the world" is "drop the run and make a new one".

This replaced about two dozen module-level singletons that had to be reset by
hand (`simCore.resetForTests()`, `resetRunSessionForTests()`,
`resetErosionFieldForTests()` …) and made a second run in one process
impossible (#577 A.4).

## The mechanism

[`src/sim/core/runScope.ts`](../../src/sim/core/runScope.ts) — a leaf module, no imports.

| API | What it does |
|-----|--------------|
| `defineRunState(name, create, dispose?)` | Declare a piece of per-run state at module scope. Returns an accessor: `slot(run = activeRun())` gives the run's value, creating it on first read. |
| `createRun(label)` | A new, empty run. Nothing is entered. |
| `activeRun()` | The run accessors resolve against: the entered run, else the browser's. |
| `getBrowserRun()` | The page's run, made on first use. |
| `replaceBrowserRun()` / `onRunReplaced(fn)` | Dispose the page's run and make the next one; whoever follows the run is told (see *The page and its run*). |
| `enterRun(run)` / `withRun(run, fn)` | Make a run active (and, for `withRun`, restore the previous one after `fn`, also on a throw). |
| `disposeRun(run)` | Drop a run: every slot it made is disposed, last declared first. |
| `freshRun(label)` | Tests: drop the active run and enter a new one — what every `*ForTests` reset used to do, by construction. |

[`src/sim/core/RunContext.ts`](../../src/sim/core/RunContext.ts) is the typed
face of the three things a host wires by hand: `{ run, sim: SimCore, events:
GameEventBus, input: InputHub }` (`createRunContext`, `runContextOf`,
`getBrowserRunContext`, `disposeRunContext`).

### Writing per-run state

```ts
const flow = defineRunState('segment-flow', () => ({ speed: 1, slipperiness: 0 }));

export function setSegmentFlow(speed: number, slipperiness: number): void {
  const f = flow();          // read the slot once per call
  f.speed = speed;
  f.slipperiness = slipperiness;
}
```

- The slot's value is an object (a box for primitives).
- Read the slot once at the top of a function and keep the local. A
  subscription's unsubscribe closes over **its** run's set, not whichever run is
  active when it is called.
- `create` may read other slots of the same run (they are made on demand).
- The accessor is one array index on the run: hot paths stay allocation-free
  (`pnpm test:perf`'s runner step reads 0.85 B/step, as before).

### Which run is active

| Who | Active run |
|-----|-----------|
| The page | `getBrowserRun()`. A second run on the page (the Workshop's live preview) is entered only inside a synchronous `withRun`, so every other read is the page's own run. |
| A headless run (`src/sim/headless/`) | `createHeadlessRun` builds inside its own run (`withRun`); `stepHeadless` enters it for its frames. The run created or stepped last is left active, so a single-run test reads its modules directly; `readHeadless(run, fn)` reads any run's state. |
| A unit test | The browser run, unless it calls `freshRun()` (in `beforeEach` / `afterEach`) for a clean one. |

A `SimSystem` also gets its run explicitly: `ctx.run` in every step, and
`attach(run)` when it is registered on a run's core.

## The run's slots

Per-run: one value per run, made on first read, gone with the run.

| Slot | Module | Holds | Written by | Read by |
|------|--------|-------|-----------|---------|
| `sim-core` | `sim/core/SimCore.ts` (`runSimCore`) | Fixed-step clock, run stream, system registry, `SimContext` | `SimCoreTick` (page), `stepHeadless` | Every SimSystem |
| `game-events` | `systems/events/GameEvents.ts` (`runEvents`; `gameEvents` resolves it) | The event bus and its listeners | Systems, the vehicle step, hosts | Recorders, HUD, audio cues, hosts |
| `input-hub` | `input/InputHub.ts` (`runInputHub`; `inputHub` resolves it) | Input sources, the frame, the ghost latch (sources disposed with the run) | Input sources, `InputHubTick`, `stepHeadless` | SimCore sample, ghost recorder |
| `game-store` | `systems/GameState.ts` (`runGameStore`; `useGameStore` resolves it) | The run's Zustand store (segment, speed, wipeout, score, weather, vehicle, the river's best) + the frame throttle | `ctx.game` setters, the run's listeners (`segmentEntry`, `runRewards`, `portageRules`), `publishVehicleReadout` | HUD, `ctx.game`, recorders |
| `run-quality` | `systems/session/sessionStore.ts` | A preset pinned for this run apart from the player's | `createHeadlessRun` | Ghost fairness, `.wsrun` setup |
| `run-session` | `systems/journey/runSession.ts` | The session snapshot, awarded caches, run ids, the raft's float | `initRunSession`, journey hand-off, survival | Everything that asks "which map / hour / conditions" |
| `run-overrides` | `utils/runContext.ts` | Pinned seed and vehicle (`?replay=`, a headless run) | Replay boot, `createHeadlessRun` | Procedural seed, vehicle pick |
| `run-assists` | `systems/settings/accessRuntime.ts` | Assist bits that were on at any point of the run | `beginRunAssists`, `setLiveAssists` | Run key, ghost fairness |
| `user-river` | `systems/map/userRiverSession.ts` | The player's river as the run's map | Workshop / river import | `getRunMap`, run key |
| `expedition` | `systems/expedition/expeditionRun.ts` | An expedition's view (seed, depth, reaches, the fork ahead, warmth, time, how it ended) and its route (the level that grows) | `expedition` system, `beginExpedition` | HUD, results, treadmill, river router, `getRunMap`, `.wsrun` verify report |
| `segment-frames` | `systems/map/segmentFrames.ts` | The live segment frames (OOB, safe zones) | `TrackManager`, the headless treadmill | Lifecycle OOB, survival, pilots |
| `live-chunk-manager` | `systems/map/ChunkManager.ts` | The mounted treadmill | `ChunkManager.initializePool` / `dispose` | `chunk-biome` system |
| `bathymetry-registry` | `systems/water/bathymetrySampler.ts` | Segment beds under the SWE field | Segment mounts, `SegmentWorld` | SWE bed raster, water sheet |
| `erosion-field` | `systems/water/erosionField.ts` | Hull erosion planes, listeners, the refresh clock | SWE host | Segment hull remesh |
| `segment-flow` | `systems/water/segmentFlow.ts` | The entered segment's flow multiplier and slipperiness | Segment enter | Runner shallow-water push |
| `swe-height-field` | `systems/water/SWEHeightField.ts` | Active SWE budget, queued disturbances, the render snapshot | `water` and `splash` systems, the page's `presentSweHost` (snapshot) | SWE host, water shader |
| `swe-stage-window` | `systems/water/sweStageProbe.ts` | The SWE window for stage reads | SWE host | Hazards (`ctx.water.stageAt`) |
| `swe-checksum` | `systems/water/sweChecksum.ts` | The live grid for the split checksum | SWE host | Split recorder |
| `water-force-registry` | `systems/water/WaterForceRegistry.ts` | Vehicle + floating bodies, SWE readiness | `water` system, floating objects | Water forces, scripted readiness |
| `vehicle-water-datum` | `systems/water/vehicleWaterDatum.ts` | The water level over the vehicle | Water forces | Raft float / tip |
| `active-gameplay-profile` | `systems/gameplay/activeGameplayProfile.ts` | The gameplay profile under the player | `gameplay-profile` system | Water forces, survival, impacts |
| `weather-director` | `systems/weather/weatherDirector.ts` | The run's weather director | `weather-director` system, session | River / visual weather |
| `reach-ambient` | `systems/weather/WeatherDirectorTick.tsx` | A reach manifest's ambient weather | Reach streamer | Weather director ambient |
| `sky-clock` | `systems/sky/skyClock.ts` | Sun clock, coarse phase, its listeners | `sky-clock` system, session | Sky, lighting |
| `hazard-live` | `systems/hazards/hazardLive.ts` | Hazards up, the release in effect | Hazard runtime | Telegraph, HUD, SWE router |
| `hazard-log` | `systems/hazards/hazardLog.ts` | Hazard transitions for the ghost | Hazard events | `.wsghost`, replay check |
| `ghost-recorder` | `systems/ghost/GhostRecorder.ts` | The 10 Hz ring buffer and its clock | Score system | Splits, PB ghost |
| `split-recorder` | `systems/ghost/SplitRecorder.ts` | Splits, their SWE checksums, its listener | `segment-enter` | Results, replay check |
| `run-finish` | `systems/ghost/runFinish.ts` | The finish summary, commit latch | Journey complete | Results screen |
| `score-system` | `systems/score/ScoreSystem.ts` | Speed / combo accumulators | `score` system | Store |
| `launch-scoring` | `systems/score/LaunchScoringSession.ts` | The launch in flight, physics step count | Vehicle steps | Launch rewards |
| `launch-rewards` | `systems/score/launchRewards.ts` | Popup / reward ids, its listeners | Launch events | Store |
| `floating-platforms` | `systems/pools/FloatingObjectRegistry.ts` | Floating platform body handles | Floating objects | Runner ground ray |
| `level-plans` | `physics/levelWorld/levelPlans.ts` | The mounted segments' physics plans and eroded floors | Treadmill (page), segment world (headless) | `LevelPhysicsWorld`, the bodies' draw |
| `runner-auto-jump` | `vehicles/RunnerVehicle/hooks/runnerStep/applyInput.ts` | Which gap the auto-jump assist last took | Runner step | Runner step |
| `vehicle-mode` | `vehicles/vehicleModeRun.ts` | The raft's mode machine (raft / capsizing / swimming / reboarding / portage), its `vehicleEvents` log, breath + cold, the portage offer (#624) | `vehicle-swimmer` system | Raft step, HUD, captions, `.wsghost`, run report |
| `vehicle-aboard` | `systems/vehicle/vehicleAboard.ts` | Whether the player is on the raft (#624): the tuner's boost / drift act only aboard | `vehicle-swimmer` system | `vehicle-tuner` system |

## What stays per session

Not everything belongs to a run. `scripts/check-run-state.mjs` (under
`pnpm typecheck`) fails on any new module-level `let`, `var` or mutable `const`
(`new X()`, an array / object literal, a factory call) in `src/systems`,
`src/sim`, `src/vehicles` and `src/physics` unless it carries, right where it is
declared, one of:

| Annotation | Means | Examples |
|------------|-------|----------|
| `// run-state: session — …` | Outlives every run: one per page / process | Settings (`useSettingsStore`, `accessRuntime`, `comfortRuntime`), persistence, the WASM module and loaders, the page's sim worker, worker-local globals, audio, debug readouts, `runScope` itself |
| `// run-state: cache — …` | A memo of a pure function, keyed so any run reads a right answer | `routingReach` chains, `sweHost` hydro-event parse, per-object `WeakMap`s |
| `// run-state: scratch — …` | Reused inside one call, never read before it is written | `THREE.Vector3` temporaries, reused argument records |
| `// run-state: #<issue> — …` | Per-run state not yet in a slot: **debt**, the list only shrinks | None at present |

`node scripts/check-run-state.mjs --list` prints every annotated site by kind.

Settings, comfort and access stay per session: they are the player's, not the
run's. What a run *takes* from them at its start (the sticky assist bits) is
per run.

## The page and its run

The page outlives its runs, so what it subscribes to a run has to move when the run is replaced
(`systems/session/RunStoreBridge.ts`, #658 A):

- **React** — `useGameStore(selector)` binds through `useActiveRun()`: replacing the run re-renders every
  subscriber, which subscribes to the new run's store. The snapshot is taken from the store it is bound to,
  never from whichever run is stepping, so a second run on the page cannot show through.
- **Page-lifetime listeners** (the settings persistence, the `?screenshot=1` harness) — `followRun(bind)`:
  binds on the active run now and on each one that replaces it. A plain `useGameStore.subscribe` /
  `gameEvents.on` stays on the run it was called in; that is right for anything mounted under `runEpoch`.

What is the player's rather than the run's is not in the game store at all: `systems/session/sessionStore.ts`
(`useSessionStore`) holds the graphics settings mirror, the adaptive render scale and the ghost toggle, one
per page. `resetGameState` and a restart cannot touch it, so nothing is carried over by hand.

`headless.twoRuns.campaign.test.ts` holds the isolation: 600 steps of run B leave every slot of run A
byte-identical (`sim/core/runDigest.ts` hashes a run slot by slot, so a failure names the slot).

## Restart

PauseMenu's RESTART does not reload the page. `useGamePhase.handleRestart` unmounts the world, then (next
frame) `sim/core/browserRestart.ts` replaces the browser run; `runEpoch` remounts `Experience` /
`SettingsSync` on the new run (their mount effects re-attach the listeners) and the same run starts again.
`browserRestart.test.ts`: N restarts leave `liveRunCount()`, the slot count and the bus's `listenerCount()`
where the first run had them. A `?replay=` pin (`run-overrides`) lives in the run, so a restart of a replay
is a plain run.

## Not done yet

- **Explicit context everywhere.** Module accessors resolve the *active* run;
  SimSystems also get `ctx.run`. Passing the context through every call (no
  ambient run at all) is the end state; the accessors already take a `run`
  argument for it.
