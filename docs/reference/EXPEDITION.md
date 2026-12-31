# Expedition — a river with no end (#684)

Launch from a seed. Every reach ends in a wide pool with two ways out of it, each with a card that
says what is behind it. The one you steer into is the river you get. Warmth and time carry over;
running out of either ends the run, and the score is the depth.

Start menu → EXPEDITION, any vehicle. `?map=expedition&seed=<n>` is the same river without the panel.

## Changing the river

Everything a designer turns is in **`src/systems/expedition/expeditionTables.ts`**, as data:

| Table | What it says |
|---|---|
| `DIFFICULTY` | The one number of a depth: 0.12 at the launch, half of the way to 1 nine reaches on, never past it |
| `BIOME_STAGES` | The campaign's biomes, source to delta, one stage a depth, then round again |
| `BEATS` | What a segment of each beat (approach, chute, fall, recovery, narrows, braid, pool) looks like when it is easy and when it is hard |
| `CHARACTERS` | The five kinds of channel (the drop, the long way, the ice, the boulders, the narrows): the beats each strings together, its forecast, its hazards, its chance of a cache |
| `HAZARD_CHANCE`, `HAZARD_RULES`, `CACHE_CHANCE`, `COLD`, `SLIP` | What is on the water |
| `SQUEEZE` | Biomes with no room for still water: the slot canyon is 24 m across whatever a level says, so only narrows and chutes are in it and the rest of the reach is in the biome it opens into |
| `LAUNCH` | A seed's day: hour, air, snowpack, weather. The river is snowmelt: under about 6 °C it stands still, and no boat gets down it |
| `RESERVES` | What warmth and time cost, per vehicle, and what a pool, a cache and a wipeout do to them. `time.spare` is what a launch has in hand: about 350 m of river in each vehicle |

A span `[easy, hard]` is walked by the channel's difficulty, so a depth has one number and not ten.

**A change here is a new river for every seed**, so it takes a new version: bump
`EXPEDITION_VERSION` (`expeditionVersion.ts`) in the same change. The version is in every random
stream, in the run key (`expedition~v1:12345`) and in a run record's map revision, so an old seed,
an old best and an old `.wsrun` never quietly come to mean another river.
`generateReach.test.ts` holds a digest of what the version draws and fails when that moves alone.

Then prove that the river can be run:

```bash
pnpm campaign --expedition --seeds 200                       # every reach validated, the novice down one per seed and depth
pnpm campaign --expedition --whole --seeds 4                 # whole expeditions until warmth or time is gone
EXPEDITION_ROUTE_WRITE=1 pnpm test:campaign expeditionRoute  # record the committed run again (its script)
pnpm campaign --record-route --write                         # and its .wsrun
```

The floors (`FINISH_FLOORS`, `sim/headless/campaign/expeditionJob.ts`) are 95 % of the novice's
runs at depths 1–3, 90 % at 4–6 and 80 % from 7. The measured table is in
[`BALANCE.md`](./BALANCE.md), *Expedition*. CI runs three seeds; the wide sweep is run by hand.

## The generator

`generateReach(seed, depth, channel) → LevelData` is pure: 8 to 12 segments, a level like any
other, through the same validators as a player's river.

- `channelPlan.ts` draws **what** a channel is (character, beats, forecast, hazards, cache). Each
  thing drawn has its own random stream, so adding a draw to one never moves another. It knows
  nothing of how the player came, so both channels of a fork can be drawn before one is taken.
- `generateReach.ts` writes it out as segments.
- **The first two segments after a fork are the same under both channels.** They are longer than
  the treadmill looks ahead, so the river past the gates is there to be seen and gives nothing away.
- Segments author a **`grade`** (drop per metre) and not a `verticalBias`: a bias bends whatever
  pitch the last segment left, so a pool under a fall would be a ramp. The heading comes back to
  downstream too, so the river does not wander off (`stepGraded`, `MapSystem.generation.ts`).

## The run

| Module | Part |
|---|---|
| `expeditionRoute.ts` | The level that grows: the reaches taken, spliced, and the two shared segments past the next fork. Drops what is well behind |
| `expeditionRuntime.ts` (lazy) | The rules, stepped: reserves, caches, the fork, the end |
| `expeditionSimSystem.ts` | SimCore's `expedition` system, order 47: the entry's side of it |
| `expeditionRun.ts` | The `expedition` run slot: the view that everything else reads |
| `reserves.ts`, `expeditionLedger.ts` | What is spent; the best depths kept on the device |
| `experience/expedition/ExpeditionStage.tsx` (lazy) | The gates, and drawing the next fork in idle time |
| `ui/expedition/` (lazy) | The menu's panel, the reserves, the cards, the results with the route |

**The fork is a line across the pool.** The first step the vehicle is past it, the side of the
centreline it is on is the channel. A choice is therefore a function of the run: a `.wsrun` has no
field for it, and `pnpm campaign --verify` names the forks a record comes to.

**The treadmill waits** (`openEnded` in the map's row, `MapManager.hasChunk`): it appends nothing
past the level's last segment until a channel is taken. The two shared segments mean that it never has to
in practice (`expedition.campaign.test.ts`).

**Both channels are drawn in idle time** as a reach is entered (`prepareExpeditionFork`), minutes
before the vehicle is there. Segment meshes come from the sim worker as everywhere else. If the
idle callback never came, crossing the line draws them: the same river, a few milliseconds late.

**A wipeout** wakes at the last still water and costs 20 % warmth and 15 s, or the cache in hand.
**A pool** gives 30 % warmth back and the next reach's time. Under the non-lethal assist neither
reserve is spent; an assisted run keys apart, as everywhere (`expedition~v1~a3:…`).

An expedition is not a campaign map: `menuHidden`, not in the journey, no baselines, no daily, no
league board, and it cannot be raced (`race/raceRiver.ts`: the two would take different channels).

## Far from the launch

World coordinates are never shifted. At 20 km and 40 km out the same run keeps the same speeds and
distances with no extra wipeout, in every vehicle. What moves is the runner's idle vertical jitter,
from about 1.1 to 2.1 m/s² of sub-2 mm steps. An hour of the quickest pilot is about 40 km.

- `POSITION_SANE.xzMax` (`runnerAirControl.ts`), the bound that tells a run from a blown-up body, is
  60 km. It used to be 6 km, which stopped every vehicle dead there, seven reaches down.
- The HUD has a fixed z-index (`HUD_Z_INDEX`, `ExperienceUI.tsx`). drei's `<Html>` works it out from the
  camera's distance to the scene's origin, and past the far plane (1 km) that puts the HUD under the canvas.

## Gates

| Check | Holds |
|---|---|
| `generateReach.test.ts`, `expeditionRoute.test.ts`, `reserves.test.ts`, `expeditionLedger.test.ts` | The rivers' digest; validators; the shared approach; the splice; the arithmetic |
| `expedition.campaign.test.ts` | The side crossed is the channel, the treadmill never waits, what carries over, what a wipeout costs, how it ends |
| `verify/expeditionRoute.campaign.test.ts` | Two hundred seconds and two forks from a script; the committed `.wsrun`; a run verified to its own end |
| CI *Cross-arch verify* | `verification/fixtures/runs/expedition_forks.wsrun` on x64 and arm64 |
| CI *Expedition sample* | Three seeds to depth 10 against the validators and the floors |
| `pnpm test:input-smoke:expedition` | The same run on the page: the same splits, checksums and forks |
| `PERF_TRACE_MAPS=expedition pnpm test:perf-trace` | Twenty minutes on the page: heap, renderer resources and frame cost as they were at two, and the same place to the bit as headless |
| `ui/expedition/expeditionUi.test.tsx` | The panel, the cards, the reserves, the wipeout, the results |

## Not in it

Today's Expedition, River Stones for depth and "open this route in the Workshop" are stage C, not
started. There is no league board for depth.
