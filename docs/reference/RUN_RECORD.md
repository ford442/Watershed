# Run record — `.wsrun`, a run a machine can re-run (#642 A)

A `.wsghost` is what a run looked like: poses at 10 Hz, splits, the hour. Nothing in it can be
checked, because nothing in it produced the run. A `.wsrun` is what produced it: every sim step's
input, the camera the step read, the setup the run was created with and the build it ran on. Plus a
claim: the finish, the splits, the SWE checksums, the final pose. `pnpm campaign --verify` creates
the same run headless, steps it through the same inputs and compares what comes out with the
claim, exactly. This is Phase A of the online Ghost League (#642). The service, the boards and the
submit queue are Phases B–D, and none of them exists yet.

```bash
pnpm campaign --verify run.wsrun          # prints the run, the re-simulated outcome, the verdict
pnpm campaign --verify run.wsrun --json   # the verification as JSON (the input smoke reads this)
```

Exit 0 only for `verified`. A `mismatch` lists every difference, and a `refused` says why the
record cannot be checked on this build.

## What a record holds

| Field | What |
|-------|------|
| `format`, `version` | `"wsrun"`, 1. A newer version than this build reads is refused (`version_mismatch`). |
| `build` | `identity` (BUILD_IDENTITY: informational only, it carries a time and a nonce), `abi` (WASM_ABI_VERSION), `wasm` (WASM_BINARY_SHA), `sim` (the gameplay tables' fingerprint, below). |
| `setup` | `mapId` + `mapRevision` (FNV over the map's level, fallback, continuation, start, opening biome), `vehicle`, `launchHour`, `seed`, `quality`, `conditions` (the day: weather script, melt), `assists`, `journeyMode`, `loadoutId`, `placedCacheIds`, `river` (a player river's hash, else null). |
| `clock` | `stepMs` (the fixed 1/60 s step) and `commitEvery`: how many steps the recorder advanced per task. React commits a treadmill append between tasks, so the verifier steps on the same cadence (the smokes' `stepScripted(60)` is 60). |
| `respawns` | The step index of each wipeout-screen respawn (the score reset mid-run). The verifier respawns there. |
| `inputs` | The step log: base64url(deflate(bytes)), layout below. |
| `claim` | `steps`, `finishStep`, `timeMs`, `splits` (segment, ms, speed), `checksums` (SWE at each split), `finalChecksum`, `pose` (the body after the last step), `wipeout`. |
| `recordedAt` | Wall clock, informational. |

The claim is read by `currentRunOutcome` (`experience/runRecordFile.ts`). It is the same function the
verifier reads its re-simulation with, so the two sides cannot read a run differently.

### The step log (`systems/runRecord/`)

One row per run of identical steps. A row is the 11 float64s the sim reads that step: `moveX`,
`moveY`, `lookDX`, `lookDY`, `paddleL`, `paddleR`, `buttons` (the InputFrame) and the camera
quaternion (`x y z w`). Movement is camera-relative, so the camera is input. Rows compare bit for
bit (`Object.is`: −0 is not 0). Bytes (`runRecordCodec.ts`): magic `WSRN`, codec version, field
count, rows, frames, then per row a LEB128 count, a u16 mask of the fields that changed, and each
changed field's bits XOR the previous row's.

Decoding checks the structure (counts add up, every byte consumed) and the range: axes −1..1,
paddles 0..1, buttons an integer bitfield, look deltas finite, the camera a unit quaternion. An
input no device produces is refused as damage. It is never simulated.

### Size

| Input | Per minute (base64) |
|-------|---------------------|
| The keyboard smoke script (`meander_run.json`, 24 s) | 34 characters in all |
| The gamepad-shaped smoke script (analog wobble, 24 s) | 195 characters in all |
| A keyboard minute, a strafe every 4 s | < 600 characters |
| A minute of mouse look, yaw and pitch | ~140 KB |

A held key is one row however long it is held. A turning camera is not: its quaternion is new every
step at full precision, and the low mantissa bits are noise deflate cannot fold. Getting mouse look
to "a few KB a minute" means recording the look *deltas* and deriving the camera from them in the
step, as `InputLookApply` already does for the gamepad and touch. The verifier would then replay the
rig and need no quaternion. That change belongs to the league clock (below), not to this format.

## How it is recorded

`sampleSimContext` (`experience/simContextSample.ts`) is the one function the page's `SimCoreTick`
and a headless step both call to hand SimCore its frame. It calls `tapRunFrame(input, camera)`
first. `initRunSession` calls `tapRunBegin()` and `resetScoreSystemState` calls `tapRunReset()`.
`runRecordTap.ts` is all the entry chunk carries: three null-checked calls. The recorder
(`RunRecorder.ts`) installs itself into the tap where something will read a record:

- **Headless**: `createHeadlessRun` installs it, and `recordRun: true` arms the run.
- **A `?screenshot=1` page**: `harness/runRecordHarness.ts`, a lazy chunk the precache leaves out
  (`PRECACHE_OPT_IN`), loads with the screenshot API as the world mounts. That is after Start ran
  `initRunSession`, so `installRunRecorder` starts the run's record itself when the run has not
  taken a step. `isScriptedReady()` waits for the install, so a harness's frame 0 is the record's
  step 0. `__watershedScreenshot.getRunRecord(commitEvery = 60)` returns the `.wsrun` text.
- **A player's page**: never loads the recorder.

The recorder arms only on the fixed clock: `?input=script:` or `?replay=` (`isScriptedInputMode()`),
or headless. A record starts at the session's first reset and stops (truncated, then exported as
nothing) at one hour (`RUN_RECORD_MAX_FRAMES`). The finish is the step count when the store's
`isJourneyComplete` is first sampled. A finish in the last step stepped is read at export.

## What a record cannot hold yet

A step log is the run only when the run is a function of its steps. Today that holds on the
fixed clock and nowhere else, so a real-time page arms nothing:

- **The clock.** A real-time frame runs 0..5 SimCore steps on a variable delta (`SimCore.advance`).
  The step log would need the per-frame step counts, and the accumulator's remainder is wall time.
- **The water.** On a real-time page the SWE field steps on the sim worker (`sweBackend`:
  `wasm-main` only for scripted runs) and lands a frame behind, asynchronously. The verifier steps
  it on the main thread in frame order.
- **The riverbed.** A real-time run's bed carries this device's persisted erosion
  (`setErosionStore`, off in scripted runs). The verifier starts from the bed as built.
- **Pauses and settings.** A pause, an Options change mid-run (quality, assists) or a resize are not
  in the input log.

Phase C's "league clock" is the mode that makes a played run verifiable: fixed steps, main-thread
SWE, the built bed, logged or forbidden pauses, locked quality, and look deltas instead of the
camera. Until then, records come from scripted pages and headless runs.

Refused outright by the verifier (`refusalsFor` in `sim/headless/verify/verifyRun.ts`): another WASM
ABI or binary, other sim constants, an unknown map or another revision of it, a player river (its
level is not in the record), an assisted run (assists are not replayed headless), a campaign
journey, a clock that is not the fixed step.

## The sim fingerprint

`simFingerprint()` (`experience/simTunables.ts`) is FNV over the canonical JSON of the step lengths,
the level plan's version (`PLAN_VERSION`), the Rapier build (`RAPIER_BUILD`; #657) and every table a balance run can `--set`: `PHYSICS`, `MOVEMENT`, `RAFT`, `GENERATION`,
`FLOATING_OBJECT`, `VEHICLE_TUNING`, `WATER_PHYSICS`, `tide`, `vehicleMode`, `SWIM`. A record made
under other numbers (another build's tuning, a `--set` override) is refused by name rather than
verified into an unexplained mismatch. The fingerprint covers tables, not code. Phase B keys its
verifiers by build for the rest.

The page does not hash the tables. Walking them would keep, in every player's entry chunk, each
field Rollup otherwise drops. It claims `SIM_FINGERPRINT` from `experience/simFingerprint.generated.ts`
instead. The verifier and a headless recording hash the live tables, so an override in force is in
the hash. `simTunables.test.ts` fails when the committed value is stale. A gameplay PR refreshes it
with the baselines:

```bash
pnpm campaign --baselines --write        # re-records the baselines and rewrites SIM_FINGERPRINT
pnpm campaign --sim-fingerprint --write  # only the fingerprint
pnpm campaign --record-route --write     # only the committed collision route (the cross-arch CI job's record)
```

## Gates

- `src/sim/headless/verify/runRecord.campaign.test.ts` (`pnpm test:campaign`). The scripted meander
  recorded headless reaches the browser's pinned splits and SWE checksums and verifies after a JSON
  round trip. One extra jump at step 300, or a camera 0.02 rad off at step 700, is a mismatch. A
  move axis of 4 is refused as damage. Another ABI, binary, fingerprint, map revision, map, assist
  set, river, version or step count is refused unrun. A wipeout-screen respawn replays at its
  step, and without the mark the run is a mismatch. The racer's lumber finish verifies to the same
  finish step and time.
- The **Cross-arch verify** CI job (#657 D.3): `verification/fixtures/runs/lumber_trestle.wsrun` verified on x64 and on
  arm64. Rapier's `-deterministic` build and the WASM SWE give the same bits on both, so a record made on a
  player's machine can be checked on another.
- `verification/input_script_smoke.mjs` (`pnpm test:input-smoke`, `:gamepad`; the determinism CI
  job). Each browser run's record goes through `pnpm campaign --verify --json` and must be
  `verified` and equal the page's own `getSplits`, `getSplitChecksums` and final SWE checksum
  (`INPUT_SMOKE_VERIFY=0` skips). `:lumber` is the collision route (#657 E): the page's run has to
  hit floating logs and break a trestle plank, and still verify. The records land in `verification/output/input-smoke/`.
- Unit: the codec round trip bit for bit (−0, subnormals), sizes, damage and range refusals
  (`runRecordCodec.test.ts`); parsing and the exact compare (`wsrunFile.test.ts`); the recorder's
  session, respawn marks and finish latch (`RunRecorder.test.ts`); the fingerprint
  (`simTunables.test.ts`).
