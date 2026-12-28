# Ghost League — splits, results, rival (#375 Phase A–C)

The local half: no accounts, no server, works offline. The online boards (#660) are
[`LEAGUE_SERVICE.md`](./LEAGUE_SERVICE.md); a rival raced from a board goes through this same path. Builds on the Phase A+B ghost system from
#357 (`src/systems/ghost/`): local PB ghost, `.wsghost` export/import, HUD
time-delta.

## Clock

Splits and the finish time are both read off the **ghost recorder's own
sample clock** (`GhostRecorder.getGhostElapsedMs()` — `sampleCount / 10 Hz`),
not a separate wall-clock timer. Recording freezes on wipeout/pause (see
`useExperienceLifecycle`'s `tickGhostRecording` gate), so a split or finish
time read any time after a run ends is stable without extra bookkeeping.
Precision is one sample interval (100 ms).

## Checkpoint splits (`RunSplitEntry`, in `ghostCodec.ts`)

```ts
interface RunSplitEntry {
  segmentIndex: number;
  tMs: number;   // elapsed run time at the checkpoint
  speed: number; // vehicle speed at the checkpoint (m/s)
}
```

`SplitRecorder.ts` listens for the `segment-enter` window event and records
one split per segment — first entry wins; re-entering a segment (e.g. after a
checkpoint respawn) never overwrites it. Splits reset on `watershed-run-reset`.
`segment-enter` fires when the camera reaches the segment (it used to fire on
generation, ~150 m ahead), so splits recorded before that change are offset by
a few segments against newer runs.

## `.wsghost` file version

`GHOST_CODEC_VERSION` (in `ghostCodec.ts`) doubles as the `.wsghost` file
format version:

| Version | Adds |
|---------|------|
| 1 | Pose payload only (7-float delta-encoded samples, base64). |
| 2 | Optional `splits: RunSplitEntry[]`. The pose encoding is unchanged, so a v1 file is a valid v2 file with no splits. |
| 3 | Optional `launchHour`, `hydroEventHash`, `qualityPreset` (#391). |
| 7 | An edge-angle channel for the kayak (#659): payload layout 7, 16 floats a sample. Written only when a sample has an edge; other runs keep the layout 4 payload byte for byte. A kayak ghost races kayak runs only (`vehicle_mismatch`). |

`importGhostFromJson` accepts `codecVersion <= GHOST_CODEC_VERSION` — only a
file *newer* than this build understands is rejected. A malformed `splits`
entry (wrong shape, negative `tMs`) fails import with `invalid_format`.

## PB commit — why it's synchronous, not an effect

`runFinish.ts`'s `commitTimedFinish(runKey)` runs **inline** at the two
`setJourneyComplete()` call sites (`TrackManager`'s `onSegmentEnter` and
`useExperienceWorld.performSeamlessMapHandoff`), not from a `useEffect`
reacting to `isJourneyComplete`. `PersistenceSystem`'s cache is a plain module
object, not Zustand state — a component that renders on
`isJourneyComplete === true` and calls `getRunBest()` would otherwise race an
effect-based commit and could paint stale (pre-commit) data on its first
frame. Calling it synchronously before the Zustand flip removes the race:
by definition nothing can render before that plain function call returns.

`commitTimedFinish` is idempotent per run (guarded, reset on
`watershed-run-reset`) and returns a `RunFinishSummary` snapshot — this run's
time/splits **and** the PB as it stood immediately before this run
(`previousBestTimeMs` / `previousSplits`). The results screen
(`RunResultsPanel.tsx`) diffs against that snapshot rather than re-reading
`getRunBest()` after the commit already overwrote it — otherwise "this run
vs PB" would trivially show zero delta on every new-PB run.

A DNF (wipeout) never calls `commitTimedFinish` — no time PB is set — but
`SplitRecorder.getRecordedSplits()` still holds whatever was recorded before
the wipeout froze it, which is what the results screen's DNF row reads.

## Rival ghost (Phase C)

One imported rival ghost per map, stored in `PersistencePayload.rivals`
(`PersistenceSystem.getRivalGhost` / `setRivalGhost` / `clearRivalGhost`).
Loaded via PauseMenu's **LOAD RIVAL** button (any `.wsghost`, validated
against the active map) or a same-origin `?ghost=<url>` query param
(`rivalGhostUrl.ts`).

`?ghost=` is opt-in sharing, never a boot dependency:

- Relative or same-origin URLs only (cross-origin is ignored).
- HTTP 404, network failure, or invalid JSON is **silent** — the game starts without a rival.
- A `.wsghost` proves nothing about its time. The boards rank `.wsrun` records, which are
  re-simulated ([`RUN_RECORD.md`](./RUN_RECORD.md)).

`GhostReplayer.tsx` renders the PB ghost (cyan, `#7ec8ff`) plus the rival
ghost (amber, `#f5a623`) when one is loaded — capped at these two bodies.

## Fairness metadata (codec v3 / #391 Phase B)

`.wsghost` v3 adds optional `launchHour`, `hydroEventHash`, and `qualityPreset`.
v1/v2 files still import. A different hour or hash is refused — see
*Fairness gate* below; the results panel names the hour/hash and can blame a lost split on the hydro event that
owns that segment ("you lost 1.4s at the dam pulse, not at the shelf").

| Version | Adds |
|---------|------|
| 1 | Pose payload only (7-float delta-encoded samples, base64). |
| 2 | Optional `splits: RunSplitEntry[]`. |
| 3 | Optional `launchHour`, `hydroEventHash`, `qualityPreset`. |

## Fairness gate (#438 E1)

A ghost races only on the river it was recorded on. `judgeGhostFairness`
(`hydroFairness.ts`) compares the live run (`currentRunFairness()` in
`raceFairness.ts` — the **selected** map's `hydroEvents`, launch hour,
quality) against a ghost:

| Ghost vs this run | Verdict | Effect |
|---|---|---|
| Different `launchHour` | `refused` (`hour_mismatch`) | Not raced |
| Same hour, different `hydroEventHash` | `refused` (`hydro_mismatch`) | Not raced |
| Missing hour/hash (v1/v2 file, or a PB saved before #438) | `unverified` | Raced, labeled |
| Different `qualityPreset` only | `match` | Raced; results panel labels it |

Where it bites:

- **PauseMenu LOAD RIVAL** passes the live fairness to `importGhostFromFile`;
  a refused file is not stored and the menu prints the reason
  ("Rival refused: rival was H06:00 — you launched H14:00"). The menu also
  shows `RACING H14:00 LUMBER · hydro 1a2b3c · high` and the stored rival's
  hour/hash.
- **`?ghost=`** still imports by map id only and stays silent on 404 — the hour
  can still change after boot (StartMenu), so the gate runs at use time.
- **`GhostReplayer`** withholds a refused PB or rival body.
- **`GhostFairnessBanner`** (HUD, ~6 s at run start and on resume) says
  "RACING H14:00 LUMBER" and, when a ghost was withheld,
  "PB was H06:00 — you launched H14:00 — ghost hidden".
- **`RunResultsPanel`** shows this run's hour/hash/quality, marks a refused
  rival `RIVAL (REFUSED)`, and names why.

The PB now records its river: `RunBest.launchHour` / `RunBest.hydroEventHash`
(persistence schema, optional) are written by `commitTimedFinish` on a new PB
and cleared when a later PB omits them.

## Sharing

**EXPORT .WSGHOST** downloads `<map>_H<hour>.wsghost`. **COPY LINK** copies
`<origin><path>?map=<map>&hour=<hour>&ghost=./<map>_H<hour>.wsghost` — host the
exported file next to the build and the link races that ghost at that hour.
No backend, no compression (the delta-encoded payload is already small; measure
before adding a library).

## Verifiable runs (`.wsrun`, #642 A)

A `.wsghost` shows a run; it cannot prove one. The online league's first phase adds a second,
separate file, `.wsrun`: every sim step's input and camera, the setup and build, and a claim
(finish, splits, SWE checksums, final pose) that `pnpm campaign --verify` re-simulates headless
and compares exactly. Only fixed-clock runs (scripted / replay pages, headless) record today;
see [`RUN_RECORD.md`](./RUN_RECORD.md) for the format and what a played run still needs.

## Results screen

`RunResultsPanel.tsx`, mounted inside `GameHUD`'s wipeout and
journey-complete overlays. Split rows are colored against the *previous* PB
split at the same segment: gold = new best, green = tied, red = behind, gray
= no reference (first time reaching that checkpoint). Buttons export the
current run as `.wsghost` and copy the split table as plain text.
