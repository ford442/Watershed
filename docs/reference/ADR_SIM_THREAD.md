# ADR: One sim thread

Status: **B0 done** (#682); the spike (#661, Phase A) is in the tree behind `?simThread=1`, off by
default. Phases B2–D wait on an owner decision (COOP / COEP, *Protocol*). The sections below describe
the tree as the spike found it; *Migration* says what has changed since.

## Context

A headless run steps everything on one thread: SimCore, one Rapier world, the shallow-water field,
the treadmill. When this was written the page spread the same work over three (the Rapier worker is
gone since #682):

| Thread | Steps |
|---|---|
| main | SimCore (every SimSystem), the Rapier world, water forces applied to bodies, the treadmill, React, the frame |
| sim worker | the SWE field, the river router, the water forces' samples, segment meshes, GLB parsing |
| Rapier worker | the raft's body, over a mirror of the level |

The raft therefore has two worlds, two force paths and a staleness rule between them
(`SYSTEMS.md`, Physics Worker), and a real-time run cannot be recorded for the verifier, because
its water lands a frame behind the bodies (`RUN_RECORD.md`, *What a record cannot hold yet*).

The question for Phase A: can the run the headless entry builds be *the* run, on the sim worker,
without the player feeling it?

**Answer: at 60 Hz, very nearly. On a page that cannot hold 60, no:** an input takes a whole frame
longer to show (about 32 ms at 30 Hz). So Phases B0 and B1 are worth doing now, and Phase C should not
start until the page can read the sim's answer inside the frame that asked.

## Decision

1. **The sim thread is the sim worker, running `createHeadlessRun`.** Not a port of the page's
   wiring: the spike runs the entry unchanged, and the scripted meander comes out of the browser's
   worker with the four splits and four SWE checksums `headless.campaign.test.ts` pins.
2. **The page paces it.** Each render frame posts one row: the input frame, the camera quaternion,
   and the seconds that passed. The sim accumulates and steps, by `SimCore.advance`'s own rule.
3. **The body the player controls is extrapolated, not interpolated.** Everything else is
   interpolated. This is where the spike disagrees with the issue; see *Presentation*.
4. **Fold the raft into the main world first** (Phase B0 below). It removes most of the
   duplicated authority this issue is about, needs no protocol, and is the smaller risk.
5. **Default-on is gated on an in-frame answer** (shared memory; *Protocol*). Messages alone cannot
   meet the issue's latency line below 60 Hz.

## What the spike measured

`pnpm test:sim-thread`, 2026-12-28: a live meander at 60 Hz driven by real key events, Medium quality,
three alternating rounds of each variant, off one `?trace=1` timeline. Headless Chromium on a 4-core
cloud container. WebGL draw calls are dropped in every variant, because a software GPU draws this scene
at 17 fps and a frame of latency would say nothing about the threads. "Photon" is the end of the main
thread's `frame` span; the GPU and the display come after it, the same for both.

**Input to photon**, over inputs that sat through no frame longer than 16.7 ms:

| | Mean (frames) | 0 / 1 / 2 / 3+ frames | p50 (ms) | p95 (ms) |
|---|---|---|---|---|
| today | 0.96 | 11 % / 82 % / 7 % / – | 25.3 | 36.0 |
| **`extrapolate`** | **1.07** | – / 93 % / 7 % / 0.3 % | **24.4** | **37.5** |
| `latest` | 1.97 | – / 7 % / 89 % / 4 % | 40.9 | 47.0 |
| `interpolate` | 1.99 | – / 8 % / 85 % / 7 % | 41.0 | 53.4 |

**The same at 30 Hz** (`SIM_THREAD_HZ=30`: every other refresh skipped; one round, about 230 inputs each):

| | Mean (frames) | p50 (ms) | p95 (ms) |
|---|---|---|---|
| today | 0.18 | 9.7 | 43.8 |
| **`extrapolate`** | **1.00** | **41.7** | **43.9** |

**Thread time** at 60 Hz (ms, p50 / p95):

| | today | `extrapolate` |
|---|---|---|
| main: SimCore | 0.7 / 1.8 | 0.2 / 0.6 (the page's HUD copies of survival, hazards, score) |
| main: whole frame | 9.3 / 48.2 | 8.0 / 46.5 |
| sim thread: one row, water and mounts included | – | 1.0 / 2.7, max 7.6 |

The scripted meander, stepped in the worker, reached the pinned splits and SWE checksums.

### What that says

- **At 60 Hz, latency is a tenth of a frame worse on average.** Today's page shows 11 % of inputs in
  their own frame, when two steps fall in it. An answer that comes by message cannot do that.
- **At 30 Hz it is most of a frame worse, 32 ms at the median.** There two steps fall in nearly every
  frame, so today's page shows 82 % of inputs in their own frame and the sim thread shows none. No way of
  drawing the old row fixes this: the input is not in it.
- **The sim was never the reason an input was late.** Of 329 inputs in the last trace, 37 missed the next
  frame: 10 fell in a frame with no step due, which happens today too, and 27 were already computed when
  the frame drew, with the message still undelivered. A row takes 1 to 1.5 ms, and the page has several
  more of work before it draws.
- **The acceptance line "no worse than today"** is met at 60 Hz at the median (1.5 ms over at p95), and
  **not met at 30 Hz.**
- **The whole-frame p95 says nothing here.** It is the software GPU compiling shaders, in every variant.

## Presentation: why not `t − 1 step`

Without shared memory, an answer cannot arrive inside the frame that asked: a message is delivered
between tasks, and a `requestAnimationFrame` callback is one task. So the spike always draws from the
row before its own.

SimCore already spreads an input over two steps: the world steps at order 92 and the vehicle at 95,
so an input is in the **velocity** on its own step and in the **position** on the next. That is
today's one frame of latency, and it is also the way out. The row the page holds already carries the
velocity that the next step will integrate, so `position + velocity × (time sent since)` *is* that
step, computed a frame early.

| `?simThread=` | Draws | Latency against today |
|---|---|---|
| `interpolate` | between the last two steps, one step back | +1 frame at 60 Hz |
| `latest` | the row's position | +1 frame at 60 Hz |
| `extrapolate` (= `1`) | the position carried along its velocity | +0.1 frame at 60 Hz, +0.8 at 30 Hz |

An input counts as shown once any of it is in the drawn pose. `interpolate` blends it in, so its
+1 is the start of the change; `latest` shows all of it.

How far the carried pose lands from the step the sim then takes, in Node over the meander
(`simThread.campaign.test.ts` pins it):

- **Off the walls: 3.5 mm**, one step of gravity, while the body moves about 33 cm a step.
- **On the step a wall stops it: up to 24 cm, for one frame.** The page cannot know of a contact in
  a step the sim has not taken. On a 1,500-step run weaving hard enough to scrape the canyon, 6
  frames were off by more than 5 cm. It is a one-frame overshoot into the wall, and it needs fixing
  before this is a default: the sim has the world, so Phase B should sweep the body along its
  velocity (`castShape`, one query a step) and send the distance it may be carried. **Not tried.**

Look latency stays at zero: the camera's rotation never leaves the main thread.

Debris, planks, hazards and the ghost answer no input. They take the smooth choice, interpolation.

## Inventory

What each SimSystem reads that is not already the run's. *Moves*: runs on the sim thread as it is.
*Splits*: the step moves, and part of what it does today must stay on the page. No system stays on
the page whole.

| System (order) | Reads from the page | Writes the page reads | Verdict |
|---|---|---|---|
| `weather-director` (10) | `isPaused`, segment index | `weather` in the store → rain, wetness, HUD | moves; weather is on the frame |
| `sky-clock` (20) | `isPaused` | the sky clock → sky, sun | moves; one number on the frame |
| `chunk-biome` (30) | **camera Z**, the live ChunkManager | `biome-change`, `currentBiome` → sky, fog, audio | moves; the headless run already keeps a camera of its own, placed by the same follow |
| `gameplay-profile` (35) | the ChunkManager's configs, `currentBiome` | the active profile | moves |
| `survival` (40) | assists | warmth, wetness, stamina → HUD | moves; meters are on the frame |
| `hazards` (45) | `ctx.paused`; loads its runtime lazily | phases, poses, `hazard-phase` / `hazard-hit` → meshes, captions, audio | moves; phases and poses on the frame, the rest are events |
| `score` (90) | the `stateManagement` debug stage | score, combo → HUD; the **ghost recorder** | splits: scoring and recording move, saving the ghost (IndexedDB) stays |
| `physics-world` (92) | level plans published by React mounts | every body's pose → `LevelBodies` | splits: the world moves, the page keeps the plans it draws from |
| `physics-events` (93) | — | `trestleBreak`, `pillarBreak` | moves; events |
| `vehicle-runner` (95) | **camera orientation**, assists | cues; `followCamera`; the camera's position | splits: the step moves, `syncRunnerCamera` and the FOV kick stay |
| `vehicle-raft` (95) | particle sinks | cues, foam bursts, the hull's pose | moves (the Rapier worker link went in B0) |
| `vehicle-kayak` (95) | the segment's bathymetry | cues, the hull's pose, boulders | moves |
| `vehicle-swimmer` (96) | live hazards, the run's map | `vehicle-mode`, `portage-offer`, the swimmer's pose | moves |
| `vehicle-tuner` (96) | `vehicleType` | `vehicle-surge`, `boost-triggered` | moves |

No SimSystem touches the DOM or calls audio: #556 A moved those to cue listeners, and that is what
makes this table short.

### Gameplay that is not a SimSystem

**Done (B1: #674 for the vortex, #682 for the rest).** These decided a run from a React `useFrame` or an
event handler. The first three had a hand-written copy in the headless entry; the last three did not, so
a headless run and the page disagreed there. Each is now one SimSystem, or one bus listener that lives
with the run, registered by the page and by a headless run.

| Where it was | What it decides | Headless had | Now |
|---|---|---|---|
| `WaterForceSystem` | steps the SWE window, applies buoyancy and drag | a copy | `water` (100) |
| `SplashSystem` | the disturbances a body makes in the field (particles stay on the page) | a copy | `splash` (101) |
| `TrackManager`, `useExperienceLifecycle` | segment entry, spawn points, out-of-bounds wipeout, gravity multiplier | a copy | `segmentEntry.ts`, `out-of-bounds` (110) |
| `VortexForceSystem` | the authored vortex's pull, where no live hydro event owns the water (`hydro_dam` segments 5 and 6; 5 is live at 13–15 h) | nothing | `vortex` (97) |
| `useExperienceLifecycle` | flood-survival, waterfall and near-miss bonuses | nothing | `runRewards.ts` |
| `useExperienceLifecycle` | portage and cache transitions, the skipped-portage penalty | nothing | `portageRules.ts`, `waypoints` (105) |

The treadmill (`ChunkManager.update`) is still a page `useFrame`, and the harness steps the same class.

## Protocol

**Channel.** A `MessagePort` of its own beside the worker's command stream, so a row never waits in
a queue behind a command's reply. Rows are transferred `Float64Array`s from a small pool: no copy, no
allocation per frame.

**Shared memory for the answer.** With the row in a `SharedArrayBuffer`, the page posts its input at the
top of the frame and reads the pose just before the camera follow, several milliseconds later. At 1 to
1.5 ms a row, the answer should be there: latency as today, at any frame rate, and without
extrapolating into walls. If it is not there yet, the frame extrapolates as the spike does. This is the
design to build in B2, **and it has not been tried.** It needs `crossOriginIsolated`, so production
would have to send COOP / COEP. `public/.htaccess` strips them today, and
[`DEPLOY_AUDIT.md`](./DEPLOY_AUDIT.md) says the web build must not require them. Changing that is the
owner's decision, and Phase C depends on it.

**Page → sim, per frame** (`simThreadProtocol.ts`): the eleven `RunStepField` doubles a `.wsrun`
already holds per step, then a sequence number, `dt`, and the clock.

**Sim → page, per row:** today the body, its velocity, the previous position, and which input each
of them shows. Phase B adds, in one packed `SimFrame`: moving bodies, hazard phases, survival
meters, score, weather, sky time, and the surface-field buffer the worker already sends.

**Events.** Over thirty files listen on `gameEvents`. The sim's bus forwards what the page needs as a batch
on the row, and the page re-emits it on its own bus just before it draws that row. Payloads are
already plain data; cues that reuse one object per emit must be copied into the batch.

**Control** (pause, assists, loadout, restart, respawn, portage, quality): ordinary messages.
`comlink` was considered for these: it is a request / reply convenience for a dozen message types the
workers' unions already type-check, and it would be a second style beside three hand-written
protocols. **Not adopted.**

**The clock.** Paced by the page. A run stays a pure function of its rows, and it pauses with the
page's frames in a hidden tab, as now. The price is that a stalled page still stalls the sim, so the
issue's complaint that a React spike delays sim steps is not answered by the move alone. A sim that
keeps its own time would answer it, at the cost of a run that depends on wall time. Lockstep (#671,
stage B) wants the paced kind: a sim that steps only when a row arrives can hold a step for a remote
player's input.

**When the sim falls behind** (no free row), the page folds the frame into the next send: its time
is added and its buttons are kept. A queue would replay old input at a player who has moved on.

## What shares the thread

A run on the sim worker shares it with whatever else that worker does. Late water was harmless; a
late run is a dropped frame.

- **Segment mounts** (colliders, beds): inside a row today, a few ms, up to 19 ms on `lumber` in
  Node. Over a frame. Spread them across rows before this is a default.
- **`BUILD_TILE` and `PARSE_GLB`** build meshes for the page, not the run. Move them to a worker of
  their own, the one the Rapier worker vacates: still three threads, and none of them holds two
  authorities.
- **Under the flag the water steps twice**, once for the run and once for the page's own window.
  Phase B has one field, the run's, and the page draws from it.

## Migration

| Phase | Work | Done when |
|---|---|---|
| **B0** ✅ #682 | The raft steps in the main world, as the kayak does. Delete the Rapier worker, `levelMirror`, the hull link, `hullMirrorForce`, `?physicsWorker` / `?raftWorker`. | the raft's smokes and `delta` baselines hold; `grep -rn "rapier.worker\|physicsWorker" src` is empty |
| **B1** ✅ #674, #682 | The six stray pieces above become SimSystems; delete the headless copies. | `pnpm campaign --baselines`, re-recorded where the page and headless disagreed (`hydro_dam`, scores) |
| **B2** | The in-frame answer (shared memory, so COOP / COEP); `SimFrame` and the event batch; the page's store becomes a mirror written from the row; the contact sweep for the fallback. | `SIM_THREAD_HZ=30 pnpm test:sim-thread` is no worse than today; the runner is playable under the flag with sound, score and hazards |
| **C** | Default on, runner first, then kayak and raft; `?simThread=0` stays. Vehicle swaps become commands. | input, replay and director smokes identical; a real-time run's `.wsrun` verifies |
| **D** | Delete the main-thread tick, `wasm-main`, `?simThread`. Rewrite `SYSTEMS.md` and `RUN_CONTEXT.md`. | acceptance in #661 |

**B0 out of order, why.** The issue deletes the Rapier worker last. But the raft
already runs without it: every headless raft does, and so do the replay smoke and the `delta` perf
trace (`?physicsWorker=0`). The runner and the kayak never used it. Most of the staleness and
fallback rules in *Context* go with it.

## What it buys, and what it does not

It buys one authority; a real-time run that is a function of its rows, so a played run could be recorded
and verified once its riverbed and pauses are in the record too; and the seam netcode would need.

It does not buy much frame time on the runner. SimCore is about 0.7 ms of the main thread's frame. The
long frames are React mounting segments and the renderer compiling, and neither moves. Judge the work on
authority and verifiability; if smoother frames are the goal, the mounts are the place to look.

## Limits of the spike

- Runner only. No vehicle swap in a run, no reach streaming hand-off.
- The sim's events stay in the worker: no footsteps, impact bursts or surge sounds. The page's own
  survival, hazards and score still run, fed by the drawn pose, for the HUD and the ghost.
- The page's debris, planks and pillars stand still: the world that moves them is in the worker.
- Assists other than game speed are not sent.
- The raft was not measured: it still had its own worker then.
- If the run cannot start within 30 s the ordinary runner mounts; if it fails later, it stops.

## Reproducing

```bash
pnpm build && pnpm preview --host 127.0.0.1 --port 4173
```

```bash
SIM_THREAD_VARIANTS=off,interpolate,latest,extrapolate SIM_THREAD_ROUNDS=3 pnpm test:sim-thread
```

```bash
SIM_THREAD_HZ=30 SIM_THREAD_MS=9000 pnpm test:sim-thread
```

Without the variables it runs today's page and the flag once each, in about a minute. It writes
Perfetto traces to `verification/output/sim-thread/`, and fails if the scripted run on the sim
thread is not the pinned one.
