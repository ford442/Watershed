# Director mode

Replay any run offline from cinematic cameras and export it as an MP4, with no
screen capture. It stands on the replay contract (`?replay=`, `pnpm test:replay-smoke`):
a `.wsghost` replayed on the fixed scripted clock is the same run, split for split
and SWE checksum for checksum. Director mode renders that run once per frame at the
output size and encodes the frames as they are drawn.

## Opening it

| Way in | What it does |
|--------|--------------|
| Results screen → **DIRECTOR** | Stores this run's `.wsghost` in the device store (`'watershed.director.ghost'`, a `LazyStoreKey`) and opens `?director=saved`. |
| `?director=<ghost-url>` | Any same-origin ghost file, like `?replay=`. |
| Panel → **LOAD .WSGHOST** | Stores a local file and reopens `?director=saved`. |

A Director page is a replay page (`getReplayGhostUrl` reads `?director=` too): the
Canvas boots `frameloop="never"`, the ghost's input track drives the run, and only
`stepScripted` advances it. It is also a harness page (`queryFlags().screenshot`):
the screenshot API (`harness/screenshotApi.ts`) carries `stepScripted`,
`isScriptedReady` and the split checksums, and starts the stage.

## The pieces (`src/director/`, lazy, off the precache plan)

| File | Role |
|------|------|
| `DirectorStage.tsx` | Started once by the harness with the vehicle ref and `isScriptedReady`. Finds the game's R3F root (the scripted one) and subscribes to its frame loop: the rig at −1, the view lent at 0.5, restored at 2. Draws a stand-in body for the first-person runner, samples the soundtrack's inputs during an export, mounts the panel in a DOM root of its own. |
| `cameraSwap.ts` | Lends the gameplay camera the shot's pose and lens for the render, then restores it **bit for bit** (change callbacks held off, matrices copied back). The runner's camera is sim state — look accumulates on it, movement is relative to it — so the run never sees the Director's view. |
| `cameraRigs.ts` | Pure shots: chase, drone, low water-level, waterfall flyby (in the ghost path's drop windows), `auto` (cuts every 7 s, flyby over drops), `rail`, `player` (the gameplay camera). Exponentially smoothed on the ghost clock; deterministic. |
| `rail.ts`, `ghostPath.ts` | Camera rails: keyframes on the ghost timeline (Catmull-Rom); the ghost's 10 Hz path and its drops. Rails persist per ghost (payload hash) in `'watershed.director'`. |
| `freeCamera.ts` | The fly camera for placing keyframes (WASD, Q/E, drag). Wall-clock paced: a preview tool, never part of an export. |
| `exportRun.ts` | The offline loop: 60-frame bursts of `stepScripted(1)`, each frame drawn into an `OffscreenCanvas` at the output size and handed to `VideoEncoder`; yields to the event loop only between bursts, on the replay smoke's frame boundaries. |
| `codecPick.ts` | H.264 (High / Main / Baseline, level by macroblock rate), AV1, then VP9, the first `VideoEncoder.isConfigSupported` accepts; AAC, then Opus for `AudioEncoder`. |
| `offlineAudio.ts` | The soundtrack: the frames' recorded speed / flow / turbulence / biome / wetness, run through ReactiveAudio's own mix (`systems/audio/reactiveMix.ts`, the pure step the live component applies) and the speed-wind bed, scheduled as gain curves in an `OfflineAudioContext`. |
| `mp4Writer.ts` | WebCodecs packets → MP4 via **mediabunny** (fast-start, in memory). |
| `DirectorPanel.tsx`, `directorText.ts`, `directorStore.ts` | Camera / size / sound, a stepped preview, the rail editor, export with progress and cancel, the WebCodecs-unsupported message. Its words live in `directorText.ts` (en / es / fr), not the catalogs, so they stay off the precache. |

## Frozen during an export

- **Clock**: one `stepScripted(1)` per output frame, 1/60 s of sim time each; no wall time anywhere in the step.
- **Render scale** 1 and **DPR** 1; the canvas is pinned to the output size (`beginOutput`), and the gameplay camera is marked `manual` so the resize never changes its lens.
- **Adaptive LOD** is already off on a scripted page (`LODProvider`, `isScriptedInputMode`).
- An export starts at frame 0 (`isScriptedReady`) or not at all: a preview spends the run, so EXPORT after one reloads the page and exports on ready.

## The determinism test

`pnpm test:director-smoke` (needs `pnpm build` and `pnpm preview`): records a scripted
meander run, replays it to the gate split (N frames, 60 per page call, as the replay
smoke does), then exports the same ghost through the panel with `?directorFrames=N`.
The export's splits and SWE checksums at frame N must equal the replay's; the MP4 must
hold N frames, load in a `<video>` at 1920×1080 for N / 60 s, and carry sound when an
`AudioEncoder` exists.

An export loads the machine far more than a replay does, and that exposed a load-order
race in the page's run start, which this work fixed. The meander's pool seeds its spawn segment's
`glacier` biome (`ChunkManager.seedSpawnBiome`) once the rock material is ready, and the
deferred start-state sync in `useExperienceWorld` could land after it and put the map's
nominal `canyonSummer` back. Frame 0 then depended on load timing: about one replay in
three under load started warm, with every split 100 ms early and different SWE checksums.
The sync now keeps what a live pool reported (`runStartBiome`), so every replay and
every export reads the committed headless pin (`65fcb57e 118b1329 6280ddeb a4da233b`).

## Budgets

The entry and the precache ceilings are unchanged. Director mode costs a player the
results button, the harness boot hook and ReactiveAudio's mix as a shared chunk; to
make room, the debug panel's perf sampler (`PerfCheckpointMonitor`) left the entry
and the trace recorder's session (`traceSession`) left the precache (`PRECACHE_OPT_IN`).
The total-JS growth guard rose for mediabunny and the Director chunks (`build-budget.json`).
