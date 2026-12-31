# Perf baselines

Committed p95 baselines for the perf gates (#559 E). `perfBaseline.mjs` compares
a run against them, calibration-normalised; `tolerance.json` says which keys
gate and by how much. Everything not listed there is reported only.

| File | Suite | Produced by | Recorded on |
|---|---|---|---|
| `meander.json` | scripted meander under `?trace=1` | `pnpm test:perf-trace` | CI `perf-trace` job (ubuntu-latest) |
| `glacial.json`, `lumber.json`, `hydro.json`, `delta.json` | the same, per map (#620 A.1) | `PERF_TRACE_MAPS=<map> pnpm test:perf-trace` | CI `perf-trace-maps` job (#668) |
| `workshop.json` | the River Workshop's live preview under width edits (#658 B.4) | `PERF_TRACE_MAPS=workshop pnpm test:perf-trace` | CI `perf-trace` job (#668). Edit → flood line (1 s), the play run's digest and the heap gate by themselves |
| `swe.json` | SWE step bench (Node, shipped wasm) | `pnpm profile:swe` | see its `note` |
| `spawn.json` | treadmill appends, Medium / High | `pnpm profile:spawn` | dev box: reported only, nothing gates |

## The waterfall pose (#668 B)

`perf_trace_waterfall.mjs` runs with the meander suite and needs no baseline: it
builds the treadmill to segment 14, teleports there and draws 60 frames. It
gates the segment, the droplets in flight and the draw-call peak
(`meander.waterfallPose` in `tolerance.json`). Frame times are written to
`waterfall.json` and not gated: the 55 FPS promise there needs a real GPU.

## Adding a map

`perf_trace_smoke.mjs` reports a map whose `<map>.json` is missing and fails
nothing, except under `PERF_TRACE_REQUIRE_BASELINE=1`, which CI sets: there a
missing baseline fails. To add one, give the map a suite in `tolerance.json`,
let its job run twice on an unchanged tree, and copy `<map>.candidate.json` from
the job's artifact to `perf-baselines/<map>.json`. Locally recorded numbers are
not committed.

## Record baselines where they are checked

Refresh a baseline from the CI artifact, not from a laptop. The `perf-trace` job
uploads `perf-trace/meander.candidate.json`, which is this runner's numbers in the
baseline's shape. Copy it over `meander.json` and say why in the PR. Recording
locally with `UPDATE_PERF_BASELINE=1` is for before/after comparisons on one box.
Don't commit that result.

## Decision: the sim step gates over windows of 60 (#680, 2026-12-30)

`main/sim-step` failed two of five `main` runs. One step is about 1 ms and the
browser clock is coarsened to 0.1 ms, so the p95 of single steps moved in clock
ticks: CI's values were 0.8, 1.1, 1.2, 1.5, 1.5, 1.7 and 1.9 ms against a
1.2 ms baseline with an 18 % limit.

**What changed:** the harness adds `main/sim-step x60`, the sum of each 60
consecutive steps (one sim second), and every map gates that instead. One clock
tick is under 0.2 % of a window. `main/sim-step` is still traced and printed.
`maxRegression` and `floorMs` are unchanged.

**The window does not remove the runner's own spread.** Sixteen CI runs'
traces (the `perf-trace` artifacts from e4864e5 to f716866, and their branch
runs) still differ by about 1.5x after calibration, whatever the statistic:
the calibration loop does not track the sim on every runner. So, as below, each
baseline is from the slow end: the slowest run's normalised window p95 divided
by 1.15, written in the file's own calibration units. Every run of the sixteen
passes, except one single-run tail on lumber (80a67d9, 1.26x the next).

| Suite | Normalised window p95, range (median) | Fails above the median run by |
|---|---|---|
| meander | 5.87–8.87 (7.24) | 26 % |
| glacial | 5.26–9.12 (6.60) | 42 % |
| lumber | 6.17–9.98 (8.20) | 25 % |
| hydro | 3.80–7.99 (5.49) | 49 % |
| delta | 2.27–4.80 (4.17) | 18 % |

Those traces are each job's first run; the gate takes the smallest of three, so
CI's numbers sit at or under these. **What the gate does not catch:** a
regression smaller than the last column, on a median runner.

**What would change it:** a failure on an unchanged tree. Then take the failing
run's candidate as the slow end, or move that key to report only, and say so
here.

## Decision: the four other maps and the Workshop gate (#668 B, 2026-12-28)

Seven CI runs' candidates were compared, each in turn as the baseline for the
other six (calibration-normalised p95):

| Suite | `sim-step` spread | `segment-mount` spread | draw calls | Baseline taken from |
|---|---|---|---|---|
| glacial | 0.095–0.119 | 2.50–5.73 | 224.75 every run | run 52232073771 @ 31fd962 |
| lumber | 0.099–0.186 (two clusters) | 2.35–3.37 | 240 every run | run 52232073771 @ 31fd962 |
| hydro | 0.078–0.100 | 2.76–5.24 | 251.1 every run | run 52284117333 @ 6680e2b |
| delta | 0.058–0.080 | 2.74–3.43 | 260–260.55 | run 52232073771 @ 31fd962 |

| Suite | `workshop/preview frame` spread | Baseline taken from |
|---|---|---|
| workshop | 0.281–0.445 | run 52232073771 @ 31fd962 (0.425) |

`b45ebe3` and `6680e2b` differ only in `docs/reference/BOARD.md`, and their runs
differ by up to 70 % on glacial and hydro `segment-mount` and 26 % on the
Workshop frame: more than the tolerances. So each baseline is a candidate from
the slow end of its spread, the one that all six others pass, and the tolerances
are the meander's, unchanged. What that buys:

- **Draw calls gate tightly.** They are the same from run to run.
- **The timing gates are coarse.** A fast run has room to slow down a long way
  before it fails. They catch a doubling, not 20 %.

**What would change it:** a failure on an unchanged tree means the baseline was
not slow enough; move that key to report only for that suite and say so here.

## Decision: the `segment-build` failure on `main` (#574 A.2, 2026-11-19)

`main` went red on the commit that introduced the gate (#573, 40fecfc):
`segments/segment-build` p95 14.01 → 32.63 ms. **It was the baseline, not a
regression.**

- **The old baseline came from a dev box.** It was recorded inside #573 itself,
  on a machine whose calibration loop took 8 ms. The CI runner's loop takes
  11.8 ms, and CI's segment-build is tail-heavy: p50 7.8 ms against p95 33.7 ms.
  That tail is core contention (Chrome + SwiftShader + preview on a shared
  runner), which a tight calibration loop doesn't scale with. So normalising by
  calibration could not bridge the two machines.
- **CI agrees with itself.** Min-of-3 p95 on the runner was 32.63 ms at 40fecfc
  and 33.7 ms at 9cdbb55 (+3 %, after the #579 placement split).
- **The code didn't regress.** In an interleaved A/B on one box (single runs,
  under load), 9cdbb55 measured 10.7 / 17.9 / 22.2 / 20.9 / 19.5 ms and 40fecfc
  measured 14.8 / 18.6 / 11.5 / 28.9 ms. The arms overlap entirely. One run's p95
  swings about 2.5× under load, which is why the gate keeps the min of 3 runs.

**What changed:** `meander.json` is now the CI candidate from run 44456711297
(9cdbb55). The tolerances are unchanged: 18 % on segment-build, 30 % on mount,
same floors.

**What would change it:** if two consecutive CI runs on an unchanged tree differ
by more than the tolerance against this baseline, the runner is too noisy for a
p95 gate. Then move `segment-build` / `segment-mount` to report only (drop them
from `tolerance.json` `gated`) and say so here. Keep `sim-step` gated: its p95
on CI stayed at 1.5 ms.

## Decision: `segment-build` moves to report only (#639 B, 2026-12-16)

`main` went red on `segments/segment-build` after #638 (287be9f: 15.21 → 21.83 ms,
+26.5 % normalised; 80936b1: +20.3 %). **It was runner noise, not a regression.**
This is the case the #574 A.2 decision above names: an unchanged tree differs by
more than the tolerance.

- **#638 does not touch the segment-build path.** The span is TrackSegment's own
  render (channel profile, placement, geometry). #638 changed the raft swimmer,
  the tide plumbing (riverRouter, sweHost, the SWE edge), the ghost codec and the
  HUD; no file under `components/TrackSegment/`, `terrain/` or placement.
- **The same tree swings past the tolerance on CI.** 80936b1 (#626, docs only on
  top of 287be9f) measured +20.3 % on `main`; PR #643, whitespace and docs on top
  of 80936b1, measured +13.1 % on the same job.
- **The same tree swings far past it on one box.** Two local runs of 80936b1:
  +3.6 % and +56.2 %. ea7a30c (before #638, green on CI) measured +36.5 % on that
  box between them. The p50 sat at 7.3–9.7 ms in every run; the p95 of 35 samples
  is the second-largest build, and the large builds land on different segments
  run to run (GC and core contention, not one heavy segment).

**What changed:** `segment-build` is no longer in any suite's `gated` list in
`tolerance.json`; it is still traced, compared and printed. `segment-mount` (30 %),
`sim-step` and the draw-call count still gate. The baseline is unchanged.

**What would change it:** a statistic that holds still on this runner (for
example the p50, or a p95 over many more appends) can gate again, with two
unchanged-tree CI runs inside its tolerance recorded here first.

## Decision: the live-phase timeout on `main` and the TSL re-record (#623 A.2, 2026-12-11)

From #615 (TSL by default) on, every `perf-trace` job on `main` failed with
`✗ live phase failed: Waiting failed: 120000ms exceeded`. The scripted meander
runs kept passing. **It was the harness and one real startup bug, not a perf
regression.** Four things stacked up, each hidden behind the one before:

1. **The warm-up wait came after Start.** The live phase clicked Start, then
   waited for `shaderWarmup.warmFrame`. The warm frame is drawn only while the
   menu is up (ShaderWarmup.tsx). Under TSL on SwiftShader the compile outlasts a
   prompt click, so the run pre-empted the frame and the wait could never end.
   Now the harness waits at the menu, as `shader_warmup_report.mjs` always did.
   The tap also records `warmFrameSkipped`, so a mis-ordered harness fails at
   once instead of after 120 s.
2. **Start re-disarms after the warm-up.** The recipes load the Rock031 KTX2
   textures, which re-arm the loading manager: Start reads "Preparing…" for
   ~0.3 s after the warm frame. A click there does nothing, and the page sits
   on the menu for the whole phase. `clickStart` now re-waits for an armed button.
3. **The Rapier worker missed its READY deadline (product bug).** The worker
   was spawned at the raft's mount, and a dedicated worker's startup needs its
   parent thread. The world mount blocked that thread for 8.4–8.9 s under
   SwiftShader, so INIT reached the worker 10 s after it was posted, past the
   8 s deadline. The worker then answered in 18 ms. Any device whose mount
   blocks that long lost worker physics for the run. The fix spawned the
   thread at Start. Neither exists now: #682 B0 deleted the worker, and every
   raft run steps its hull in the page's own world, as this trace always did.
4. **The page was never quiet.** The default (high) preset draws the live raft
   at ~0.5 fps on SwiftShader, so a 10 s wall-clock settle saw about four run
   frames (textures still loading into the sweep). No SYNC round found an idle
   main thread either (±2 ms and ±176 ms, against a 1 ms gate). The phase now
   settles on the run's own progress (`firstRun` closed, then 8 drawn frames
   with no new program / texture / geometry). It also brings a blank tab to
   the front before `trace.stop()`: hidden, the page draws nothing, which is the
   quiet page `stop()`'s second handshake is written for (±0.1–0.3 ms).
   No timeout was raised.

**What changed:** `meander.json` is now the CI candidate from run 48707244674
(b07cdaa, the #634 merge): the first one recorded under the TSL default and
after #620's time-sliced mounts. It replaces the GLSL-era numbers, which every
gated key had outgrown (draw calls −38 %, segment-build −49 %, segment-mount
−70 %), so a +50 % regression would have passed. The GLSL `post:*` spans are
gone with it. The tolerances are unchanged. The other CI candidate, 6215d13
(#633), is lower on sim-step, segment-build and mount. b07cdaa is the more
conservative baseline against runner noise, and the closer tree.

**What would change it:** the rule in the #574 decision above. Two consecutive CI runs on an
unchanged tree that differ by more than the tolerance mean the gate is
measuring the runner. Move the noisy key to report only and say so here.
