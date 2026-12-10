# The balance lab (#577)

Gameplay used to be tuned by feel. The headless campaign (`src/sim/headless/`, #556) already runs
a whole map in Node with the browser's splits and SWE checksums, so it is also the place to
measure a balance change before it ships: the same run, deterministic, a hundred times faster than
real time, on every map and hour at once.

## Running it

```bash
pnpm campaign                                         # every map × cautious, racer, novice at 18:00
pnpm campaign --map hydro --pilot cautious,racer --sweep hour=0..23
pnpm campaign --map meander --pilot racer --set MOVEMENT.SLIDE_SPEED_BOOST=1.2
pnpm campaign --map all --pilot novice --seeds 5 --out campaign-reports --ghosts
pnpm campaign --baselines                             # the CI gate (exit 1 on any change)
pnpm campaign --baselines --write                     # re-record the baselines (a deliberate act)
```

`scripts/campaign.mjs` loads the TypeScript with vite-node over `vite.config.ts` (the loader
vitest uses for `pnpm test:campaign`), builds the job matrix and fans it out over
`worker_threads`, one job at a time per worker. Each worker holds one WASM module and builds
every run in its own `RunContext` (#593), so nothing carries from one run to the next. `--help`
prints every option.

| Option | Meaning |
|--------|---------|
| `--map <ids\|all>` | `glacial`, `lumber`, `meander`, `hydro`, `delta` (default all) |
| `--pilot <names\|all>` | `cautious`, `centreline`, `racer`, `novice` (default `cautious,racer,novice`) |
| `--vehicle <v\|all>` | `runner`, `raft`, or `all` (every vehicle the baselines cover on the map). Default: the map's own — the raft on the delta (`allowedVehicles: ['raft']`), the runner elsewhere |
| `--hour <n>` / `--sweep hour=A..B` | launch hour, or one run per hour in the range (default 18) |
| `--seeds <n>` | seed indices for a seeded pilot (the novice); deterministic pilots run once per cell |
| `--set KEY=VALUE` | override a tunable for every run (repeatable) |
| `--out <dir>` | write each report, `summary.md`, `summary.json` (and `baseline-diff.md` with `--baselines`) |
| `--ghosts` | with `--out`: each run's `.wsghost` too |
| `--json` | print the reports instead of the table |
| `--workers <n>` / `--max-frames <n>` | pool size (default all cores) / per-run cap (default 40 000) |

`--set` writes a numeric field of `PHYSICS`, `MOVEMENT`, `RAFT`, `GENERATION`, `FLOATING_OBJECT`
(`constants/game.ts`), `VEHICLE_TUNING` or `WATER_PHYSICS` (`report/tunables.ts`). The tables are
plain objects at run time, so an override reaches every module that reads the field when it uses
it; a module that copied a value into its own module constant at import does not see it.

## A run report

`runReport(spec)` (`src/sim/headless/report/runReport.ts`) builds the run, puts the pilot in it
and drives it the way a player plays: on a wipeout it records the death and respawns as the
wipeout screen does (`respawnHeadless`: the checkpoint's spawn point, a fresh score session),
until the map ends, the pilot has died five times (`gave-up`), no new segment has been entered for
90 sim seconds (`stalled`), or the frame cap runs out.

| Field | Meaning |
|-------|---------|
| `finished`, `stop` | `finished` · `gave-up` · `stalled` · `maxFrames` |
| `timeSec` | The run's own clock at the finish, deaths and respawns included. (A respawn on the page restarts the ghost clock and splits; the report keeps one timeline from frame 0.) |
| `splits` | First entry into each segment, on that clock |
| `deaths`, `deathsBySegment`, `respawns` | Where, why (`above-envelope` / `below-envelope` / `other`) and when |
| `furthestSegment`, `finishSegment` | How far it got; the `journeyComplete` segment that ended it |
| `inWaterSec`, `flowMeanMs`, `flowMaxMs` | Time with the hull in water; the current met there |
| `hazards` | Per hazard: telegraphed, activated, hits; `survived` = activated and never hit |
| `steps`, `wallMs`, `simPerWall` | Sim frames; wall time (the only field that is not a function of the spec) |

## Pilots

A pilot sees what a player sees and nothing else (#577 C.1): its `PilotView` is position and
velocity, the stamina bar, the live centreline (the river ahead), the water at the hull (flow
speed, direction, depth, wet or dry) and the HUD's hazards. A policy file may import only the view,
its sibling pilots, the input button bits, `math/` and those two perceivable shapes;
`scripts/check-dependency-direction.mjs` ("Pilot observation") fails a policy that imports the
solver, the store, the world or a vehicle step, or reads the run handle.

| Pilot | What it is |
|-------|------------|
| `centreline` | Pure pursuit on the centreline, sprint latched on stamina, a slow safe line in the air, JUMP when wedged |
| `cautious` | `centreline` that holds short of a telegraphing or active hazard (the dam release's acceptance pilot) |
| `racer` | Longer look-ahead, sprints the bar down, carries 16 m/s through the air where the river ahead drops no steeper than 1 m per m (brakes to 8 m/s over steeper drops, where carried speed overshoots the line), jumps authored gaps late. Ignores hazards. |
| `novice` | `cautious` through slower, noisier hands: a 15-frame reaction delay, a wandering heading, dropped forward input now and then, a timid sprint. Seeded (`math/random.ts`), so each seed is its own repeatable novice. |

On a raft run the same four names are paddlers (`pilots/raft.ts`). The raft turns its nose with a
one-sided stroke, pushes with both paddles, and A / D (`applyRaftSteer`) is a paddle-free shove
across the river in world X. Every stroke frame costs stamina and nothing regenerates for 0.4 s
after one, so a paddler strokes in a rhythm (`strokeEvery`), not with the key held. The view adds
the hull's `heading` and `yawRate` (a player watches the raft turn); the command adds `paddleL` /
`paddleR`.

| Raft pilot | What it is |
|------------|------------|
| `cautious` | Aims down the centreline, A / D toward the aim point, a stroke every 70 frames while slower than 4 m/s (the current at the hull counts), a one-sided stroke when the nose is 0.5 rad off. Brakes (S) short of a telegraphing hazard. |
| `centreline` | The same without the hazard hold |
| `racer` | Looks further, strokes every 45 frames up to 12 m/s whatever the current, ignores hazards |
| `novice` | `cautious` with a reaction delay, one stroke in five missed, and a wrong-way steer now and then; seeded |

A spec can turn the player's assists on for one run (`assists: { nonLethal: true }`; the report's
`assistBits` says what the run carried). Baselines run unassisted and store no `assists`;
`hazardAssist.campaign.test.ts` (#610) is the assisted check: a novice under the non-lethal assist
meets every shipped hazard at an hour it is live and still finishes.

Any report can carry its run's `.wsghost` (`exportGhost`, `--ghosts`; `report/pilotGhost.ts`): it
plays in the browser with `?replay=` and in Node through the ghost pilot, and says which pilot
drove it (`pilot`), so a pilot ghost is never taken for a player's. A pilot decides every frame and
the ghost keeps one input row and one heading per 10 Hz window, so the replay is the run a human
ghost's replay is: the same finish, splits within about 2 %.

## Baselines and the rule for gameplay PRs

`verification/campaign-baselines/<map>-<vehicle>-<pilot>.json` holds the resolved spec (every
default filled in, the vehicle too) and what the run read, for the 5 maps × the runner × cautious,
racer and novice, plus the delta's raft × the same three (18 files). The CI's
`Headless campaign` job runs `pnpm campaign --baselines --out campaign-reports`, which fails on:

- a pilot that finished a map and no longer does (with where it last died);
- a finish time more than 5 % away from the baseline;
- any change in deaths, deaths by segment, respawns, furthest segment, stop reason or hazard counts
  (a run is deterministic: a change is a change in the game, never noise).

Each change is one line, for example
`glacial/racer: timeSec 102.05 → 118.933 (+16.5 %, tolerance 5 %)` (what `PHYSICS.GRAVITY` −20 → −23
reads). The table and the diff go to the job summary, the reports to the `campaign-reports`
artifact.

**A PR that changes gameplay** (a constant, a vehicle step, a map) re-records the baselines in the
same PR (`pnpm campaign --baselines --write`) and puts the before / after tables in its
description. The baseline diff in review is the change's measured effect.

## Current numbers

Launch hour 18 (a clear evening: `temperature 0`, `snowpackIndex 0.3`), medium SWE, the page's
obstacle colliders, the runner on every map (and the raft on the delta, below):

| map | pilot | finish | time | deaths |
|-----|-------|--------|------|--------|
| glacial | cautious | yes | 1:51.3 | 1 (segment 9) |
| glacial | racer | yes | 1:42.0 | 1 (segment 9) |
| glacial | novice | yes | 1:47.0 | 1 (segment 9) |
| lumber | cautious | no | — | 5 (segment 37) |
| lumber | racer | no | — | 5 (segment 40) |
| lumber | novice | no | — | 5 (segment 36) |
| meander | cautious | yes | 5:43.0 | 0 |
| meander | racer | yes | 4:33.1 | 0 |
| meander | novice | yes | 5:56.9 | 0 |
| hydro | cautious | yes | 1:54.1 | 0 |
| hydro | racer | yes | 1:43.8 | 0 |
| hydro | novice | yes | 1:56.5 | 0 |
| delta | cautious | yes | 3:33.5 | 0 |
| delta | racer | yes | 3:34.6 | 0 |
| delta | novice | yes | 3:44.3 | 0 |
| delta (raft) | cautious | no (stalled, segment 0) | — | 0 |
| delta (raft) | racer | no (stalled, segment 0) | — | 0 |
| delta (raft) | novice | no (stalled, segment 0) | — | 0 |

The dam over the day (`--map hydro --pilot cautious,racer --sweep hour=0..23`): 1:53–1:56 for the
cautious pilot at every hour but 13–15, where the release telegraphs and it holds for the surge
(2:19.1 at 14:00, 2:04.8 at 15:00); the racer runs through it and loses less (1:59.3 at 14:00).
Nobody dies to it at any hour.

What these already say:

- **Lumber Flume has no end.** No segment of `lumber_flume.json` or its fallback progression sets
  `journeyComplete`, so the treadmill runs on into procedural segments and a run never finishes, on
  the page as here. Every pilot dies past segment 35, in that procedural continuation.
- **Glacial segment 8 stops two novices in three** (the sweep below), and **segment 9 kills everyone once**, a death above the vertical envelope (the runner,
  airborne, overshoots a steep tube). Every pilot respawns and finishes.
- **The runner's air speed is the speed cap.** Ground speed sits near 9 m/s, so sprint and a higher
  target speed buy little. What makes a run fast is carrying speed through drops, and doing that
  over a drop steeper than about 1 m per m is what kills (at a 1.5 limit the racer dies on glacial and
  meander). On the flat delta the racer gains nothing.
- **The delta raft never leaves segment 0**, on the page as here (browser probes on the worker
  and the main-thread raft, 40 s of paddles, A / D and W). It is heavier than its buoyancy: the
  page's hull is two density-1 cuboids, 2.568 kg (`RaftVehicle`'s `mass={150}` is stripped by
  @react-three/rapier and never reaches the body; the worker raft's `setMass(150)` is worse), so
  the buoyancy impulse (about 0.29 N·s a frame, after `WATER_FORCE_IMPULSE_SCALE` 0.001) loses to
  gravity (about 0.86 N·s a frame at −20) and the hull sits on the bed. At the spawn the water is
  shallow and slows to nothing, and one stroke (14·dt) is small against linear damping 2.0.
  `--set WATER_PHYSICS.RAFT_VOLUME=6` or `20` and other hours stall the same way. The headless
  raft tracks the page's main-thread raft within a centimetre over a scripted minute
  (`raft.campaign.test.ts`); the baselines pin the stall until the raft is tuned.
- **`PHYSICS.RIVER_FLOW_FORCE` does not reach the runner**: 14 → 20 leaves every baseline
  unchanged.

## The Workshop's Verify river (#611 B)

The Workshop's **✓ Verify river** runs the same harness on the river being edited: `createHeadlessRun`
takes `river` (a `UserRiver`, the edited `LevelData`) as well as a map id, and
`src/workshop/verify/verifyRiver.worker.ts` calls `runReport` with the novice pilot in a module
worker, on the WASM pair the page already ships (`loadWatershedNativeWithRetry`). The reply is the
finish (or why the novice stopped), the time, and deaths by segment; the timeline's Verify row draws
them per column and goes stale when the river changes after the run. The worker is the one page
module allowed to import `src/sim/headless/` (`HEADLESS_IMPORTERS` in
`scripts/check-dependency-direction.mjs`); it is lazy, about 500 kB, and not precached
(`PRECACHE_OPT_IN`). `verifyRiver.campaign.test.ts` pins that a blank river and a reshaped one finish.

## River Stones from a report (#611 A)

`src/systems/journey/stones.ts` is a pure function of a run (splits, hazards survived, assists,
daily streak), so `stonesReport.campaign.test.ts` prices a novice campaign from its `RunReport`s.
Every unlock is cosmetic or access (skins, paddles, sky variants, Workshop prop packs, raft on every
map): no stat changes, so the baselines do not move.

## What it does not cover yet

- **The worker raft.** The harness runs the raft's main-thread physics (`?physicsWorker=0`); the
  page's default puts the raft body on the Rapier worker, with its own mass.
- **The seamless map hand-off chain** (`performSeamlessMapHandoff`): each map runs alone.
- **Browser pins for glacial and lumber.** The meander is pinned `===` to the page's own numbers
  (`headless.campaign.test.ts`), the delta runner too, and hydro's splits and SWE checksums
  (`browserPins.campaign.test.ts`). Glacial's SWE checksum parts from the page's at segment 2. Lumber
  is bit-exact, pose and water, through frame 440 of a page trace
  (`MAP=lumber node verification/headless_trace.mjs`); at frame 450 the SWE stage at the runner is
  the first value to differ (2.000148 here, 2.000240 on the page), as the water front reaches the
  runner wedged on the bank, and the pose follows. Both are water, not the runner: the lead is a
  source of SWE inflow or disturbance those two maps have and the harness does not reproduce.
- **Wall distances in the pilot's view.** Segment frames carry the centreline, not the banks.
- **Rival ghosts from the racer** (#577 F).

## Sweep cost

The full sweep, `pnpm campaign --map all --sweep hour=0..23 --seeds 3`, is 600 runs (5 maps × 24
hours × cautious, racer and three novices; deterministic pilots run once per cell) and took
**6 min 44 s of wall time on 4 cores** (25 CPU-minutes). Lumber is 40 % of it, because it never
finishes and every run plays to its fifth death. Every meander, hydro and delta run finishes. On
glacial, 73 of 120 finish: novice seeds 1 and 2 die five times at segment 8 at almost every hour
(seed 0 gets past it), and the cautious pilot fails at 05:00. That is the glacial balance finding
the sweep was built to surface.
