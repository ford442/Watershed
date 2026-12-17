# Per-frame allocation — Phase 0 baseline and Phase 1 lint inventory

Captured 2026-09-17 against `a97a15a` with `verification/alloc_profile.mjs`.

**Verdict up front: allocation is not a measurable share of frame time in
application code.** No `useFrame`-body allocation site — from any of the files
the R3F lint rules flag — appears anywhere in the top-25 allocators, in either
measured scene. The per-frame-allocation cleanup is therefore *not* worth
doing on performance grounds. What lands instead is this baseline, the lint
inventory below, the `#415` annotations in `SplashSystem.tsx`, and the CI
warning ratchet. That is the outcome the issue lists as explicitly acceptable.

---

## Harness

`verification/alloc_profile.mjs`, run against a **production** `vite build`
served by `vite preview` (not the dev server — React's dev-mode `jsxDEV` path
swamps everything else and is not what ships).

```bash
pnpm build && pnpm preview --port 3100
ALLOC_SETTLE_MS=45000 ALLOC_SAMPLE_MS=60000 \
  WATERSHED_URL=http://127.0.0.1:3100 node verification/alloc_profile.mjs
```

- **Bytes allocated**: CDP `HeapProfiler` sampling profiler (4096 B interval)
  over a 60 s window, after a 45 s settle so chunk-pool warm-up, decoration
  instancing and shader compilation are not counted as per-frame cost.
- **GC**: `MajorGC` / `MinorGC` complete events from the v8 trace.
- **Frame time / heap / physics step**: in-page rAF probe,
  `Performance.getMetrics`, and `window.__watershed.physicsPerf`.

### Read the frame-time column with care

The container has no GPU; Chrome runs SwiftShader, so the frame loop turns at
**~0.5 FPS**. Consequences, and why the conclusion survives them:

- Frame-time p50/p95/max are software-rasteriser numbers. They are **not** a
  proxy for the 60 FPS target. They are recorded only so a post-change run
  under the identical harness has something to diff against.
- Per-*second* rates under-represent `useFrame` work by ~100×, because ~100×
  fewer frames run per second. **Bytes per frame is the honest normalisation**
  and is what the table reports.
- The distortion applies equally to every per-frame allocator, app and vendor
  alike, so the *share* column — which is the actual finding — is unaffected.

---

## Phase 0 — baseline

| Metric | Ordinary biome (seg 2) | Waterfall (seg 14) |
|---|---|---|
| Frames sampled / window | 34 / 60 s | 34 / 60 s |
| Frame time p50 / p95 / max (ms, SwiftShader — not hardware) | 1980 / 2271 / 2272 | 1975 / 2319 / 2426 |
| **Bytes allocated per frame** | **363 KB** | **375 KB** |
| Total allocated in window | 12.35 MB | 12.74 MB |
| GC events (Major / Minor) | 8 / 34 | 8 / 39 |
| **GC pause max / mean (ms)** | **42.8 / 1.90** | **55.7 / 1.08** |
| GC total in window | 679 ms (1.1 % of wall clock) | 633 ms (1.1 % of wall clock) |
| JS heap used | 82.5 MB | 78.7 MB |
| JS heap total | 112.7 MB | 138.4 MB |
| Physics step avg / p95 / max (ms) | 0.02 / 0.03 / 0.28 | 0.02 / 0.03 / 0.07 |
| Rigid bodies / colliders / collision triangles | 84 / 21 / 3620 | 84 / 21 / 3620 |
| Page errors | 0 | 0 |

### Where the bytes come from

| Bundle | Ordinary biome | Waterfall |
|---|---|---|
| `vendor-three` (three.js internals) | 10.39 MB — **84.1 %** | 10.76 MB — **84.5 %** |
| `index` (**all** of `src/` + React + drei + fiber + zustand) | 1.16 MB — 9.4 % | 1.20 MB — 9.4 % |
| native | 0.76 MB — 6.2 % | 0.73 MB — 5.7 % |
| `vendor-rapier` | 34 KB — 0.3 % | 45 KB — 0.4 % |
| wasm heap | 6 KB — 0.0 % | 0 |

Five sixths of all allocation is inside three.js's own renderer and is out of
scope for this repo. Everything `src/` does — *plus* React, drei, fiber and
zustand — accounts for 9.4 %, roughly **34 KB per frame**.

### What the app-code 9.4 % actually is

Top `index` chunk allocators, resolved through a source-mapped build:

| Ordinary biome | Waterfall | Source |
|---|---|---|
| 100.3 KiB | 112.4 KiB | `Environment/Mushrooms.tsx:138` |
| 96.3 KiB | 80.3 KiB | `Environment/Mushrooms.tsx:127` |
| 72.3 KiB | 104.4 KiB | `Environment/Mushrooms.tsx:149` |
| 84.3 KiB | 56.2 KiB | `Environment/Pebbles.tsx:97` |
| 68.3 KiB | 84.4 KiB | `Environment/Wildflowers.tsx:205` |
| 67.5 KiB | 60.2 KiB | `Environment/Driftwood.tsx:51` |
| 52.2 KiB | 92.4 KiB | `Environment/Pinecone.tsx:34` |
| 52.2 KiB | — | `NonEmptyInstances.tsx:28` |
| 44.2 KiB | 64.3 KiB | `Environment/Reeds.tsx:174` |
| 44.2 KiB | 64.3 KiB | `Environment/Ferns.tsx:159` |

Every one of these is an `instances.map(d => <Instance … />)` **render** call —
React element creation when a track segment recycles through the treadmill —
not a `useFrame` body. The placement data behind them is already `useMemo`'d.
This is inherent to the R3F `<Instance>` pattern, it is bursty rather than
per-frame, and it is *inflated* here for the same reason the frame rate is
low: the camera covers 60 s of downstream travel in 34 frames, so segment
recycles per frame are ~100× over-represented.

**Not one lint-flagged `useFrame` allocation site appears in either top-25.**

This corroborates the issue's own thesis from the other direction: the files
the R3F rules flag hardest (`PhysicsDebugOverlay.tsx`, `SplashSystem.tsx`,
`useRaftControls.ts`) contribute nothing measurable, while the files that do
show up (`Mushrooms`, `Pebbles`, `Driftwood`, `Pinecone`) carry zero R3F
warnings between them. Lint warning count and allocation cost are unrelated
in this codebase.

---

## Phase 1 — lint inventory

`eslint . -f json`, bucketed. **0 errors, 296 warnings** at `a97a15a`.

### By rule

| Count | Rule |
|---|---|
| 127 | `@typescript-eslint/no-unused-vars` |
| 82 | `@react-three/no-new-in-loop` |
| 45 | `react-hooks/exhaustive-deps` |
| 28 | `@react-three/no-clone-in-loop` |
| 6 | `no-useless-assignment` |
| 4 | `no-unused-vars` |
| 3 | `@typescript-eslint/no-unsafe-function-type` |
| 1 | `no-constant-binary-expression` |

**The R3F share is 110 of 296 — 37 %.** The single largest bucket is unused
vars, which has nothing to do with allocation.

### By directory (warnings)

| Count | Directory |
|---|---|
| 75 | `src/components` |
| 49 | `src/vehicles` (30 of them `RaftVehicle`, 12 `RunnerVehicle`) |
| 27 | `src/components/Environment` |
| 22 | `src/systems/water` |
| 19 | `src/components/TrackSegment` |
| 10 | `src/workshop` |
| 9 | `src/hooks` |
| 6 | `src/utils` |
| ≤4 each | `src`, `src/systems/audio`, `verification`, `src/systems/map`, `src/systems/pools`, `src/experience`, `src/materials`, `src/rendering`, `src/systems/lod`, … |

### R3F warnings by file

| Count | File |
|---|---|
| 27 | `src/components/PhysicsDebugOverlay.tsx` — debug-gated, not mounted in normal play |
| 21 | `src/systems/water/SplashSystem.tsx` — 16 of them load-bearing, see below |
| 14 | `src/vehicles/RaftVehicle/hooks/useRaftControls.ts` (its step moved onto SimCore in #577 A.1: `RaftPhysicsStep.ts`) |
| 7 | `VehicleTuner.tsx` (its segment sampler removed in #554 A; deleted in #577 A.2 — now `systems/vehicle/vehicleTunerSimSystem.ts`) |
| 6 | `WaterFlowForces.tsx` (deleted in #554 — never ran, superseded by `WaterForceSystem`) |
| 6 | `src/components/WaterReflection.tsx` |
| 5 | `src/components/WeatherSystem.tsx` |
| 4 | `FloatingDebris.tsx` (deleted in #465 — had no importer) |
| 4 | `src/components/TrackSegment/PondFog.tsx` |
| 3 | `src/components/EnhancedSky.tsx` |
| 3 | `src/components/PostProcessingPipeline.tsx` |
| ≤2 each | `useWaterFlowField.ts`, `CollisionParticles.tsx`, `FloatingObjectManager.tsx`, `IceSpray.tsx`, `ReactiveAudio.tsx`, `WasmWaterForceTest.tsx`, `SceneLighting.tsx`, `useRiverAudio.ts`, `LODManager.tsx` |

---

## The `SplashSystem.tsx` / #415 conflict

*Historical.* 16 of `SplashSystem.tsx`'s 21 R3F warnings were the eight
`Float32Array` WASM heap views re-derived inside the frame callback, in two
blocks (splash and mist) — the fix for #415 while the module shipped
`ALLOW_MEMORY_GROWTH=1`, where a growth replaced the `ArrayBuffer` and
silently detached every view made over the old one. The heap is fixed-size
now (`ALLOW_MEMORY_GROWTH=0`), and the WASM particle integrate that held those views
(`systems/pools/nativeParticles.ts`) is gone, so none of this applies.

`no-new-in-loop` is a bare `CallExpression[callee.name=useFrame] NewExpression`
selector and could not tell a wasteful `new THREE.Vector3()` from the heap
rebind that growth needed then; both blocks carried an
`eslint-disable`/`eslint-enable` pair naming #415 until the views moved out of
the frame callback.

---

## The ratchet

`.github/workflows/build.yml` runs `pnpm lint --max-warnings 0` (280 when the
ratchet was introduced — 296 minus the 16 warnings the #415 annotations
suppress — then 249, 150 after #503, 138, 19 after #521 F, which left no R3F
allocation warning anywhere, 18 after #535, and 0 after #554 E, which
triaged the last `react-hooks/exhaustive-deps` warnings and removed every
`eslint-disable` for that rule). Any warning now fails the build.

Never raise it: fix the warning, or scope the rule off in `eslint.config.js`
with the reason. It covers every
rule in the backlog rather than just the two R3F ones, and needs no
commit-hook infrastructure and no per-directory severity overrides in
`eslint.config.js`.

## Texture VRAM: Rock031 JPG vs KTX2 (#466 Phase D, 2026-10-08)

Computed from dimensions × the GPU format three uploads (all maps 1024², full mip chain = ×4/3). This is deterministic, not sampled: SwiftShader exposes no compressed formats, so this harness can't capture the KTX2 path, and `renderer.info.memory` counts textures, not bytes.

| Path | Upload format per map | Per map | 5 maps | Download |
|------|-----------------------|---------|--------|----------|
| JPG (before; also any GPU with no compressed format) | RGBA8 (decoded on the main thread) | 5.59 MB | **27.96 MB** | 5.3 MB |
| KTX2, desktop (BPTC; ETC1S and UASTC both → BC7) | 1 B/px | 1.40 MB | **6.99 MB** (4.0× less) | 2.8 MB |
| KTX2, mobile ETC2 (ETC1S → ETC1 RGB, UASTC → ETC2 EAC) | 0.5 / 1 B/px | 0.70 / 1.40 MB | **4.89 MB** (5.7× less) | 2.8 MB |
| KTX2, ASTC (UASTC → ASTC 4×4; ETC1S → ETC1 RGB) | 1 / 0.5 B/px | 1.40 / 0.70 MB | **4.89 MB** | 2.8 MB |

KTX2 also removes the JPG decode, and the full-resolution RGBA staging copy, from segment streaming. Choice and fallback: `src/rendering/ktx2Textures.ts`. Encoder: `scripts/build-textures.mjs`, which needs the pinned KTX-Software `ktx` (`textures/KTX_VERSION`, `bash scripts/ktx-pinned.sh`) and is dev-only. Re-measure on a real GPU with the Chrome task manager "GPU memory" column if the set grows.

## #554 B.1 — SWE textures as half floats (2026-11-11)

| Path | Before | After |
|---|---|---|
| SWE η + surface upload (`sweHost.uploadHeightTexture`) | zero-copy: the textures' `image.data` aliased the sim's `Float32Array`s (`FloatType`, unfilterable without `OES_texture_float_linear`) | one `Uint16Array` per texture, allocated with it in `WaterForceSystem` and reused for the sim's life; `packHalfFloats` (`systems/water/halfFloatPack.ts`) writes them in place on each new `fieldVersion` — **0 bytes per frame** |
| Cost per upload, 128 × 80 window (51,200 values: η + 4 surface channels) | none on this thread | ~0.12 ms in Node / V8 (the bulk table pass over the source's bits); `THREE.DataUtils.toHalfFloat` per value was ~0.6 ms, which is why it is not used |
| Bytes handed to `texImage2D` per upload | 204,800 | 102,400 |

The test that pins it: `WaterForceSystem.scroll.test.tsx` asserts the flow texture's `image.data` is the same array across step and no-step frames, and that both textures are `HalfFloatType` + `LinearFilter`.

## #503 B — hidden allocations hoisted (2026-10-21)

The vehicle physics helpers called from `useFrame` (invisible to
`no-new-in-loop`) now use module scratch objects and one reusable Rapier `Ray`;
raft foam / shed spray and both vehicles' collision bursts are `ParticlePool`s
drawn by one `InstancedMesh` each instead of per-particle React children.

Same harness, production builds of `main` (`ff9bf71`) and the #503 B commit,
served by `vite preview`, `ALLOC_SETTLE_MS=30000 ALLOC_SAMPLE_MS=40000`:

| Case | Before (B/frame) | After (B/frame) | GC max before → after |
|---|---|---|---|
| Ordinary biome (seg 2) | 920 | 946 | 13.4 → 13.9 ms |
| Waterfall (seg 14) | 1004 | 1211 | 14.5 → 18.6 ms |

Both sides are inside the sampler's 4 KiB interval, and both are dominated by
`vendor-three` (≈ 80 %). The measurement agrees with the 2026-09-17 verdict:
app-code allocation is not a measurable share of frame time under this
harness. The hoisting landed for correctness (the particles render from
`useFrame` now, not when something else re-renders the vehicle) and for the
lint ratchet, not for a measured speed-up.

## #521 D — the runner step, measured in isolation (2026-10-28)

The page-level harness above cannot see the runner step's own garbage under
three.js's. `src/vehicles/RunnerVehicle/hooks/runnerStep.alloc.perf.test.ts`
(`pnpm test:perf`) measures it directly: a stub Rapier whose reads return the
same objects, a live run, terrain warm, grounded, running forward at full
stamina, no debug page — once with no segment frame published and once under
one (V8 inlines the envelope lookup differently in the two). It collects (`v8.setFlagsFromString('--expose-gc')`),
steps 5,000 times and reads the heap; a scavenge inside the window fails the
test.

| | B/step |
|---|---|
| Before (the 575-line `updateRunnerPhysics`) | ~3,000 |
| After (2026-10-28) | ≤ 17 |
| After the envelope lookup fix (2026-11-04) | **0** (budget: < 2; the window shows a fixed 4,344 B of measurement overhead — 0.87 B/step at N = 5,000, 0.22 at N = 20,000) |

#559 C moved each stage into its own module under
`src/vehicles/RunnerVehicle/hooks/runnerStep/` (the stage list stays in
`RunnerPhysicsStep.ts`); each reused argument object moved with the stage that
fills it, and the test's budget still holds.

What went, in order of size:

- A `Map`, two closures and ~10 argument / impulse literals per step → the
  runner's reused `RunnerStepScratch` (`runnerStepScratch.ts`): one impulse
  tally, one scratch vector, argument objects rewritten field by field.
- The debug snapshot (~8 literals, two `filter`/`slice` copies) → built only
  when `queryFlags().debugGlobals` (`?debug`, `?physicsDebug`, `?screenshot`);
  the impulse / contact windows are pruned in place.
- `getConfig()` (a spread per step), `getSurvivalModifiers` (a fresh object
  per read; now one shared object, recomputed when its inputs change), the
  zustand stamina write at full stamina, the camera-follow `Vector3`, the
  query-string parse per step (`queryFlags`, read once per mount).
- V8 number boxing: a closure in `calculateSlopeAngle`'s fallback forced a
  context object on every call; doubles passed into non-inlined calls
  (`scratchRay(x, y, z, …)`, `setBodyFriction(f)`, `advanceClock(dt)`) and a
  double kept in a `{ current }` ref (that hidden class is shared by every ref
  in the app, so the field is tagged and each write boxes) — moved into
  fields of objects with their own shape (`fovState`, the frame's `friction` /
  `damping`, the collision tracker's `clock`).

The last 16 B was one boxed number: the envelope lookup passed `pos.z` into
`findSegmentFrameAtZ` / `indexOfSpanAtZ`, and with no frame published V8 did
not inline that call, so every step boxed the body's z. The lookup now takes
the position (`findSegmentFrameAt` / `indexOfSpanAt` in `segmentFrames.ts`)
and reads `z` inside; `SimCoreTick` uses the same form. Found with
`HeapProfiler.startSampling` at an 8-byte interval (attributes to
`checkBodySanity`, the non-inlined caller), then bisected. The rule stands for
the rest of this path: no double crosses a call V8 may not inline — pass the
object, or keep the number in a field of an object with its own shape. The test measures the
shipping JIT's inlining, not a worst case. Real Rapier allocates for `translation()`, `linvel()` and
each ray hit inside its WASM binding; that is outside this code.

Also on the frame path: `ChunkManager.update` / `detectBiome` refill reused
arrays and read cached z spans instead of `map().filter()` and two
`getPoint()` vectors; `WaterForceSystem` publishes
`window.__watershed.waterForce` only on a debug page; `SimCoreTick`,
`TrackManager` and the lifecycle OOB check resolve the envelope into a reused
object; `SplashSystem` spawns from one scratch vector. ESLint now makes
`@react-three/no-new-in-loop` / `no-clone-in-loop` **errors** in `src/sim`,
`src/systems`, `src/vehicles`, `src/physics` and `src/components/Obstacles`.
