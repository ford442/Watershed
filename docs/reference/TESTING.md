# Testing Guide for Watershed

## Quick Start Testing

### 1. Install and Run
```bash
pnpm install
pnpm start
```

The application will open at `http://localhost:3000`

### Deploy identity (`pnpm verify:deploy`)

`node verification/verify_deploy.mjs` fetches the **directory URL**
`https://test.1ink.us/watershed/` **and** `…/index.html`, decodes each the way a browser does
(BOM, then the `Content-Type` charset, then `<meta charset>`), and three-way diffs
`build/` vs `deploy.py --manifest` vs live on size + sha256. It fails when either document does
not decode to UTF-8 `build/index.html`, when the two differ, when the directory response is labelled
`charset=utf-16` (a UTF-8 body under that label is a blank page in Chrome), when a response sends
`Cross-Origin-Embedder-Policy`, or when `build/.htaccess` lacks `DirectoryIndex` / the UTF-8
charset or sets COOP/COEP. A headless-Chrome render check then requires the directory URL to have
`document.characterSet === "UTF-8"`, at least one script, and the game's `<title>`.
`--skip-render` skips only that last step (no Chrome available); the verdict then says so.

The installable shell (#597 E, [`OFFLINE.md`](./OFFLINE.md)): index.html must link the web manifest;
the live manifest's `start_url` and `scope` must resolve to the directory and its icons must be
build files that are served; `sw.js` and **every file it precaches** must be byte-identical to
`build/` (workbox caches whatever it is served under the build's revision, so a stale file would
stick until the next deploy); against a non-local URL both revalidate and the manifest is served as
`application/manifest+json`. The render check then registers `sw.js` in headless Chrome: the install
must reach `activated` (every precached URL answered) with the directory URL as its scope.

```bash
pnpm build
pnpm verify:deploy                          # live directory URL
python3 -m http.server 4180 --directory build
pnpm verify:deploy -- --url http://127.0.0.1:4180/
```

(`pnpm verify:deploy -- --url …` if the script wrapper swallows flags; otherwise
`node verification/verify_deploy.mjs --url http://127.0.0.1:4180/`.) Use a plain static server
as the local target for the three-way diff (`vite preview` does not run `public/.htaccess`).
Since #502 `vite preview` sends no COOP/COEP, the same as production: the verifier fails if
`vite.config.ts` gives `preview` isolation headers again, and with
`--preview-url http://127.0.0.1:4173/` it also fetches the preview and fails when its
COOP/COEP differ from the live directory URL's. `pnpm dev` is isolated only on request
(`?isolated=1`, for a local SharedArrayBuffer experiment; the wasm threads variant was retired in #533).
Avoid ports on the Fetch spec's blocked list (e.g. 4190); `fetch` and Chrome refuse them.

With `VITE_LEAGUE_URL` set as it was for the build, the league's `/healthz` is asked as the page would
(#660 D, [`LEAGUE_SERVICE.md`](./LEAGUE_SERVICE.md)): up, allows the site's origin, has a build with the page's
WASM and sim stamps. Unset, nothing is checked.

Unit tests: `npx vitest run verification/verify_deploy.test.mjs` (decoder, document, header and
`.htaccess` checks; fixture `verification/fixtures/live-dir-2026-10-04.html` is the 729 bytes the
live directory URL served) and `python3 -m unittest verification.test_deploy -v` (`deploy.py`
shadow cloning).

See [`DEPLOY_AUDIT.md`](./DEPLOY_AUDIT.md).

### 2. Verify Player Spawn Fix

#### Expected Behavior
When the application loads, you should see:

1. **Initial View**: An overhead camera view showing the canyon from above
   - Camera position: [0, 25, 10] (25 units high, 10 units back)
   - You should see the canyon track enclosing the starting corridor

2. **Player Settled**: On load
   - Player capsule should already be nestled in the creek corridor (around Z≈5)
   - Capsule hovers slightly above the water before settling on the floor

3. **Player Ready**: After physics settles
   - Player should be standing on the track surface
   - Camera should be in first-person view
   - Position should be approximately [0, -4 to -5, 5]

#### What to Look For ✅
- [ ] Scene renders with textures visible (rocky canyon walls)
- [ ] Player doesn't start embedded in geometry (no black screen or clipping)
- [ ] Player falls smoothly onto track surface
- [ ] Camera view is clear (not inside walls)
- [ ] Physics responds correctly (player lands, doesn't fall through floor)

#### Common Issues ❌

**Black Screen**
- **Cause**: WebGL not supported or textures not loaded
- **Solution**: Check browser console for errors, ensure WebGL is enabled

**Player Falls Through Floor**
- **Cause**: Physics not initialized before player spawns
- **Solution**: This shouldn't happen with current setup, but if it does, refresh page

**Camera Inside Geometry**
- **Cause**: Player spawn position too low
- **Solution**: Verify RunnerVehicle position is [0, -4.5, 5]

### 3. Test Player Controls

Once the player has landed:

1. **Click on canvas** to enable pointer lock
2. **Move mouse** to look around
   - Should have smooth first-person camera control
   - Pitch limited to prevent over-rotation

3. **Test Movement**:
   - `W` - Move forward (down the track)
   - `S` - Move backward (up the track)
   - `A` - Strafe left
   - `D` - Strafe right
   - `Space` - Jump
   - `ESC` - Release pointer lock

#### Expected Movement Behavior
- [ ] Player moves in direction of camera view
- [ ] Player can jump and land back on surface
- [ ] Movement is smooth and responsive
- [ ] Player stays within canyon bounds (can't walk through walls)

### 4. Performance Testing

#### Frame Rate
- **Target**: 60 FPS
- **Minimum**: 30 FPS

**Check FPS**:
```javascript
// Open browser console and run:
setInterval(() => {
  console.log('FPS:', Math.round(1000 / performance.now()));
}, 1000);
```

#### Memory Usage
- Monitor browser task manager
- Look for memory leaks (continuously growing memory)
- Expected: Stable memory usage after initial load (~150-300MB)

### 5. Visual Quality Testing

#### Textures
- [ ] Rock textures visible on canyon walls
- [ ] Normal maps providing surface detail
- [ ] Ambient occlusion adding depth
- [ ] Roughness variation visible

#### Water
- [ ] Blue water plane visible in canyon bottom
- [ ] Water has transparency/opacity
- [ ] Water reflects light (metalness)

#### Lighting
- [ ] Directional light casting shadows
- [ ] Ambient light providing base illumination
- [ ] Sky providing environmental light

## Automated Testing

### Typecheck (required CI gate)

`vite build` uses esbuild, which strips types without checking them, and Vitest only fails on runtime assertions — a broken `tsc` is invisible to both. The typed surface is gated separately:

```bash
pnpm typecheck
# equivalent:
pnpm typecheck
# → tsc -p tsconfig.typecheck.json --noEmit
```

**CI:** The Build workflow (`.github/workflows/build.yml`) runs a dedicated hard-fail **Typecheck** job (`pnpm typecheck`) on every `pull_request` and `push` to `main`. It is **not** `continue-on-error` and is separate from build/test so a red `tsc` shows up as its own check. Mark the GitHub check name **Typecheck** as a required status check on `main` so merges cannot skip it (repo currently has no branch protection — enable that in GitHub settings if unset).

**Tests are typechecked too** (#518 E): `pnpm typecheck:test` runs `tsc -p tsconfig.test.json --noEmit` over all of `src/` with `vitest/globals`, as its own step in the **Typecheck** job. The production `tsconfig.json` excludes test files, mocks and `src/testing/` and does not load `vitest/globals`, so `describe` / `vi` cannot leak into shipped code.

**Sim time lint** (#518 B): under `src/systems/`, `src/vehicles/`, `src/physics/`, `src/sim/` and `src/components/Obstacles/`, ESLint bans `setTimeout`, `setInterval`, `requestAnimationFrame`, `performance.now` and `Date.now`. Gameplay counts sim seconds from the frame delta; wall-clock reads that are not sim state go through `src/utils/wallClock.ts` (`wallClockEpochMs` for metadata stamps, `telemetryNowMs` for latency readouts). The file allowlist (storage, audio, adaptive-LOD telemetry, the WASM loader, the parity page) is in `eslint.config.js`, each entry with its reason.

Registry/menu drift (e.g. adding a `MAP_REGISTRY` key without extending `MapRegistryId`) is covered by `src/maps/registry.contract.ts` (compile-time) and `src/maps/registry.contract.test.ts` (runtime). `src/maps/registry.test.ts` is a lighter second opinion.

### Unit Tests
```bash
pnpm test          # the `unit` Vitest project: behaviour only, no wall-time budgets
pnpm test:perf     # the `perf` project: *.perf.test.ts wall-time / heap budgets, retried twice
pnpm test:native   # host C++ smoke: cmake -S emscripten -B emscripten/build-host
pnpm test:wasm:parity   # native vs TS fixtures; needs pnpm build:wasm (CI Emscripten job)
```

Host C++ (`watershed_host_smoke`) covers buoyancy, one `calculateWaterForce` fixture, and a 32×24 SWE step (CFL clamp + damping). The **Build without Emscripten** CI job runs `pnpm test:native` and `node emscripten/smoke_test.mjs` against the **committed** `public/watershed_native.{js,wasm}` pair (`createWatershedNative()` must not throw). The **Build with Emscripten** job smokes that committed pair first, rebuilds with pinned emcc 4.0.23, `git diff --exit-code`s the artifacts, then runs `pnpm test:wasm:parity`.

176 tests across 17 suites (components, systems, rendering, validators). See **2026-06 Live Test Gate** below for the full verification matrix.

### The league (`pnpm test:league`, `pnpm test:league-smoke`, #660)

Both need a Postgres that may create and drop databases; nothing else is touched:

```bash
LEAGUE_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres pnpm test:league
```

`test:league` builds the verifier bundle and runs the `league` vitest project (`server/test/`): the API, limits and
erasure, seasons, and whole verifications. `LEAGUE_BROWSER_RUNS=<dir>` adds every `.wsrun` in a directory (CI: what the
input smokes recorded). It is not part of `pnpm test`. `test:league-smoke` plays a run in Chromium in real time against
the real service, and needs a page built for it:

```bash
VITE_LEAGUE_URL=http://127.0.0.1:8787 pnpm build && pnpm league:build
```

What each proves: [`LEAGUE_SERVICE.md`](./LEAGUE_SERVICE.md), *Gates*.

### The live race (`pnpm test:race-smoke`, #671)

Two headless Chromium processes and one `vite preview` of `build/`; no service. This script carries the invite and the
answer between them, and WebRTC connects them over loopback. It needs a build, takes about two minutes, and writes both
records and a screenshot a step to `verification/output/race-smoke/`. The GL draw calls are stubbed (a software
rasterizer would play the run in slow motion), so the scene in its screenshots is black. What it proves:
[`RACE.md`](./RACE.md), *Checks*.

### Headless campaign (`pnpm test:campaign`, #556 B)

Whole runs through the real sim in Node — `SimCore` with the page's systems list, a Rapier world, the
treadmill, and the shipped `watershed_native` pair — with no browser, no three scene and no React
(`src/sim/headless/`; how it is built: SYSTEMS.md, "The sim core"). A vitest project of its own
(`campaign`, environment `node`, `src/**/*.campaign.test.ts`), so it stays out of `pnpm test`, and its
own CI job (`Headless campaign`), because a run is seconds of CPU, not milliseconds.

```bash
pnpm test:campaign
```

`headless.campaign.test.ts` is what makes a headless run worth trusting: it compares one against what
the page prints, with `===`. The page's side is committed under `verification/fixtures/headless/`:

- `meander_trace.json` — the input smoke's scripted meander in Chromium: every 10th frame the runner's
  position and the water's flow at it, then the splits (seg 0..3 at 11400 / 15400 / 19500 / 23500 ms)
  and the SWE state checksum at each. Re-record with `node verification/headless_trace.mjs` against
  `pnpm build && pnpm preview` (about ten minutes: SwiftShader renders one frame in ten).
- `meander_run.wsghost` — the ghost the replay smoke recorded from that script (`pnpm test:replay-smoke`),
  replayed headless through `replayPlanFromFile`; checksums `65fcb57e 118b1329 6280ddeb a4da233b`
  (re-recorded for #577 A; before the segment-0 bed fix they were `9a1952b8 36bb12c6 6280ddeb a4da233b`).

The 24 simulated seconds take about a second of wall time. When the page's gameplay changes on purpose,
this test fails next to the browser smokes: re-record both sides and say why in the PR. Until #577 A.3 a
headless run reproduced one page bug on purpose (no SWE bed under segment 0: the pool's spare slots
defaulted their `segmentId` to 0 and unregistered it). The page is fixed (`TrackSegment/spareSlot.ts`), the
quirk flag is gone, and the re-recorded browser run reads the checksums the harness predicted for the fix.

**Pilots (#556 C, `src/sim/headless/pilots/`).** A pilot is a `HeadlessInput` that reads the run and
drives it, so a map can be proven finishable and a tuning change has a ruler:

- `centrelinePilot(run, options)`: pure pursuit on the live segments' sampled centreline (aim point
  `lookahead` m ahead, yaw is the steering because runner movement is camera-relative), sprint (RB) latched
  on stamina, a slower line while it is more than `dropAbove` m above the floor (the runner falls at ~8 m/s
  and a steep reach drops faster), JUMP when wedged. `ghostPilot(file)` is a `.wsghost` as a script.
- `runUntil(run, pilot, { maxFrames, until })` steps 60-frame batches and stops on the map's end, a wipeout,
  `until` or the cap. `RunResult`: `stop`, `frames`, `finished`, `wipeout` (frame, segment, position, the
  vertical envelope and whether the body was above / below it) and the recorded `splits`.
- Rocks, logs, planks, debris and pillars are always solid: they come from the segment's level plan (SYSTEMS.md, *Level Physics*).

`pilots/pilots.campaign.test.ts`: the ghost pilot reproduces the B pin through `runUntil`; the centreline
pilot finishes meander, hydro and delta on a clear day at launch hour 18 (the default
launch hour floods / washes out the meander, which no pilot crosses); glacial and lumber are `it.todo` with
the measured reason. About 15 s of wall time.

**One score (#682).** `score.campaign.test.ts` steps each input smoke route headless (runner on the meander and
lumber, raft and kayak on the delta) and must end on the score in `verification/fixtures/headless/score_pins.json`;
`pnpm test:input-smoke:routes` holds the page to the same file. A scoring change re-records both with the numbers
the smoke prints.

**The collision route (#657 E, D.3).** `verification/fixtures/input/lumber_trestle_run.json` rides the lumber
flume into floating logs and through a trestle plank, so its outcome hangs on dynamic bodies.
`pnpm test:input-smoke:lumber` (part of `pnpm test:input-smoke`) runs it on the page, requires a broken
plank and verifies the page's `.wsrun` headless; `collisionRoute.campaign.test.ts` runs it in Node. The
record itself is committed (`verification/fixtures/runs/lumber_trestle.wsrun`): the **Cross-arch verify** CI job
re-simulates it on `ubuntu-24.04` and `ubuntu-24.04-arm`, and both must reach its splits, SWE checksums and
pose exactly. A change to the sim, the WASM pair or the level re-records it with `pnpm campaign --record-route
--write` (`--baselines --write` does it too). A change that moves the runner off the logs or the plank needs a new script.

**The expedition route (#684).** `verification/fixtures/input/expedition_run.json` is two hundred seconds of a generated
river (seed 3), right at the first fork and left at the second. `expeditionRoute.campaign.test.ts` records and plays
it in Node, `pnpm test:input-smoke:expedition` on the page (its own CI step), and its record
(`expedition_forks.wsrun`) is the cross-arch job's second file. A pilot drove it, so a sim change that moves the
runner records a new script: `EXPEDITION_ROUTE_WRITE=1 pnpm test:campaign expeditionRoute`, then `--record-route --write`.

What the harness does not do: mount decorations, and the
raft is not on it yet (its step is on SimCore since #586; the harness builds the runner only).

**Run reports, baselines, `pnpm campaign` (#577 C–E): [`BALANCE.md`](./BALANCE.md).** `racer` and
`novice` join the pilots; a pilot decides from a player's observation only (a dependency rule);
`runReport(spec)` drives a run to the end with deaths and respawns and returns a JSON report;
`verification/campaign-baselines/` holds 15 of them, compared by the campaign job's
`pnpm campaign --baselines` step. `report/runReport.campaign.test.ts` pins the contract (determinism,
the respawn, racer < cautious, a pilot ghost that replays, a `--set` override reading as a diff).

### Visual Regression Testing

Puppeteer is the one browser-automation stack (the Python Playwright scripts were retired, #559 A.3).
`verification/visual_smoke.mjs` is the gate; it needs a build served by `pnpm preview`:

```bash
pnpm build
pnpm preview --host 127.0.0.1 --port 4173 &
WATERSHED_URL=http://127.0.0.1:4173 pnpm test:visual-smoke        # TSL (WebGPURenderer, WebGL2 backend), plus the GPU-loss gate
UPDATE_BASELINES=1 WATERSHED_URL=http://127.0.0.1:4173 pnpm test:visual-smoke:update   # refresh baselines on purpose
```

It captures the start menu (hard gate) and top-down in-run beats, pixelmatches them against
`verification/baselines/visual-smoke/`, and writes actuals and diffs under `verification/output/visual-smoke/`
(see that folder's README and the header of `visual_smoke.mjs` for the environment variables).

**Note**: Headless browsers have limited WebGL support; first-person in-run frames are sky-only under
SwiftShader (F-1), which is why the gate uses the start menu and `?no-pointer-lock=1` top-down shots.

## Debugging Tips

### Enable Debug Overlays

Add these components to `Experience.tsx` for debugging:

```jsx
// Show axes helper
<axesHelper args={[10]} />

// Show grid helper
<gridHelper args={[100, 100]} />

// Show player position box
<mesh position={[0, 18, -10]}>
  <boxGeometry args={[1, 1, 1]} />
  <meshBasicMaterial color="red" wireframe />
</mesh>
```

### Console Logging

Add position logging to RunnerVehicle:

```javascript
useFrame(() => {
  if (!rb.current) return;
  const pos = rb.current.translation();
  
  // Log every 60 frames (every ~1 second at 60fps)
  if (Math.random() < 0.016) {
    console.log('Player position:', pos);
  }
  
  // ... rest of useFrame code
});
```

### Physics Debug View

On `?debug=1`, **F** draws the page's Rapier world (every collider's outline, `src/debug/PhysicsDebugLines.tsx`).

## Browser Compatibility

### Supported Browsers
- ✅ Chrome 94+ (build target `es2022`; WebGL 2.0 required)
- ✅ Firefox 88+
- ✅ Safari 15+
- ✅ Edge 90+

### Required Features
- WebGL 2.0
- Pointer Lock API
- ES6+ JavaScript
- WebAssembly (for Rapier physics)

### Check Browser Support
```javascript
// WebGL
const canvas = document.createElement('canvas');
const gl = canvas.getContext('webgl2');
console.log('WebGL 2.0:', gl ? 'Supported' : 'Not supported');

// Pointer Lock
console.log('Pointer Lock:', 'pointerLockElement' in document ? 'Supported' : 'Not supported');

// WebAssembly
console.log('WebAssembly:', typeof WebAssembly !== 'undefined' ? 'Supported' : 'Not supported');
```

## Performance Benchmarks

### Target Metrics
- **FPS**: 60 (locked to refresh rate)
- **Frame Time**: <16.67ms
- **Memory**: <300MB
- **Load Time**: <3 seconds (with caching)

### Profiling

#### The one timeline (`?trace=1`, #559)
Open the game with `?debug=1` and press F3 → **Record 10 s trace** (or Shift+F3),
or open it with `?trace=1` to record from boot. The download opens in
[ui.perfetto.dev](https://ui.perfetto.dev). It has main-thread frame phases, every
SimSystem, the post passes, segment mounts, the sim worker on the same
clock, GPU frame time and the JS heap. See [`TRACE.md`](./TRACE.md).

`pnpm test:perf-trace` (CI job "Perf trace baseline", needs `pnpm preview`) records the
scripted meander and fails a sim-step / segment build / mount p95 regression
against `verification/perf-baselines/`.

`PERF_TRACE_MAPS=expedition pnpm test:perf-trace` (#684, CI job "Perf trace (expedition, twenty minutes)") records twenty minutes
of the racer on a generated river headless, plays them on the page, and holds the heap, the renderer's textures and
geometries and the cost of a simulated second at the end to what they were at two minutes. It also requires the page
to end where the recording did, to the bit. `PERF_TRACE_EXPEDITION_SECONDS=360` is a short look.

`pnpm test:sim-thread` (by hand, about a minute; needs `pnpm preview`) compares today's page with
`?simThread=1` on a live meander: input-to-photon latency, main-thread frame times, the sim thread's
rows. It reports those and gates one thing: a scripted run stepped in the worker must reach the
pinned splits and SWE checksums. See [`ADR_SIM_THREAD.md`](./ADR_SIM_THREAD.md).

The treadmill spawn profile (`pnpm profile:spawn`) is its own CI job, "Spawn profile (report only)", not a step of that
one (#639 B.3). It gates nothing, and as a step of the perf job its 15-minute cap failed the whole job: measured 9 to
12 min and cut off at 15 on the shared runners, with a harness worst case near 33 min (26 appends x up to 31 s, two
qualities, plus boot). It now has a 40-minute step cap and `continue-on-error`; a timeout or failure is a warning
annotation and a job-summary note, never a red check and never silent.

#### Chrome DevTools
1. Open DevTools (F12)
2. Go to Performance tab
3. Click Record
4. Interact with game for 10 seconds
5. Stop recording
6. Analyze flame chart for bottlenecks

#### React DevTools
1. Install React DevTools extension
2. Open Components tab
3. Enable "Highlight updates"
4. Look for unnecessary re-renders

## 2026-06 Live Test Gate — “Game Up and Testable”

**Gate date:** 2026-06-15  
**Map:** `meander_to_waterfall` (glacier prelude `startIndex=-3` → segment 38 `journeyComplete`)  
**Verdict:** **Conditional pass** — safe to hand to a human tester on real Chrome + GPU. Full authored traversal, visuals, and journey-complete loop still require manual sign-off (see blockers below).

> ⚠️ **Superseded by the 2026-06-18 re-test below — see blocker F-8.** A scripted re-run on
> `HEAD = 3c66ead` found an intermittent cold-boot corruption that the 2026-06-15 pass did not
> catch (the committed `capture_report.json` was a stale healthy boot). Do **not** treat the
> 2026-06-15 verdict as current.

### 2026-06-18 live re-test (regression found — gate is RED)

**Tester:** scripted (`verification/diag_trials.mjs`, headless Chrome + SwiftShader, `?renderer=webgl&screenshot=1`).
**Verdict:** **FAIL / blocked.** The game boots and renders, the menu and Start work, WebGL2 is
verified, and *when it boots clean* the glacier prelude is stable (seg `-3`, finite Y ≈ −12). But
**~43% of cold boots corrupt within seconds** — independent of player input.

**Measured corruption rate (initial session):** 6 / 14 cold boots CORRUPT (3/6 with `W` held, 3/8 with no input).

**Headless measurement caveat (2026-06-18 re-baseline):** Corruption rate under headless Chrome +
SwiftShader is **load-sensitive**, not a stable signal. On a fresh server with clean code, rates
climbed **40% → 80% → 100%** across a single investigation session as concurrent SwiftShader Chrome
instances accumulated. Each instance is pure-CPU rendering, which starves Rapier physics-worker init
relative to segment generation and loses the startup race far more often than real GPU hardware would.
**Do not use headless corruption % as the sole fix-validation gate** — confirm on real Chrome + GPU.

| Symptom | Evidence |
|---------|----------|
| Rigid-body position blows up | `y = 7.0e+34`, `6.25e+26`, `1.78e+26`, or `null` within ~8 s of start |
| Runaway segment generation | `currentSegmentIndex` jumps to 29 / 38 / 47 (should cap ~7 active) |
| React render storm | `webgl_screenshots.mjs` then throws **"Maximum update depth exceeded"** (setSpawnPoint loop via `Experience.tsx` `handleSegmentSpawn` → `ChunkManager` → `TrackManager`) |
| Healthy boots | seg stays `-3`, Y ≈ −12, no errors — confirms it is a **race**, not a hard break |

**Reproduce:**

```bash
pnpm dev
TRIALS=8 node verification/diag_trials.mjs          # coarse healthy/corrupt tally
TRIALS=10 node verification/diag_classify.mjs         # classify failure modes (see below)
NOKEY=1 TRIALS=8 node verification/diag_trials.mjs   # no input — still corrupts pre-fix
node verification/webgl_screenshots.mjs              # corrupt boot → Maximum update depth
```

**Classify failure modes** (`verification/diag_classify.mjs`):

| Mode | Meaning |
|------|---------|
| `HEALTHY` | Start registered, finite Y within ±100, seg at prelude |
| `REAL_blowup` | Start registered, position populated, but Y huge/NaN/null or seg runaway — real F-8 |
| `FLAKE_menu_still_up` | Start click did not dismiss menu — harness timing flake |
| `init_no_physics_step` | Menu gone but `__watershed.physicsDebug.position` never populated — init stall |

Run serially (one trial at a time) for the least noisy headless signal. Kill stray Chrome after a
session: `pkill -f 'google-chrome.*swiftshader'`.

**Root cause (analysis):** A non-finite force reaches the Rapier body during the
first physics frames. `RunnerPhysicsStep.updateRunnerPhysics` applies the unconditional per-frame
`flow` impulse (line ~397) and the camera-relative `forwardDir` impulses (line ~404) **before** the
NaN guard at line ~529. The 3c66ead guards only sanitise `camera.position` (and only when the body
is *already* finite) — they do **not** sanitise (a) the camera **orientation** that feeds
`camera.getWorldDirection(forwardDir)`, nor (b) the `flowMultiplier` / slope state feeding the
input-independent flow impulse. Once the body translation is NaN, the guard's `isFinite(pos)` check
is false forever, so it can never recover; segment generation then keeps firing `segment-spawn` →
`setSpawnPoint`, producing the render storm. Suggested fix: clamp every impulse to finite **at the
`applyImpulse` boundary** (skip the frame's forces when `dt`, `flowMultiplier`, or the direction
vectors are non-finite), and bail out of the whole step until the body, camera matrix, and terrain
are warm. Needs confirmation on real Chrome + GPU — the path is CPU-physics (deterministic WASM), so
it is likely not headless-only, but the boot timing window may differ on hardware.

**Fix applied (2026-06-18):** `RunnerPhysicsStep.ts` now (a) resets the camera to spawn when
`matrixWorld` is non-finite, (b) gates **all** `applyImpulse` / `setLinvel` calls behind a
`physicsWarm` check (`dt`, body pos/vel, camera matrix, terrain ground-ray hit, and sane
position/velocity all required), (c) drops non-finite impulses at the boundary, (d) uses a safe
horizontal forward vector `(0,0,-1)` when the camera is not warm, (e) clamps non-finite
`flowMultiplier` to `1.0`, (f) **holds the body kinematic at `PLAYER_SPAWN`** until the first
successful ground raycast, then restores dynamic simulation, (g) snaps back to spawn when position
or speed leaves sane bounds. `TrackManager.tsx` also skips treadmill generation when the camera
transform is non-finite or out of range. Headless re-test after fix is advisory only (see load
caveat above).

**Post-fix headless spot-check (2026-06-18, serial runs, no concurrent Chrome):** `diag_classify.mjs`
6/6 `HEALTHY`; `diag_trials.mjs` (`NOKEY=1`) 6/6 `HEALTHY`, seg `−3`, finite Y ≈ −8…−66. Confirms
the kinematic bootstrap + impulse gate stops the blowup on this VM, but does **not** clear the gate
without real-GPU confirmation.

**What still works (re-confirmed 2026-06-18):** Vite dev server + build deps install; canvas mounts;
Start menu + Start button; WebGL2 context; `__watershedScreenshot` teleport API; HUD; and clean
boots play the glacier prelude without fall-through. The blocker is purely the startup race.

#### Polish nits audit (2026-06-18) — clean-test smoothness pass

Investigated the "quick wins / screenshot-friendly" list. Most were **already implemented**; the
audit confirmed them and surfaced two minor follow-ups. None block the live test independently of F-8.

| Nit | Status | Evidence |
|-----|--------|----------|
| Hide debug overlays for clean runs / screenshots | **Done already** | `?cleanTest=1` / `?clean-test=true` / `?screenshot=1` set clean mode (`utils/cleanTestMode.ts`). `App.tsx` gates `DebugPanel` on `!cleanTest`, disables the **G**/**F** toggles, and offers an in-panel **"Enable clean test"** button + a **"Show debug"** toggle-back. `Experience.tsx` also gates `ForecastHUD` + `AudioDiagnosticsOverlay` on `!cleanTest`. The CLAUDE.md "green debug overlay" no longer exists in `App.tsx`. |
| 404s for optional sounds stay non-fatal | **Non-fatal** | The "missing" SFX (`jump`, `land_soft`, `footstep_rock`, `collide_rock`) actually **exist** in `public/sounds/` and serve 200 via curl; the in-browser 404s are a dev-server early-init timing artifact (THREE.AudioLoader firing during boot), not missing assets. `AudioManager.loadSound` warns once per name, marks `failedSounds`, returns `null` — graceful, no gameplay block. Revises **F-5** (assets are present). |
| `PLAYER_SPAWN` too high / bad initial penetration | **Already tuned** | `PLAYER_SPAWN.position = [0, -6, -10]` (constants/game.ts) with a comment noting it was lowered to reduce drop. Healthy boots settle smoothly to Y ≈ −12 with no penetration. Left unchanged — spawn-time penetration is more likely a facet of F-8 (the startup NaN race), which is the separate fix track. |
| Journey reset not stuck in end-of-map (audio/weather/biome) | **Code-correct; e2e unverifiable headless** | `resetDefaultMapRun` (`Experience.tsx`) resets biome (`snapBiomeContext` + store `resetGameState`), forecast, score, and **remounts** `<TrackManager key={defaultMapRunKey}>` (resets segment audio + journey detection). **ReactiveAudio/WeatherSystem are only mounted inside `ReachManager` (reach levels), not on the default map**, so they cannot get stuck on the first map; default-map weather is always `fallbackWeather: 'clear'`. End-to-end reset *from delta* couldn't be confirmed headlessly because teleport-to-38 does not raise the Journey Complete overlay or the biome transition in this build (harness limitation, see F-2/F-9) — needs a real-hardware traversal. |

**New minor follow-ups from this audit:**

| ID | Severity | Issue | Notes |
|----|----------|-------|-------|
| F-9 | **Fixed** | `teleportToSegment(38)` does **not** raise Journey Complete or apply the delta biome (overlay absent, HUD stays `CANYON SUMMER`). Root cause was **not** a config-plumbing gap in `MapSystem.ts` — `DefaultMapManager.getChunkConfig()` correctly spreads `journeyComplete: true` from `meander_to_waterfall.ts`. The real cause was an init race: `ChunkManager.synthesizeSegmentEnter()` silently no-ops when `!this.initialized`, and `ChunkManager` is constructed inside a `rockMaterial`-gated `useEffect` in `TrackManager.tsx`. If the screenshot teleport fired before that gate cleared, the entire replay loop (flow, biome, audio, journey-complete) was dropped. Fix: `TrackManager.tsx` now queues `synthesizeSegmentEnter` calls that arrive before initialization and flushes them in order once `ChunkManager.initializePool()` completes. | Repro: `verification/diag_reset.mjs`. |
| F-10 | **Fixed** | HUD shows `CANYON SUMMER` during the glacier prelude (seg −3…−1) and the slot-canyon section instead of distinct labels. Root cause: earlier `BIOME_ID_MAP` collapsed both `slotCanyon` and `glacier`. Fix: distinct palette entries + no collapse. **2026-07 follow-up:** dual track/palette vocabularies unified onto canonical `BiomeId` (`src/configs/biomes.ts`); `normalizeBiomeId` is map-load-only; `glacier` stays distinct from `glacialMelt`. | Screenshot-only cosmetic. |

### Quick commands

```bash
pnpm install
pnpm dev                    # http://localhost:3000
pnpm test
pnpm build
pnpm preview --host 127.0.0.1 --port 4173
node verification/webgl_screenshots.mjs   # headless WebGL captures (telemetry; F-1 sky-only)
WATERSHED_URL=http://127.0.0.1:4173 pnpm test:visual-smoke   # CI visual gate
```

Use **`?renderer=webgl`** for the supported test path. Add **`?cleanTest=1`** (or use **`?screenshot=1`**, which enables clean mode automatically) to hide the debug panel, Flow Forecast HUD, audio diagnostics, wireframe overlay (G), and physics debug (F) for polished screenshots and live test runs.

### gpu-chores goldens (#369)

HUD hist/reduce/downsample helpers are **numerical**, not pixelmatch:

```bash
pnpm exec vitest run src/rendering/gpuChores
```

`reduceParity.test.ts` pins an 8×8 height fixture (min/max/mean + 256-bin hist) against `cpuMath.ts`. Optional native parity: `WATERSHED_WASM_INTEGRATION=1` after `pnpm build:wasm`. These tests do **not** replace `pnpm test:visual-smoke`. See [`GPU_CHORES.md`](./GPU_CHORES.md).

### CI visual smoke (`visual-smoke` job)

PR CI runs a headless capture path (no manual steps) in `.github/workflows/build.yml`:

1. `pnpm build` (Emscripten **not** required — `vite build` alone, shipping the committed WASM pair; `pnpm build:full` recompiles it first)
2. `vite preview` on `127.0.0.1:4173`
3. `pnpm test:visual-smoke` → `verification/visual_smoke.mjs`

The harness also runs a **GPU-loss gate** (#576 C.5, `checkGpuLossRecovery`): it boots with `?debugGpuLoss=1`, forces a WebGL2 context loss through `window.__watershed.loseGpu()`, and requires a *new* canvas to draw frames again; when a hardware adapter exists it does the same with a native-WebGPU device loss. Without an adapter (SwiftShader, CI) the device-loss leg is skipped and recorded as such; `VISUAL_REQUIRE_WEBGPU=1` (a real-GPU machine) turns that skip into a failure. The legs land in `report.gpuLoss`.

Two more checks run as their own CI jobs on the same build artifact: `pnpm test:warmup-report` (`warmup-report` job) — the boot shader warm-up's program counts on the node renderer, `WARMUP_RUNS` boots (default 3), gating the worst run on the first-3-s program count and the compile step's time (`WARMUP_MAX_FIRST_RUN`, `WARMUP_MAX_WARM_MS`; #555 A.3, [`RENDERER.md`](./RENDERER.md#shader-warm-up-466-audit-b)); and `pnpm test:a11y`. The artifact carries `verification/output/visual-smoke/` (and `shader-warmup/` for the warm-up job).

The harness opens Chromium with SwiftShader, hits `?cleanTest=1&renderer=webgl&screenshot=1`, and captures:

| Shot | Mode | Gate |
|------|------|------|
| `00_start_menu` | prestart (capture immediately on menu) | **Required** — pixelmatch vs baseline |
| `01_spawn_topdown` | `no-pointer-lock` + teleport −3 | Best-effort (skipped on F-8) |
| `02_waterfall_topdown` | teleport 14 | Best-effort |
| `03_slot_topdown` | teleport 21 | Best-effort |
| `04`/`05` delta, `10` touch, `11`–`14` sun hours | see `verification/baselines/visual-smoke/README.md` | Best-effort |

Captured PNGs are compared to `verification/baselines/visual-smoke/` via **pixelmatch** (default max diff ratio **5%**, threshold **0.15**). CI always uploads `verification/output/visual-smoke/` (actuals + `*.diff.png` + `report.json`).

The job is **required** (#518 C). A best-effort shot over threshold is informational (listed in the summary and `report.json`), because SwiftShader in-run frames vary. The harness fails on: the required start-menu shot (structural or over threshold), a shot that captured with **no baseline** (a new shot lands with its PNG), the native module fetched twice, or hard page errors on a required shot.

### CI determinism smoke (`determinism` job, required)

The scripted keyboard and gamepad input smokes, the First Descent smoke (its own step, `test:input-smoke:lesson`, run even when the routes fail; locally `test:input-smoke` runs both), the replay smoke, the Director export smoke and the WGSL twin parity run in their own required job (they used to ride in the soft visual-smoke job and had never blocked a merge). Gameplay runs on sim time, so two runs of one script, or two replays of one ghost, give identical splits on any runner under any load: locally, `INPUT_SMOKE_RUNS=5 pnpm test:input-smoke` and `REPLAY_SMOKE_REPLAYS=5 pnpm test:replay-smoke` agree with a CPU hog running alongside.

The Director export smoke (`pnpm test:director-smoke`) records that run, replays it to the segment-3 split (N frames), then exports the same ghost through `?director=` with `directorFrames=N`: the export's splits and SWE checksums at frame N must equal the replay's, and the MP4 must play at 1920×1080 for N/60 s, with an audio track wherever the browser has `AudioEncoder`. See [`DIRECTOR.md`](./DIRECTOR.md).

#### One-command baseline refresh

```bash
pnpm build && pnpm preview --host 127.0.0.1 --port 4173 &
UPDATE_BASELINES=1 WATERSHED_URL=http://127.0.0.1:4173 pnpm test:visual-smoke:update
```

Commit the updated PNGs only when the visual change is intentional. See `verification/baselines/visual-smoke/README.md`.

#### SwiftShader limitations (do not false-fail on sky-only)

| Limitation | Mitigation |
|------------|------------|
| First-person post-start frames are often sky-only (~4 KB) under headless SwiftShader (**F-1**) | Gate only on **prestart** and **`?no-pointer-lock=1` top-down** shots — never first-person in-run |
| Post-start topdown boots may hit Maximum update depth (**F-8**) | Those shots are **skipped** (soft); start-menu pixel gate still runs. Not treated as a sky-only regression |
| WebGPU default throws under SwiftShader (`lightNodeClass`) | Always force `?renderer=webgl` |
| Pixel variance across runners | Tolerant pixelmatch ratio; refresh baselines deliberately |

`verification/webgl_screenshots.mjs` remains useful telemetry (fails only on page errors / missing WebGL). It is **not** the visual gate.

### Manual tester script (real Chrome, decent GPU)

1. `pnpm dev` (or `pnpm start`).
2. Open `http://localhost:3000` — also spot-check `?renderer=webgl`.
3. Click **Start Run** (or `?no-pointer-lock=1` for top-down debug camera only).
4. Engage controls: WASD / right-click forward, mouse look, Space jump, **R** restart prompt, **Esc** pause.
5. Play through the authored sequence:
   - Glacier prelude (segments **-3…-1** via `GLACIER_START_INDEX`)
   - Meander **0–13**, approach, waterfall **14** (camera shake + particles)
   - Splash **15** + biome shift to autumn + pond **16–18**
   - Rapids / slot **19–22** (narrow, high rocks)
   - Later falls **28–29**, delta approach, **journey complete at 38**
6. On **Journey Complete**: press **Enter** (or click) → should loop/teleport to glacier prelude and remount the track treadmill.
7. Capture screenshots at representative points; store under `verification/output/` (git-ignored; attach them to the PR). The 2026-06-15 examples live in `docs/images/` (`firstmap-waterfall-webgl.png`, `firstmap-splash-webgl.png`).

#### Success criteria

| Check | Expected |
|-------|----------|
| Boot | No uncaught exceptions; no ErrorBoundary crash |
| Physics | Player does not fall through geometry for a full run |
| Systems | Biome transitions, water flow, camera shake (seg 14), LOD tier changes |
| Ending | Journey Complete overlay at segment 38 |
| Loop | Enter/click restart → fresh run from glacier prelude (`seg ≈ -3`) |
| WebGL visuals | Canyon/water readable — not black or sky-only |
| FPS | Playable (>25–30 FPS) after initial load dip |
| Pause / wipeout | Esc pauses; fall-off-track shows WIPEOUT + respawn |

Also exercise: pause/resume, respawn on wipeout, runner vehicle feel (default).

### Automated verification run (2026-06-15)

| Check | Result | Notes |
|-------|--------|-------|
| `CI=true pnpm test --watchAll=false` | **176/176 pass** | 17 suites |
| `pnpm build` | **Pass** | WASM skipped without Emscripten (expected) |
| WebGL boot `?renderer=webgl` | **Pass** | Canvas mounts, no ErrorBoundary, WebGL2 context |
| WebGPU boot `?renderer=webgpu` | **Boot OK** | Menu renders; GPU-dependent path needs real hardware |
| TrackSegment refactor crash | **Fixed** | No `isSlotCanyon is not defined` on load |
| Glacier spawn | **Pass** | `currentSegmentIndex = -3`, finite Y (~-8 to -10) |
| HUD / score / biome label | **Pass** | Speed, CANYON SUMMER, score increment |
| Wipeout overlay | **Pass** | Store + WIPEOUT DOM when `setIsWipeout(true)` |
| Journey restart plumbing | **Pass** | `setJourneyComplete()` → Enter resets store (`isJourneyComplete=false`, `seg=-3`) |
| Headless WebGL screenshots | **0/7 “good” frames** | SwiftShader renders sky-only (~4 KB PNGs); not a visual gate |
| Full map traversal (automated) | **Not verified** | Mocked pointer lock + W key ≈ zero speed; needs human |
| Journey Complete via gameplay | **Not verified** | Teleport harness does not fire `ChunkManager.onSegmentEnter` |
| Pause (Esc) in headless | **Not detected** | Likely needs real pointer-lock lifecycle |

**Screenshots captured:** `docs/images/firstmap-*.png` (moved from `verification/`; the `capture_report.json` that described them was a stale artifact and is gone).

Representative captures with usable canyon content (from longer top-down / timed runs):

- [`docs/images/firstmap-waterfall-webgl.png`](../images/firstmap-waterfall-webgl.png) (~153 KB)
- [`docs/images/firstmap-splash-webgl.png`](../images/firstmap-splash-webgl.png) (~149 KB)

Most recent first-person SwiftShader captures ([`firstmap-glacier-webgl.png`](../images/firstmap-glacier-webgl.png), etc.) are **sky-only** and must not be used as the visual gate.

### Known blockers / follow-ups

| ID | Severity | Issue | Status / fix |
|----|----------|-------|--------------|
| F-1 | **Gate** | Headless WebGL screenshots are sky-only; automated script previously exited 1 on “good frames” | **Accepted limitation.** `webgl_screenshots.mjs` is now telemetry-only (fails only on runtime page errors / missing WebGL); use manual/top-down GPU screenshots for the visual gate. |
| F-2 | **Gate** | Journey Complete not triggerable via `__watershedScreenshot.teleportToSegment(38)` | **Fixed.** `teleportToSegment` replays `segment-enter` for every skipped index via `TrackManager`/`ChunkManager`, so flow/biome/audio state warms incrementally. |
| F-3 | Medium | `firstElem.toArray is not a function` when teleporting far downstream | **Fixed.** `WaterFlowForces`/`WaterForces` coerce plain-object samples to real `THREE.Vector3` before calling `toArray()`; `RunnerPhysicsStep` resets a malformed camera before lerping. |
| F-4 | Medium | `linearRampToValueAtTime` non-finite AudioParam | **Fixed.** `ReactiveAudio`, `useSegmentAudio`, and `useCameraShake` now guard non-finite camera/flow/speed values before they reach the `AudioListener` matrix or Web Audio ramps. |
| F-5 | Low → Info | ~~Missing SFX buffers: `jump`, `land_soft`, `step_rock`, `collide_rock`~~ | **Re-checked 2026-06-18: assets exist in `public/sounds/` and serve 200.** In-browser 404s are a dev-init timing artifact and are handled gracefully (warn-once, `failedSounds`, non-fatal). Not a real missing-asset bug. |
| F-6 | Low | Automated W-key movement ~0 m/s with mocked pointer lock | Use real pointer lock for traversal tests; or expose a debug “autopilot” for CI |
| F-7 | Info | WebGPU default errors under SwiftShader (`lightNodeClass`) | Document `?renderer=webgl` for CI; WebGPU OK on real Chrome 120+ |
| F-8 | **Gate (RED)** | **Intermittent cold-boot corruption: rigid-body Y → NaN/huge/null within seconds, runaway segment generation, then React "Maximum update depth exceeded". Input-independent.** | **Fix landed 2026-06-18** (impulse/camera warmup guards in `RunnerPhysicsStep.ts`). **Gate stays RED until confirmed on real Chrome + GPU** — headless SwiftShader rate is load-noisy (40–100%). Repro/classify: `verification/diag_trials.mjs`, `verification/diag_classify.mjs`. |

### 2026-06-24 execution log (automated + doc)

**Executor:** Cursor agent (CI VM, headless Chrome + SwiftShader advisory).

| Check | Result | Notes |
|-------|--------|-------|
| `CI=true pnpm test --watchAll=false` | **182/182 pass** | 19 suites, post set-piece plumbing |
| `pnpm build` | **Pass** | WASM skipped without Emscripten (expected) |
| `SYSTEMS.md` contract cards | **Done** | `WaterReflection.tsx`, SplashSystem (consolidated water-contact VFX; WaterInteraction removed) |
| Set-piece plumbing (seg 14/22) | **Implemented** | `decorations` wired MapSystem → ChunkManager → TrackSegment; `rockType` override; authored in `meander_to_waterfall.ts` |
| `diag_trials.mjs` (6 trials) | **Partial** | Trial 1 HEALTHY (seg −3, Y ≈ −5.2); trial 2 Chrome protocol timeout — headless load-sensitive per 2026-06-18 caveat |
| `diag_reset.mjs` | *(see run below)* | Journey-complete restart plumbing |
| Human GPU traversal | **Pending** | Required to flip gate GREEN |

**Recommended human URL:** `http://localhost:3000/?renderer=webgl&cleanTest=1`

**Verdict:** **Still RED** for F-8 until real Chrome + GPU sign-off. Code/doc/set-piece tracks landed; human checklist below remains open.

### Sign-off checklist (human tester)

Copy into PR / release notes when complete:

- [ ] WebGL path: full run glacier → segment 38 without fall-through
- [ ] Waterfall 14: shake + particles observed
- [ ] Segment 15: autumn biome transition
- [ ] Slot canyon 19–22: narrow walls, high rock density
- [ ] Journey Complete overlay at 38
- [ ] Enter restart → fresh glacier prelude
- [ ] Esc pause / resume works
- [ ] Wipeout + respawn works
- [ ] FPS ≥ 30 on target hardware after LOD settles
- [ ] Screenshots attached (see `docs/images/firstmap-*.png` for the 2026-06-15 set)

---

## Regression Testing Checklist

Before merging any changes, verify:

- [ ] Player spawns correctly (not in geometry)
- [ ] Player can move and jump
- [ ] Camera controls work (mouse look + pointer lock)
- [ ] Physics responds correctly (collisions, gravity)
- [ ] Textures load and display
- [ ] Performance is acceptable (30+ FPS)
- [ ] No console errors
- [ ] No memory leaks
- [ ] Works in multiple browsers

## Reporting Issues

When reporting bugs, include:

1. **Browser & Version**: e.g., "Chrome 120.0.6099.109"
2. **Operating System**: e.g., "Windows 11", "macOS 14.0"
3. **Steps to Reproduce**: Clear, numbered steps
4. **Expected Behavior**: What should happen
5. **Actual Behavior**: What actually happens
6. **Screenshots**: If visual issue
7. **Console Errors**: Copy/paste any errors from browser console
8. **Performance**: FPS if performance-related

### Example Bug Report

```markdown
**Bug**: Player falls through floor

**Browser**: Chrome 120.0.6099.109
**OS**: Windows 11

**Steps**:
1. Load application at localhost:3000
2. Wait for player to spawn and fall
3. Player passes through riverbed geometry

**Expected**: Player lands on surface at Y≈1-2
**Actual**: Player falls infinitely (Y becomes large negative number)

**Console Errors**:
```
Warning: Physics not initialized
```

**Screenshot**: [attached]
```

## Next Steps

After verifying the current fix works:

1. Implement respawn system (when player falls off track)
2. Add checkpoint system for progress saving
3. Create debug camera mode (toggle with 'C' key)
4. Add performance monitoring overlay
5. Implement unit tests for critical functions
