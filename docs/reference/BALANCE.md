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
pnpm campaign --verify run.wsrun                      # re-simulate a recorded run, check its claim (RUN_RECORD.md)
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
| `--vehicle <v\|all>` | `runner`, `raft`, `kayak`, or `all` (every vehicle the baselines cover on the map). Default: the map's own — the raft on the delta (`allowedVehicles: ['raft']`), the runner elsewhere |
| `--hour <n>` / `--sweep hour=A..B` | launch hour, or one run per hour in the range (default 18) |
| `--seeds <n>` | seed indices for a seeded pilot (the novice); deterministic pilots run once per cell |
| `--set KEY=VALUE` | override a tunable for every run (repeatable) |
| `--out <dir>` | write each report, `summary.md`, `summary.json` (and `baseline-diff.md` with `--baselines`) |
| `--ghosts` | with `--out`: each run's `.wsghost` too |
| `--json` | print the reports instead of the table |
| `--workers <n>` / `--max-frames <n>` | pool size (default all cores) / per-run cap (default 60 000) |

`--set` writes a numeric field of `PHYSICS`, `MOVEMENT`, `RAFT`, `GENERATION`, `FLOATING_OBJECT`
(`constants/game.ts`), `VEHICLE_TUNING`, `WATER_PHYSICS`, `vehicleMode` (the raft's capsize and
reboard, `vehicles/vehicleMode.ts`), `SWIM` (the swim, beside it in `vehicles/vehicleMode.ts`) or `tide`
(`tide.amplitude`, a scale on every authored tide: 0 turns the tide off) (`report/tunables.ts`). The tables are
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
| `vehicleModes` | Raft runs (#624): `capsizes`, `cues` (capsize warnings raised), `uncued` (roll capsizes with no warning first), `reboards`, `portages`, `swimSec`; the campaign table's capsizes / portages columns |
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
| `racer` | Longer look-ahead, sprints the bar down, carries 16 m/s through the air where the river ahead drops no steeper than 1 m per m (holds 8 m/s over steeper drops, where carried speed overshoots the line), jumps authored gaps late. On gentle river (a drop of at most 0.15 m per m over the probe ahead) it takes the inside of a bend, 2.5 m at a full turn (`insideLine`), and taps the tuner's boost every 211 frames, the boost's 3.5 s cooldown and a beat (`boostEvery`). It never brakes on the flat. Ignores hazards. |
| `novice` | `cautious` through slower, noisier hands: a 15-frame reaction delay, a wandering heading, dropped forward input now and then, a timid sprint. Seeded (`math/random.ts`), so each seed is its own repeatable novice. |

On a raft run the same four names are paddlers (`pilots/raft.ts`). The raft turns its nose with a
one-sided stroke, pushes with both paddles, and A / D (`applyRaftSteer`) is a paddle-free shove
along the hull's own right axis (#617 A: it was world X, which on a reach running east shoved the
raft along the river into the next bank). Every stroke frame costs stamina and nothing regenerates for 0.4 s
after one, so a paddler strokes in a rhythm (`strokeEvery`), not with the key held. The view adds
the hull's `heading` and `yawRate` (a player watches the raft turn); the command adds `paddleL` /
`paddleR`.

| Raft pilot | What it is |
|------------|------------|
| `cautious` | Aims down the centreline, A / D toward the aim point, a stroke every 70 frames while slower than 2 m/s (the current at the hull counts), a one-sided stroke when the nose is 0.5 rad off. Brakes (S) short of a telegraphing hazard. |
| `centreline` | The same at 4 m/s, without the hazard hold |
| `racer` | Strokes on every 70-frame beat up to 6 m/s (more than a stroke every 70 frames can hold: about 4 m/s), ignores hazards. 70 is the fastest rhythm stamina sustains: at 45 frames it ran dry within 8 s and could not turn off a bank |
| `novice` | `cautious` with a reaction delay, one stroke in five missed, a 1.2 m dead band, and a wrong-way steer now and then; seeded. It does not know the river: it never takes a portage |

Every raft pilot takes a portage the HUD offers when `takePortage` is set (the cautious pilot's
default: it carries the raft past the delta's segment 11, Washout Fork; the racer and novice run the water).
After a capsize (#624) every pilot does what a player has to: `swimToRaft` swims at the hull, the stick
toward it and the stroke held, and holds Jump to climb aboard once the HUD says it is in reach.
Progress toward the aim is measured along the aim, the current at the hull included by the same
measure (it used to be the hull's speed, so a racer caught in an upstream eddy in segment 14 felt fast
enough and sat there for 90 s).

On a kayak run the names are paddlers too (`pilots/kayak.ts`). Each ferries toward an aim down the
centreline, one blade to bring the nose round and both to make way, edges into its turns, goes
round the rocks it can see, and snaps the roll when the HUD asks. Carried round in a whirlpool for 8 s, each
stops steering and pulls both blades until it is 25 m clear (#660): a paddler who goes on pacing themselves at 3 or
4 m/s orbits the Hydro Dam's Vortex Chamber for good, and one who paddles hard breaks out.

| Kayak pilot | What it is |
|-------------|------------|
| `cautious` | Holds 3 m/s and back-paddles 1 m/s over it, ducks into an eddy where it sees one, takes a portage on offer |
| `centreline` | 6 m/s, no eddies, straight at the rocks |
| `racer` | 9 m/s, never checks its speed, looks further ahead, goes straight at the rocks |
| `novice` | 4 m/s through a reaction delay, now and then leaning the wrong way, no eddies; seeded |

A spec can turn the player's assists on for one run (`assists: { nonLethal: true }`; the report's
`assistBits` says what the run carried). Baselines run unassisted and store no `assists`;
`hazardAssist.campaign.test.ts` (#610) is the assisted check: a novice under the non-lethal assist
meets every shipped hazard at an hour it is live and still finishes.

Any report can carry its run's `.wsghost` (`exportGhost`, `--ghosts`; `report/pilotGhost.ts`): it
plays in the browser with `?replay=` and in Node through the ghost pilot, and says which pilot
drove it (`pilot`), so a pilot ghost is never taken for a player's. A pilot decides every frame and
the ghost keeps one input row and one heading per 10 Hz window, so the replay is the run a human
ghost's replay is: the same finish, splits within a few percent (about 6 % for the racer, whose
one-frame boost taps replay up to five frames late inside their window).

## Baselines and the rule for gameplay PRs

`verification/campaign-baselines/<map>-<vehicle>-<pilot>-h<HH>.json` holds the resolved spec (every
default filled in, the vehicle too) and what the run read, for the 5 maps × the runner × cautious,
racer and novice, the delta's raft × the same three, and the 5 maps × the kayak × the same three
(#659), each at 06:00, 14:00 and 18:00 (`BASELINE_HOURS`; 99 files). On 4 cores the 99 runs take
about 5.5 minutes of wall time. The CI's `Headless campaign` job runs `pnpm campaign --baselines --out campaign-reports`,
which fails on:

- a pilot that finished a map and no longer does (with where it last died);
- a finish time more than 5 % away from the baseline;
- any change in deaths, deaths by segment, respawns, furthest segment, stop reason or hazard counts
  (a run is deterministic: a change is a change in the game, never noise);
- any broken balance rule (below), over the committed baselines and, with `--write`, over the new.

Each change is one line, for example
`glacial/racer: timeSec 102.05 → 118.933 (+16.5 %, tolerance 5 %)` (what `PHYSICS.GRAVITY` −20 → −23
reads). The table and the diff go to the job summary, the reports to the `campaign-reports`
artifact. On a pull request from this repository that changes a baseline figure, the `campaign`
job also keeps the diff in one comment (#668 C).

**A PR that changes gameplay** (a constant, a vehicle step, a map) re-records the baselines in the
same PR (`pnpm campaign --baselines --write`) and puts the before / after tables in its
description. The baseline diff in review is the change's measured effect. The same command
rewrites `SIM_FINGERPRINT` (`experience/simFingerprint.generated.ts`), the gameplay tables'
fingerprint a page's `.wsrun` claims; `simTunables.test.ts` fails while it is stale
([`RUN_RECORD.md`](./RUN_RECORD.md), *The sim fingerprint*).

## Acceptance: the balance rules (#617)

`balanceRules` (`report/baseline.ts`) checks a set of baselines and `pnpm campaign --baselines`
fails on any line it returns (`balance-rules.md` in `--out`, and the job summary):

| Rule | Where |
|------|-------|
| Every **cautious** baseline finishes, unless `CAUTIOUS_UNFINISHED_ALLOW` names it with a reason | every map × vehicle × hour |
| The allow-list only shrinks: at most `CAUTIOUS_UNFINISHED_CEILING` entries (now **0**: the list is empty), and an entry that names no such baseline, no cautious one, or one that finishes now is itself a failure | — |
| The **racer** finishes in at most 0.9 × the cautious time (`RACER_TIME_RATIO_MAX`: at least 10 % faster) | per map, vehicle and hour |
| The **novice** dies at least as often as the cautious pilot | per map, vehicle and hour |
| No raft **capsize on a roll without a cue first** (`vehicleModes.uncued` is 0, #624): the HUD's capsize warning and its caption come before every avoidable capsize. A hazard's impulse is not avoidable on its own and has its telegraph | every raft baseline |

A map that a cautious pilot can no longer finish goes on the list with its reason, in the PR that
breaks it, and the ceiling goes up there in review. Lowering the ceiling is how the list shrinks.

## Current numbers

A clear day (`temperature 0`, `snowpackIndex 0.3`), medium SWE, the page's own level bodies, the
runner on every map and the raft on the delta. Finish time at 06:00 / 14:00 / 18:00, deaths in
brackets with their segments:

| map | pilot | 06:00 | 14:00 | 18:00 |
|-----|-------|-------|-------|-------|
| glacial | cautious | 1:30.8 (1: seg 9) | 1:38.5 (1: seg 9) | 1:39.8 (1: seg 9) |
| glacial | racer | 1:21.5 (1: seg 9) | 1:25.3 (1: seg 9) | 1:20.3 (1: seg 9) |
| glacial | novice | 1:30.1 (1: seg 9) | 1:54.2 (2: seg 8, 11) | 1:31.8 (1: seg 9) |
| lumber | cautious | 1:37.0 | 1:42.4 | 1:52.4 |
| lumber | racer | 1:24.8 | 1:25.9 | 1:22.4 |
| lumber | novice | 1:38.2 | 1:44.4 | 2:08.7 |
| meander | cautious | 5:46.7 | 5:58.3 | 5:56.1 |
| meander | racer | 4:12.8 | 4:26.8 | 4:16.8 |
| meander | novice | 5:52.1 | 6:14.1 | 6:09.5 |
| hydro | cautious | 2:00.4 | 2:18.0 | 1:53.3 |
| hydro | racer | 1:37.8 | 1:47.9 | 1:36.2 |
| hydro | novice | 1:58.5 | 2:20.9 | 1:56.3 |
| delta | cautious | 3:39.5 | 3:57.9 | 3:37.9 |
| delta | racer | 2:53.3 | 2:56.7 | 2:39.1 |
| delta | novice | 3:53.8 | 4:10.6 | 3:49.6 |
| delta (raft) | cautious | 10:06.5 (4 capsizes, 1 portage) | 10:10.2 (7 capsizes, 1 portage) | 10:19.1 (16 capsizes, 1 portage) |
| delta (raft) | racer | 7:42.8 (11 capsizes) | 7:36.0 (6 capsizes) | 7:57.5 (9 capsizes) |
| delta (raft) | novice | 11:42.6 (5 capsizes) | 11:17.8 (1 capsize) | 11:56.6 (2 capsizes) |

Every run finishes. Racer ÷ cautious time runs from 0.72 (meander 18:00) to 0.90 (glacial 06:00: 0.897 against the rule's 0.9).

The delta's mouth follows a tide (#624 B: `tide { amplitude 0.35, periodHours 12.42, phaseHour 6 }`,
segments 15–21 `tidal`), so the delta rows moved by a few seconds at every hour; `--set
tide.amplitude=0` gives back the reports from before the tide, byte for byte but for `overrides`.
Every raft capsize is swum back from: capsizes equal reboards in every raft baseline, none ends a
run, and none came without a cue (`uncued` 0). Before #624 the raft's tip was a silent teleport to
its last safe position (`raft-tip`): 5 for the cautious pilot, 24 for the racer and 7 for the novice
at 18:00.

The dam over the day (`--map hydro --pilot cautious,racer --sweep hour=0..23`, re-run after #660):
1:53–2:01 for the cautious pilot at every hour but 14:00, where the release telegraphs and it
holds for the surge (2:18.0; 2:01.3 at 15:00). The racer takes 1:34–1:38, and 1:47.9 and 1:43.2 at 14:00
and 15:00. Nobody dies to it at any hour.

What these say:

- **Lumber Flume ends at its segment 15** ("Meander Handoff", `journeyComplete`, #617 B.1). Before,
  no segment set it: the treadmill ran on into the meander's progression and procedural segments
  and no run could finish. The deaths past segment 35 that ended every run (#617 B.2) were the
  respawn, not the river: the furthest checkpoint behind a wipeout at global segment 40 was
  lumber's own segment 11, recycled off the treadmill 29 segments back, so the respawned runner
  landed in empty space and died again. `resolveRespawnSegment` now respawns at the segment it
  entered when the best checkpoint is more than `RESPAWN_MAX_SEGMENTS_BEHIND` (4) back — the
  treadmill keeps 7 — a fix in the frame, on the page as here.
- **Glacial segment 9 kills almost everyone once**, a death above the vertical envelope (the runner,
  airborne, overshoots a steep tube); at 14:00 the novice dies at 8 and 11 instead. Every pilot respawns and
  finishes.
- **The runner's air speed is the speed cap.** Ground speed sits near 9 m/s, so sprint buys
  little. What makes a run fast is carrying speed through drops (doing that over a drop steeper
  than about 1 m per m kills), cutting the inside of gentle bends and the tuner's boost on the flat;
  cut corners and boosts over steep water threw the racer off lumber's flume intake.
- **The delta raft floats, drifts and finishes** (#617 A). It never left segment 0 before, on the
  page as here, for six stacked reasons, each fixed in shared code (page and headless):
  1. *The force was scaled for the wrong body.* The page's hull is two density-1 cuboids, 2.568 kg
     (its declared 150 kg never reached Rapier), and the water force
     (forces.cpp, for a 150 kg raft) reached it through `WATER_FORCE_IMPULSE_SCALE` 0.001: buoyancy
     lost to gravity and the hull sat on the bed. It is now `RAFT_WATER_IMPULSE_SCALE`, the body /
     model mass ratio times the game / real gravity ratio, on every path; the hull floats about
     4 % submerged.
  2. *Damping ate every stroke.* Rapier linear damping 2.0 → 0.05; water drag is the resistance.
     The bob is damped by the water instead (`HEAVE_DAMPING`), or the stiff buoyancy bounced the
     hull like a ball.
  3. *The hull gripped the gravel.* The delta's riffles carry 0–0.3 m of water at the cold hours and
     a gripping hull stopped dead on the first; it now skids (`HULL_FRICTION` 0, `Min` combine).
  4. *A level raft read as capsized.* The tip check took Euler angles in XYZ order, where a level
     raft yawed past 90° reads as rolled 180°: it reset the raft at every bend. Now YXZ.
  5. *Impacts fed themselves.* The impact check measured the step's change of velocity from before
     its own bounce, so each bounce triggered the next: an airborne hull spun up to 50 rad/s.
  6. *Drag set both grip and speed.* One coefficient sets how hard the current pulls and how fast
     paddling drives the hull (both ∝ Cd · speed²). At a blunt body's 0.47 the raft held in every
     riffle; at 0.03 the delta's 0.3 m/s current no longer moved it. At 0.12 with paddle thrust
     180 it drifts on the current alone (`raft.campaign.test.ts`: afloat, downstream at 10 s,
     more than a metre down by 40 s) and paddles to about 4 m/s.

  Not a segment in 10 s on the current alone, as the issue first asked: the delta's current is
  capped near 0.3 m/s (`flowCap`) and a segment is about 100 m. And on the campaign's cold day
  the water at the spawn runs *upstream* (the routed stage is below rest, about −0.13 m, and the
  riffles drain back), so the raft drifts back until it paddles. The raft is slow: 8–13 minutes
  down the delta, against the runner's 3–4.
- **The raft has nothing that rights it** (#657, open). Once something starts it rolling the roll goes on at a
  steady rate, in open water with no contact, until it tips; the righting torque only acts past 45°, about one
  world axis. A pilot that let go or paddled when the HUD said "Capsizing — paddle to level" hung at 50–70°
  and stalled. Floating debris now starts more of those rolls, so the racer and the cautious pilot capsize more
  often than before #657. Every capsize still has its cue and is climbed back from.
- **`PHYSICS.RIVER_FLOW_FORCE` does not reach the runner**: 14 → 20 leaves every baseline
  unchanged.

### What #657 changed

The headless level is now the page's own (`LevelPhysicsPlan`, SYSTEMS.md, *Level Physics*), so the harness sees what
it used to leave out, and `SIM_FINGERPRINT` moved: it also hashes the plan format (`PLAN_VERSION`) and the Rapier
build (`RAPIER_BUILD`). Every baseline and rival was re-recorded. What moved the numbers:

- **Floating debris** is in the headless world too. It is most of the change on the raft. The raft
  pilots see it as a player does and steer round it (`steerClear`, `pilots/raft.ts`).
- **Every solid rock** counts. The page kept 16 obstacle colliders at a time; that cap is gone.
- **Seams are closed.** A floor starts with a collar (`floorCollar.ts`), so a runner beside a glacial tube's mouth
  rides into the tube instead of falling past it. That removed glacial's deaths at segments 2, 3 and 12, and most
  of its time.
- **A respawn stands on the bed** (`respawnPoint`). It used to start *under* the floor of a tube and slide down the
  outside, which counted as a finish.
- **Page and harness agree on every map.** The meander is pinned frame by frame (`headless.campaign.test.ts`); the delta
  runner, hydro, glacial and lumber are pinned to the page's splits, SWE checksums and final pose, all `===`
  (`browserPins.campaign.test.ts`). Glacial and lumber used to part from the page, which looked like water
  (#617 D.2) and was the level: bodies one side had and the other did not.
- **The deterministic Rapier build** rounds differently from `-compat`, which moves every chaotic run a little.

### What #660 changed

The Hydro Dam's whirlpools (segments 5 and 6) pull in a headless run too. They were a React component's `useFrame` on the
page, so the harness and these baselines raced a river without them; now they are the `vortex` system on SimCore. The page's
river did not get harder: the numbers had been too good. Only hydro moved.

| vehicle | pilot | 06:00 | 14:00 | 18:00 |
|---------|-------|-------|-------|-------|
| runner | cautious | 1:57.5 → 2:00.4 | 2:20.1 → 2:18.0 | 1:54.8 → 1:53.3 |
| runner | racer | 1:38.8 → 1:37.8 | 1:48.4 → 1:47.9 | 1:38.4 → 1:36.2 |
| runner | novice | 1:55.0 → 1:58.5 | 2:22.6 → 2:20.9 | 1:57.0 → 1:56.3 |
| kayak | cautious | 3:50.4 → 5:09.0 | 3:50.6 → 4:13.6 | 3:28.9 → 4:02.5 |
| kayak | racer | 2:56.8 → 3:07.4 | 2:24.5 → 2:41.5 | 2:45.2 → 2:56.3 |
| kayak | novice | 3:25.5 → 4:23.8 | 3:22.6 → 3:44.7 | 3:21.7 → 4:02.7 |

Finish times, before → after.

The kayak pays most, because it floats in the pull. The racer no longer dies at 14:00 there.

## Expedition: can every river be run? (#684)

An expedition's rivers are drawn, not authored, so the lab answers for all of them at once: which
rule makes which river is in [`EXPEDITION.md`](./EXPEDITION.md).

```bash
pnpm campaign --expedition --seeds 200                      # both channels of every fork through the validators, the novice down one per seed and depth
pnpm campaign --expedition --seeds 10 --from-seed 190       # a part of that sweep
pnpm campaign --expedition --seeds 20 --depths 7..10 --vehicle raft
pnpm campaign --expedition --whole --seeds 4                # whole expeditions, until warmth or time is gone
pnpm campaign --expedition --script run.json --seconds 1200 # the racer's run as an input script, for the page's twenty-minute gate
```

A run is one reach, started as the mode starts it at that depth and finished when the vehicle
crosses the next fork with warmth and time left. The vehicles go in turn. The sweep exits 1 on a
reach the validators refuse or a depth under its floor (`FINISH_FLOORS`): 95 % at depths 1–3, 90 %
at 4–6, 80 % from 7.

200 seeds, 2,000 runs, rules version 1. Every one of the 3,800 rivers behind them passed the
validators; 1,941 runs finished (97 %). *Warmth left* and *time left* are at the fork, of the full
reserves a run alone starts with.

| depth | finished        | floor | runner | raft  | kayak | time | wipeouts | warmth left | time left |
|-------|-----------------|-------|--------|-------|-------|------|----------|-------------|-----------|
| 1     | 200/200 (100 %) | 95 %  | 66/66  | 67/67 | 67/67 | 5:13 | 0.01     | 0.51        | 132 s     |
| 2     | 199/200 (100 %) | 95 %  | 66/67  | 66/66 | 67/67 | 4:01 | 0.02     | 0.91        | 114 s     |
| 3     | 195/200 (98 %)  | 95 %  | 67/67  | 62/67 | 66/66 | 4:01 | 0.04     | 0.75        | 99 s      |
| 4     | 197/200 (99 %)  | 90 %  | 65/66  | 66/67 | 66/67 | 3:54 | 0.02     | 0.94        | 96 s      |
| 5     | 191/200 (96 %)  | 90 %  | 64/67  | 60/66 | 67/67 | 3:56 | 0.07     | 0.84        | 82 s      |
| 6     | 198/200 (99 %)  | 90 %  | 66/67  | 66/67 | 66/66 | 3:57 | 0.01     | 0.93        | 84 s      |
| 7     | 196/200 (98 %)  | 80 %  | 66/66  | 63/67 | 67/67 | 3:59 | 0.01     | 0.49        | 74 s      |
| 8     | 189/200 (95 %)  | 80 %  | 62/67  | 60/66 | 67/67 | 4:00 | 0.04     | 0.87        | 69 s      |
| 9     | 188/200 (94 %)  | 80 %  | 61/67  | 61/67 | 66/66 | 4:05 | 0.06     | 0.73        | 64 s      |
| 10    | 188/200 (94 %)  | 80 %  | 55/66  | 67/67 | 66/67 | 4:00 | 0.02     | 0.87        | 70 s      |

Of the 59 that did not finish, 57 ran out of time and 2 of warmth (a raft in the narrows at depth 3,
three wipeouts each); 42 were in the reach's last two segments. They are 28 runners, 29 rafts and 2
kayaks, most in the long way and the narrows (17 each). What a raft loses its time to is the swim: a
capsize at a chute throws the player clear, and in 21 of the 667 raft runs they were over a minute
in the water in all, 12 of which did not finish. A hundred runs took about ten and a half minutes on
two workers.

Whole expeditions, the novice alone at both the river and the choice of channel, on four seeds. The
sweep above starts each reach fresh; here what is spent stays spent.

| vehicle | runs | depth min / median / max | length | wipeouts | cold | out of time | cut |
|---------|------|--------------------------|--------|----------|------|-------------|-----|
| runner  | 4    | 3 / 9 / 12               | 19:24  | 0.0      | 1    | 3           | 0   |
| raft    | 4    | 14 / 16 / 16             | 90:00  | 0.0      | 0    | 0           | 4   |
| kayak   | 4    | 15 / 18 / 22             | 65:22  | 0.0      | 1    | 3           | 0   |

*Cut* is the 90-minute cap: the novice's raft had warmth and time to spare on every seed when it was
stopped, so a raft expedition is as long as its player likes. What would shorten it is
`RESERVES.time.pace.raft` (EXPEDITION.md). The runner at depth 3 (seed 1) took the ice twice running
and froze: the launch reach is glacial already.

## The Workshop's Verify river (#611 B, inline since #658 C)

Verify runs the same harness on the river being edited: `createHeadlessRun` takes `river` (a
`UserRiver`, the edited `LevelData`) as well as a map id, and `src/workshop/verify/verifyRiver.worker.ts`
calls `runReport` with the novice pilot in a module worker, on the WASM pair the page already ships
(`loadWatershedNativeWithRetry`). The worker is the one page module allowed to import
`src/sim/headless/` (`HEADLESS_IMPORTERS` in `scripts/check-dependency-direction.mjs`); it is lazy,
about 500 kB, and not precached (`PRECACHE_OPT_IN`), so a Workshop that has never been online cannot
verify, or share.

- **It follows the draft** (`useVerifyRiver.ts`). One second after the last edit the draft is validated
  and run; an edit in the meantime terminates the run it made stale. An answer belongs to a river's
  content hash and the run is deterministic, so undoing back to a verified river answers at once.
  **✓ Verify river** runs it again by hand.
- **The line it took** is in the viewport (`VerifyRibbon.tsx`): a ribbon per attempt, a clickable marker
  at each fall and where the run ended. It comes from `runReport`'s opt-in `tracePath`, whose points
  are places on a segment (index, path t, lateral, rise), not world metres. Baselines never carry it.
- **Green** means the novice finished the draft exactly as it is now (`greenVerify`). Share is closed
  until then; see [`SHARING_AND_HISTORY.md`](./SHARING_AND_HISTORY.md).
- `verifyRiver.campaign.test.ts` pins that a blank river and a reshaped one finish, and that tracing
  changes nothing else in the report.

**The Workshop's river is laid out as the game's** (#668 D). The treadmill never reads
`world.track.waypoints`: each segment follows the one before it by meander and drop.
`systems/map/riverLayout.ts` is that for a whole level, and the viewport, the placement gizmo,
Verify's line, the live preview and the share card all draw from it
(`riverLayout.campaign.test.ts` compares it with the treadmill's segments). A copied campaign
map's pre-roll, which a player river never builds, is drawn upstream of segment 0.
The one exception is `?seed=`: the layout follows the page's seed, but Verify always runs the
default one, which is what a shared river is played with. On a seeded page its line and verdict
are not about the river on screen.

## River Stones from a report (#611 A)

`src/systems/journey/stones.ts` is a pure function of a run (splits, hazards survived, assists,
daily streak), so `stonesReport.campaign.test.ts` prices a novice campaign from its `RunReport`s.
Every unlock is cosmetic or access (skins, paddles, sky variants, Workshop prop packs, raft on every
map): no stat changes, so the baselines do not move.

## The browser raft (#617 A.3, #668 C)

The page has one raft since #682 (an ordinary run used to step it in a Rapier worker), and it is pinned to
this harness exactly:
`pnpm test:input-smoke:raft` runs it down the delta's first reach and re-simulates the page's
`.wsrun` in Node to the same splits and SWE checksums. `pnpm test:replay-smoke` replays its ghost
too. That replay once parted after 12 s; it has not reproduced since, and the cause was never found.

## What it does not cover yet

- **Water latency.** In an ordinary run the water force lands a frame after it was sampled (the sim
  worker computes it); here, and in every scripted, league or race run, it lands the same frame.
- **Wall distances in the pilot's view.** Segment frames carry the centreline, not the banks.
- **Rival ghosts from the racer** (#577 F).

## Sweep cost

The full sweep, `pnpm campaign --map all --sweep hour=0..23 --seeds 3`, is 600 runs (5 maps × 24
hours × cautious, racer and three novices; deterministic pilots run once per cell) and took
**6 min 44 s of wall time on 4 cores** (25 CPU-minutes) before #617. Lumber was 40 % of it,
because it never finished and every run played to its fifth death; it now finishes in under two
minutes. Every meander, hydro and delta run finishes. On
glacial (counted before #657, which made it faster and less deadly), 73 of 120 finish: novice seeds 1 and 2 die five times at segment 8 at almost every hour
(seed 0 gets past it), and the cautious pilot fails at 05:00. That is the glacial balance finding
the sweep was built to surface.

## Bundled racer rivals (B.1)

With no personal best and no rival of the player's own, the racer pilot's ghost is the rival
(amber body). Regenerate after a gameplay change that moves the racer's line:

```bash
pnpm campaign --map all --vehicle all --pilot racer --hour 6 --out /tmp/rivals --ghosts
node scripts/pack-rivals.mjs /tmp/rivals     # → public/rivals/<map>-<vehicle>.wsghost.z (deflate, precached)
```

`bundledRival.ts` loads it per map × vehicle; `judgeStoredRival` judges it like any ghost, so a
different launch hour, hydro set, conditions or assists withholds it with the usual banner (the
files are recorded unassisted at hour 6). The ghost recorder keeps 5 minutes (`GHOST_MAX_SAMPLES`), so the
delta raft run (463 s) has no bundled rival; `pack-rivals` skips any run that long. The page reads a run's time
and splits from the same recorder, so **any run past 5 minutes is recorded as 5:00** (open, #680).
