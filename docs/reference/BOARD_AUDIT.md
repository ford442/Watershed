# Board audit — closed ≠ landed (#608)

> **Superseded on 2026-12-27 (#656 A).** This is the 2026-12-09 snapshot, kept as the record of that
> walk. Many of its MISSING and NONE rows have landed since. The rows marked NONE were checked again
> at `9a65354`; what is still open is in the remainder table of [`BOARD.md`](./BOARD.md), which is
> the live list. Do not take an open item from this file.

On 2026-12-09 every issue closed since 2026-11-19 was walked item by item against `main`
(`bafe5ed`, before the #608 splits; the splits move code but add no features). Each checklist
bullet is **LANDED**, **PARTIAL**, **MISSING** or **UNVERIFIABLE** (CI, GPU, Lighthouse and timing
figures cannot be checked from a checkout), with the commit that proves it and the file it lives in.
"Owner" names the open issue that now carries the remainder; **NONE** means no open issue covers
it yet and it needs one.

Open re-cuts: #609 rendering (TSL by default, one context path, WebGPU auto, reversed-Z, delete
GLSL) · #610 hazards · #611 stones / unlocks / Workshop timeline / Verify river · #612 Director ·
#613 river voice.

**Rule (also in [`BOARD.md`](./BOARD.md)):** an epic closes only when every item links to a SHA on
`main`. An item that is not done is moved to a new open issue, by number, in the closing comment.

## Summary

| Issue | Verdict |
|---|---|
| #574 | closed with 5 items missing — none covered |
| #575 | closed correctly |
| #576 | 15 missing, 4 partial — #609 covers the TSL default / context path / GLSL deletion; 9 items NONE |
| #577 | 4 missing, 6 partial — #611 covers Verify river; rival ghost, delta raft in replay smoke, 06:00/14:00 finish baselines NONE |
| #578 | 17 missing — covered by #610–#613 except phase C packs, live SWE preview, TransformControls, `.wsprofile` / `.wschallenge`, photo mode, 24 h timeline axis |
| #590 | closed correctly |
| #592 | closed correctly (green-main acceptance unverifiable) |
| #593 | 1 missing, 1 partial (browser restart does not dispose the RunContext; `RunStoreBridge` split) — NONE |
| #594 | ~14 missing/partial — #609 (z-fight check and program-count comparison only implied) |
| #595 | ~12 missing/partial — visual water field and weather particles landed since (#595 C follow-up); waterfall perf gate (#592), indirect-draw cull (blocked on three) remain |
| #596 | 4 missing/partial — Workshop Verify river #611; racer rival ghost, delta raft in replay smoke NONE |
| #597 | ~19 missing — only the damRelease hazard and offline shell (E) landed; C packs, D.3/D.4, 24 h hazard track NONE |
| #600 | closed correctly |

**Update, GLSL-escape-hatch deletion:** the verdict counts above are as of `bafe5ed`. The deletion of the escape hatch (#609 item 6) and the #576 / #594 residue closed these rows, each marked LANDED below with its evidence: #576 B.2 (`maxMismatch`, moot: the parity gate is gone), B.3 (AA mapping), B.4 (knip ignore), D.4 (GPU-loss recovery in visual smoke), E.1–E.3 (dual hosts, JSM post path, `as unknown as` casts, the allowlist guard) and F.2 (`PARTICLES_*`); #594 E.1 and its `onBeforeCompile` acceptance row; and #574 C.3's "r178" residue. The warm-up gate row (#576 A.2) is unchanged.

**Not covered by any open issue** (needs an issue before the next epic closes): #574 (pass classes
out of `PostProcessingPipeline`, `GameHUD` split — both done by #608 — green-main run streak, F3
render-target counter), #576 phase E residue (warm-up gate 5000 ms vs 1 s, now 2000 ms measured; the AA mapping, 8
`as unknown as` casts, device-lost smoke tests and `PARTICLES_*` removal landed with the GLSL deletion), #577/#596 (rival ghost,
delta raft replay smoke, 06:00/14:00 baselines), #593 D.3, #595 (indirect cull; the water field and
weather particles landed), #597/#578 C–D (pack pipeline, live SWE preview, TransformControls, `.wsprofile`,
photo mode).


Verified against main @ bafe5ed (2026-12-09). "Open re-cut" = #608–#613. None of #609–#613 covers the items below (#609 = GLSL-to-TSL default, #610 hazards, #611 stones/Workshop, #612 Director, #613 river voice). #592 (closed) already re-cut part of #574's remainder.

## #574 Foundation (A–E)

**Closed with 5 items missing/partial (2 PARTIAL, 1 MISSING, 2 acceptance criteria failing or unverifiable); the main-green criterion currently fails.**

| item | status | evidence | owner of remainder |
|---|---|---|---|
| A.1 payload budget under ceiling | PARTIAL | Reasoned raises in `build-budget.json` (adef4f0, later 142396d). The latest main run (bafe5ed lineage, 243f926) fails the "Payload budget" step of "Build without Emscripten". | NOT covered by any open issue (#592 closed) |
| A.2 perf-gate decision written down | LANDED | adef4f0, `verification/perf-baselines/README.md` ("Decision: the segment-build failure", baseline not regression) | n/a |
| A.3 `check-install-fresh.mjs` at head of typecheck and test | LANDED | adef4f0, `scripts/check-install-fresh.mjs`, `package.json` scripts `typecheck` and `test` | n/a |
| B.1 build once, jobs download `build/` | LANDED | adef4f0, `.github/workflows/build.yml` (upload-artifact at :108; smokes `needs: build-without-emscripten`; `.github/actions/browser-suite` downloads it) | n/a |
| B.2 `unit` / `lint` / `typecheck` own parallel jobs | LANDED | `.github/workflows/build.yml` jobs `typecheck`, `unit`, no `needs` on the build | n/a |
| B.3 puppeteer browser cache by version | LANDED | adef4f0, `.github/actions/browser-suite/action.yml:39-42` (key = puppeteer version) | n/a |
| B.4 `profile:spawn` compared in CI (report only) | LANDED | `.github/workflows/build.yml:433-439` (`perf_compare.mjs spawn`) | n/a |
| C.1 `scripts/board.mjs` + `--check` in CI | LANDED | adef4f0, `scripts/board.mjs`, CI job "Board matches the issue list". That job FAILS on the latest main run (BOARD.md stale vs issue list). | NOT covered (BOARD.md needs regenerating) |
| C.2 remainder table rewritten with owners | LANDED | `docs/reference/BOARD.md` remainder table (owners #592–#597; later re-cut as #608–#613) | n/a |
| C.3 doc fixes (`getSegmentConfig`, R3F 9.4, `.jsx`/EffectComposer), delete browserslist, homepage, cspProbe | LANDED | adef4f0. `package.json` has no browserslist or homepage; (planned: <src>/rendering/cspProbe.ts) is gone; CLAUDE.md and AGENTS.md no longer match the stale strings. The "r178" residue is gone: `applyRendererContextOptions.ts` and `nodeLibraryBridge.ts` no longer cite it, and the two `*.validate.ts` hits are generated `err178` identifiers, not comments. | n/a |
| D.1 `placement.ts` split by family + header/reader | LANDED | 9cdbb55 (#579 split). `src/terrain/placement/{format,writer,rocks,vegetation,atmosphere,fauna,glacial,authored,frame,row,inputs}.ts`; `placement.ts` is now 153 lines | n/a |
| D.2 `SettingsPanel` one component per page | LANDED | f1f0cc7, `src/ui/settingsPanel/` (`SettingsPanel.tsx` 134 lines). Path differs from the issue's (planned: <src>/ui/settings/). | n/a |
| D.2 `DebugPanel` one component per section | LANDED | f1f0cc7, `src/components/debugPanel/` (`DebugPanel.tsx` 164 lines) | n/a |
| D.2 `PostProcessingPipeline` pass classes into `components/postProcessing/` | MISSING | `src/components/PostProcessingPipeline.tsx` is 849 lines and still defines `GodRaysPass`, `RenderScaleUpscalePass`, `SceneRenderPass`, `DisplayTransformPass`. `components/postProcessing/` only holds `composerPassModules.ts`, `nodePostPipeline.ts`, `postFrameParams.ts`, `tracePass.ts`. | NOT covered. #609 deletes GLSL and may delete this file, but it does not scope the split. |
| D.2 `GameHUD` one component per section | MISSING | `src/components/GameHUD.tsx` is 725 lines; only `HudText` and a few lazy chunks were extracted (no section split). It is under the 900 fail line. | NOT covered |
| D.3 line ceiling in `check-systems-layout.mjs` (warn 600, fail 900, allowlist) | LANDED | 135a483, `scripts/check-systems-layout.mjs:70-71`. Largest non-test module is 849 lines. | n/a |
| D.4 placement/*, `segmentMeshBuild`, `terrainTile` on strict-buffers | LANDED | 3516f0b, `scripts/strict-buffers.json`; the later files are in #600 below | n/a |
| E.1 viewport render scale | LANDED | See #590 below (f147878, 2109396, 478c163) | n/a |
| E.2 one shadow map type on every tier | LANDED | 37e19f7, `src/rendering/deriveRendererContextOptions.ts` (tiers differ by `shadowMapSize`); test at `deriveRendererContextOptions.test.ts:174` | n/a |
| E.3 no per-frame React state in segments / distance | LANDED | d405616, `TrackSegmentMeshes.tsx:327-330` (transient `useGameStore.getState().setDistance`) | n/a |
| Acceptance: three consecutive green runs on main | MISSING | The last 8 main runs are all `failure`. The latest fails on Payload budget and Board check, and 6 browser jobs are skipped. | NOT covered |
| Acceptance: PR run under 12 min | UNVERIFIABLE | Needs CI wall-time measurement | n/a |
| Acceptance: placement/mesh goldens, input/replay smokes, campaign identical | UNVERIFIABLE | Needs a browser or CI run; the smokes are skipped on main right now | n/a |
| Acceptance: RT-counter in F3 panel; preset change compiles 0 programs | PARTIAL | RT/texture counters go to the trace (`src/rendering/FrameWorkTimer.tsx`, "renderer textures") and are gated in `verification/perf_trace_smoke.mjs`. Not found in the F3 panel (`src/components/debugPanel/RendererSection.tsx`); the 0-program preset-change check was not found either. **Update (#620):** F3's Renderer section lists programs, textures, render targets and geometries live (A.3); `pnpm test:perf-trace` walks the presets twice and lists what the second walk compiles — not 0 yet (18 on the meander), gated as a per-map ratchet (C.1). | #620 |
| Acceptance: entry/boot JS under ceilings | MISSING (currently failing) | See A.1: the Payload budget step fails on main | NOT covered |

## #575 Native ABI

**Closed correctly (all code items landed; 3 acceptance items unverifiable offline).** Commits: e6bf47b (A, B), 7845907 (C), 8b533f3 (D).

| item | status | evidence | owner of remainder |
|---|---|---|---|
| A.1 forces: non-finite row zeroed + `WS_PARTIAL`; TS fallback parity; `simForces` skips flagged rows | LANDED | e6bf47b, `emscripten/forces.cpp:93,146`, `src/systems/water/waterForceFallback.ts:57-62`, `src/sim/simForces.ts` (`FORCE_FLAG_REFUSED`, refused plane) | n/a |
| A.2 `applySWEEvent` clamps/refuses (`WS_BAD_ARG`); shared constants; `hydroEvents` rejects same range | LANDED | e6bf47b, `emscripten/swe.cpp:844`, `abi.def:63-65` (80 m / 200 / 1 s), `src/systems/water/hydroEvents.ts:189-209`, `hydroEventRange.drift.test.ts`. Authored out-of-range events are skipped at parse; the schema radius max is 50. | n/a |
| A.3 bed sanitised on write, repairs counted | LANDED (in TS) | e6bf47b, `src/systems/water/sweBedGuard.ts`, `WASM.md:679` (not in a C++ `setBed*`, which does not exist) | n/a |
| A.4 finiteness oracle in `forces_fuzz.cpp` + seeds | LANDED | e6bf47b, `emscripten/forces_fuzz.cpp:88-111`, `emscripten/fuzz-seeds/{forces,swe}/` (`nan-pos-y`, `inf-vel-x`, `huge-vel-x`, `event-huge-radius`), `scripts/fuzz-seeds.mjs --check` in typecheck | n/a |
| B.1 `abi.def` + `gen-abi.mjs` generating C, TS, arity table, constants, WASM.md table | LANDED | e6bf47b, `emscripten/abi.def`, `scripts/gen-abi.mjs`, `emscripten/abi_generated.h`, `src/systems/water/wasmAbi.generated.ts` | n/a |
| B.2 hand copies deleted; drift test becomes `gen-abi --check` | LANDED | e6bf47b, `package.json` typecheck runs `gen-abi.mjs --check`; `wasmAbiVersion.drift.test.ts` is gone; mirrored constants (`PARTICLE_SOA_PLANES`, `ROUTING_SUBREACHES`, `WATER_FORCE_*`) now generated from `abi.def:59-60` | n/a |
| B.3 brands (`Ptr`, `Seconds`, `Metres`, `Cells`) adopted at call sites | LANDED | e6bf47b, `src/systems/water/wasmUnits.ts`, used in `sweSim.ts`, `workerSweSim.ts`, `simForces.ts`, `riverRouter.ts` | n/a |
| C.1 `.first(N)` on scratch spans | LANDED | 7845907, `emscripten/swe.cpp:285,497-504` | n/a |
| C.2 `[[nodiscard]]` on status returns; particles return a status, seed via out-param | LANDED | 7845907, `emscripten/chores.h:15-27` (25 uses), `emscripten/particles.cpp:31,79` (`seedOut`) | n/a |
| C.3 host `-fno-exceptions -fno-rtti`; dead link flag and `build-threads` ignore removed; stale doc pointers fixed | LANDED (one residue) | 7845907, `emscripten/CMakeLists.txt:239,256-261`. Residue: `WASM.md:16,66,618` still point at `WatershedWasm.ts`, which does still exist as `src/systems/water/WatershedWasm.ts` (the heap helpers), so the pointers are valid for those helpers. | n/a |
| C.4 fuzz corpus cached per target/week, `-merge=1`; `.clang-format` + format check in `lint:native` | LANDED | 7845907, `.github/workflows/build.yml:716-732` (actions/cache keyed by ISO week), `scripts/native-fuzz.sh:8`, `emscripten/.clang-format`, `package.json` `lint:native` (`clang-format --dry-run --Werror`) | n/a |
| D.1-D.3 dry-front measurement, decision recorded | LANDED | 8b533f3, `emscripten/host_smoke.cpp`, `WASM.md:684-712`. Drift is -0.14 % worst and the `max(0,d)` clamp never fires (0). The CFL change was not made, and the goldens are unchanged, which was the allowed branch. | n/a |
| Acceptance: swap in `abi.def`/`bindings.cpp` fails the native build; TS swap fails tsc where brands differ | LANDED (design) | `abi.def` header comment; gen-abi checks the prototype in each header (not exercised here) | n/a |
| Acceptance: `.wasm` under 45 kB | LANDED | `public/watershed_native.wasm` is 38,610 B (budget 45,000) | n/a |
| Acceptance: fuzz job covers more edges than a cold run; host/wasm digest bit-identical; `test:wgsl`, replay smoke identical | UNVERIFIABLE | Needs CI runs and fuzz coverage output | n/a |

## #590 (#574 E.1) Viewport render scale

**Closed correctly (the code landed; the GitHub comment saying "blocked" was a Copilot session that stopped, and the work landed through PR #591 / 478c163). 3 acceptance measurements are unverifiable.**

| item | status | evidence | owner of remainder |
|---|---|---|---|
| 1 Instrument RT/texture counts; sweep baseline in `perf_trace_smoke` | LANDED | 23d3867, 4ce2742, `verification/perf_trace_smoke.mjs:179-215,452`; `src/rendering/FrameWorkTimer.tsx` ("renderer textures") | n/a |
| 2 Freeze drawing buffer at ceiling; `dprCeiling` split; no `setDpr`; Canvas never remounts | LANDED | f147878, `src/rendering/deriveRendererContextOptions.ts` (`dprCeiling`, `renderScale`), `src/boot/RendererBoot.tsx:31`, `src/rendering/RendererQualitySync.tsx` has no `setDpr` (the only `setDpr` left is a test fake in `src/App.graphicsBoot.test.tsx`) | n/a |
| 3 Pure helper `renderScaleViewport(w,h,s,out)` with both unit modes | LANDED | f147878, `src/rendering/renderScaleViewport.ts` + `.test.ts` (s in 0.5/0.73/0.9/1, 1234x567) | n/a |
| 4 Scene pass: viewport/scissor on a full-size target | LANDED | 2109396, `src/components/PostProcessingPipeline.tsx` `SceneRenderPass` (:280-320) | n/a |
| 5 Post chain reads scaled region, clamped; bilinear upscale; GLSL and node paths | LANDED | 2109396, `PostProcessingPipeline.tsx:184-248` (`renderScale` uniform, half-texel clamp), `RenderScaleUpscalePass` (:207); `src/components/postProcessing/nodePostPipeline.ts:143-165`; `VolumetricGodRays.tsx` | n/a |
| 6 Reflection target sized once from the ceiling, rendered at s | LANDED | 2109396, `src/components/WaterReflection.tsx:97-121,179-198` (sized from the now-constant drawing buffer; viewport/scissor from helper) | n/a |
| 7 `test:perf-trace` fails if RT/texture count rises after warm-up | LANDED | 2109396, `verification/perf_trace_smoke.mjs:452` ("render targets or textures grew after warm-up") | n/a |
| Acceptance: unit test `dprCeiling` same at s=0.5 and 1 | LANDED | f147878, `src/rendering/deriveRendererContextOptions.test.ts:253-258` | n/a |
| Acceptance: sweep leaves drawingBuffer unchanged, 0 allocations | UNVERIFIABLE | Needs a browser run of `pnpm test:perf-trace`; skipped on main CI at present | n/a |
| Acceptance: valve-step p95 / worst-frame numbers; s=1 visual-smoke match; advisory s=0.5 capture | UNVERIFIABLE | Measurements and CI. No s=0.5 capture exists in `verification/visual_smoke.mjs`. | n/a (advisory, optional) |
| Acceptance: `build-budget.json` unchanged, typecheck/lint/test pass | UNVERIFIABLE | Budget currently fails on main (see #574 A.1) | NOT covered |

## #600 (#574 D.5) Last five files on the strict-buffers ratchet

**Closed correctly.**

| item | status | evidence | owner of remainder |
|---|---|---|---|
| 0 BOARD.md updated | LANDED | d6c7e0d, `docs/reference/BOARD.md:51` | n/a |
| 1 SHA-256 goldens before any change | LANDED | 1f30fc7, byte goldens for segment buffers and the ghost codec | n/a |
| 2 meshMath, erosion, ghostCodec, nativeParticles, simForces on the ratchet, one commit each, in order | LANDED | 8c8639b (meshMath), 308a205 (erosion), b12cb61 (ghostCodec), 8b97fcc (nativeParticles), a2a9fd2 (simForces); merged in 243f926; listed in `scripts/strict-buffers.json` | n/a |
| Acceptance: `check-strict-buffers` ok, 0 errors in ratcheted dirs | LANDED | `docs/reference/BOARD.md:51` ("0 errors left there since #574 D.5"); `node scripts/check-strict-buffers.mjs` is part of `pnpm typecheck`, which passes ("Typecheck" job success) | n/a |
| Acceptance: build, budget, lint, test, campaign green | PARTIAL | Typecheck, Unit tests and Headless campaign jobs pass at the latest main run; Build without Emscripten fails on Payload budget (#574 A.1), so the budget criterion is unmet | NOT covered |
| Open question: should RATCHETED_DIRS grow | n/a | Question only | n/a |


Checked against the working tree at HEAD (191 commits). Open re-cuts read: #609 rendering, #610 hazards, #611 stones/Workshop, #612 Director, #613 river voice. #594-#597 are also closed re-cuts of these epics (BOARD.md lists them). Nothing offline could confirm CI results, GPU timings or Lighthouse.

## #576 TSL by default

**Closed with 15 items missing, 4 partial.** Only phase A, the particles part of F, and a few B pieces landed.

| item | status | evidence | owner of remainder |
|---|---|---|---|
| A.1/A.2 programs 731 to at most 80 in first 3 s | LANDED | 7bf741c: 731 -> 46 (`src/rendering/sharedInstancePrograms.ts`); `verification/shader_warmup_report.mjs` gates `WARMUP_MAX_FIRST_RUN` default 80 (on the one node backend since the GLSL deletion; worst of `WARMUP_RUNS` boots) | none |
| A.2 warm-up under 1 s, gated | LANDED (measured, not 1 s) | `verification/shader_warmup_report.mjs` gates `WARMUP_MAX_WARM_MS` default 2000 (was 5000). Measured on the one node backend, 3 boots under SwiftShader: compile step 1177 / 1225 / 1232 ms. 1000 ms is below what a CPU rasteriser links, so the gate sits at ~1.6x the worst run, with the reason written in the script header; run with `WARMUP_MAX_WARM_MS=1000` on a hardware GPU. | none |
| A.3 warm the node post pipeline | LANDED | 7bf741c: `src/experience/shaderWarmupRun.ts` | none |
| A.4 `three/webgpu` out of the entry via lazyModule | LANDED | The VFX node module is read from the lazy cache (`src/materials/vfx/createVfxMaterials.ts:19-30`, `getLoadedNodeMaterials`). | none |
| A.4 lower the entry ceiling in `build-budget.json` | MISSING | `entryMaxBytes` is 795,000 (was 772,000). Acceptance "entry JS lower than today" is not met. | NOT covered |
| B.1 canyon top-down fix and re-baseline `__material-tsl` | UNVERIFIABLE | Needs a GPU visual smoke. 1485c99 and c1732cb (#594 B.2) closed parity residues. | #609 item 1 |
| B.2 rock albedo/normal, mist, stars, weather, critter flap | PARTIAL | c1732cb (#594 B.2) closed particle, VFX and fog residues. #609 still lists TSL canyon moss/caustics and dusk stars as open. | #609 item 1 |
| B.2 every `maxMismatch` at most 2 % | LANDED (moot) | Done by the GLSL-escape-hatch deletion (#609 item 6, with the #576 / #594 residue). The parity gate (`pnpm test:post-parity`, `hostParity.ts`) is deleted: with one material language there is nothing to compare, so no `maxMismatch` remains. | n/a |
| B.3 one AA mapping (`msaa4` = 4 samples on both backends) | LANDED | Done by the GLSL-escape-hatch deletion (#609 item 6, with the #576 / #594 residue). `aaTierFor` is the one mapping (none / smaa / msaa4) and `aaSceneSamples` the one tier -> sample count: `msaa4` is the scene pass's `samples: 4` on native WebGPU and on the WebGL2 backend. Verified by unit tests (`nodeDriver.test.ts`, `postFrameParams.test.ts`) and a reading of three 0.185 (RENDERER.md, In-chain anti-aliasing); not measured on a GPU. | n/a |
| B.4 remove the knip ignore for `*NodeMaterial*.ts` | LANDED | Done by the GLSL-escape-hatch deletion (#609 item 6, with the #576 / #594 residue). `knip.json` no longer has the `src/materials/**/*NodeMaterial*.ts` ignore (the two parity-page entries went with their files). | n/a |
| C.1 TSL default in `resolveMaterialBackend` | LANDED (moot) | Done by the GLSL-escape-hatch deletion (#609 item 6, with the #576 / #594 residue). `resolveMaterialBackend` and its module are deleted: there is no backend choice, TSL is the only material language and `?material=` is not read. | n/a |
| C.2 TSL visual baselines primary | MISSING | Not flipped, because C.1 is not done. | #609 |
| C.3 perf-trace on TSL within tolerance, GPU-box check | UNVERIFIABLE | Needs a GPU box. | #609 "Done when" |
| D.1 app creates the WebGL2 context; canvas `antialias:false`, `depth:false` everywhere | MISSING | `src/rendering/deriveRendererContextOptions.ts:339` `EDITOR_ENVELOPE = {...CAPTURE_ENVELOPE, antialias:true}`; `depth` is still in the options (lines 74, 283). | #609 item 3 (generic "one context creation path"; the antialias/depth/alpha specifics are not listed) |
| D.2 remove `GameRendererOptions.antialias`/`powerPreference` | MISSING | `src/rendering/createRenderer.ts:25-26,86-87`; `src/boot/RendererBoot.tsx:45-46` still pass them. | #609 item 3 |
| D.3 `renderer:'auto'` and WebGL2 built from the probed context on init failure | MISSING | `src/rendering/createRenderer.ts:134` `forceWebGL = ... \|\| preference !== 'webgpu'`; no `auto` value. | #609 item 4 (auto only; the probed-context fallback is not listed) |
| D.4 device-lost and context-lost recovery tested on both paths in visual smoke | LANDED | Done by the GLSL-escape-hatch deletion (#609 item 6, with the #576 / #594 residue). `checkGpuLossRecovery` in `verification/visual_smoke.mjs` (`?debugGpuLoss=1`, `window.__watershed.loseGpu()`) forces a WebGL2 context loss and, when a hardware adapter exists, a native-WebGPU device loss, and requires a new canvas to draw frames again (`report.gpuLoss`). The device-loss leg is skipped on SwiftShader (CI); `VISUAL_REQUIRE_WEBGPU=1` turns the skip into a failure. Not run on a GPU box from here. | n/a |
| E.1 remove the 11 dual hosts, ESLint ban on `onBeforeCompile`/`ShaderMaterial` | LANDED | Done by the GLSL-escape-hatch deletion (#609 item 6, with the #576 / #594 residue). `git grep onBeforeCompile src` and `git grep ShaderMaterial src` are empty; `scripts/check-no-glsl.mjs` (in `pnpm typecheck`, empty `ALLOWED`) is a typecheck guard rather than the ESLint rule the issue named. | n/a |
| E.2 remove the JSM post path | LANDED | Done by the GLSL-escape-hatch deletion (#609 item 6, with the #576 / #594 residue). The node `RenderPipeline` is the only post chain; `PostProcessingPipeline.tsx` is 165 lines. | n/a |
| E.2 fix the 8 `as unknown as` casts in `nodePostPipeline.ts` | LANDED | Done by the GLSL-escape-hatch deletion (#609 item 6, with the #576 / #594 residue). `nodePostPipeline.ts` has none; the typed node wrappers are in `postNodes.ts`. | n/a |
| E.3 delete `check-glsl-hosts.mjs` and its allowlist | LANDED | Done by the GLSL-escape-hatch deletion (#609 item 6, with the #576 / #594 residue). `check-glsl-hosts.mjs` became `check-no-glsl.mjs`; `glsl-hosts-allowlist.json` is deleted. | n/a |
| F.1 waterfall and splash as TSL `compute()`, one `ParticleField` interface, WASM path kept for WebGL2 | LANDED | f7aa103 (#595 A): `src/rendering/compute/particleCompute.ts` (`ParticleField`, `createParticleField`), `particleRecipes.ts`. Runs only when the node renderer is active, so only under `?material=tsl` today (`particleComputeGate.ts`). | none (default flip is #609) |
| F.1 count scales with quality, 20,000 on High with WebGPU | PARTIAL | `WATERFALL_GPU_CAPACITY` = 4096 (`src/components/Environment/waterfallFlow.ts:18`). 20,000 is not reached. | NOT covered |
| F.2 remove `PARTICLES_*` from the worker protocol on the WebGPU path | LANDED | Done by the GLSL-escape-hatch deletion (#609 item 6, with the #576 / #594 residue). `simWorkerProtocol.ts` has no `PARTICLES_*` members; `nativeParticles.ts` and `simParticles.ts` are deleted, and so is the CPU particle path (`?particles=cpu`). `particles.cpp` and its `abi.def` entries remain until an ABI bump retires them (see #595 A.2). | n/a |
| Acceptance: fresh profile boots TSL, `auto` picks WebGPU | MISSING | See C.1 and D.3. | #609 |
| Acceptance: no Canvas remount on quality change | LANDED | `src/rendering/RendererQualitySync.tsx` header. | none |
| Acceptance: smokes, post-parity, wgsl green | UNVERIFIABLE | CI results are not visible offline. | none |

## #577 raft/VehicleTuner on SimCore, headless maps, pilots, baselines, CLI

**Closed with 4 items missing, 6 partial.** The sim core, pilots, reports and CLI landed. Workshop and product uses did not, and the "cautious finishes every map" acceptance is not met.

| item | status | evidence | owner of remainder |
|---|---|---|---|
| A.1 `raftSimSystem`; guard covers the raft | LANDED | d1bfd52: `src/vehicles/RaftVehicle/raftSimSystem.ts`; `scripts/check-dependency-direction.mjs:80-81`. `useRaftControls.ts:64` keeps a `useFrame` for camera/visuals only. | none |
| A.2 VehicleTuner as SimSystem; delete `vehicleTunerFrame.ts` and `VehicleTuner.tsx` | LANDED | d1bfd52: `src/systems/vehicle/vehicleTunerSimSystem.ts`; both old files are absent. | none |
| A.3 spare pool slots `segmentId = -1` | LANDED | d1bfd52: `src/components/TrackSegment/spareSlot.ts` uses `Number.MIN_SAFE_INTEGER`, not -1 (neg ids are valid). | none |
| A.4 run-scoped state, interleave test | LANDED | f50a449 (#593): `src/sim/core/RunContext.ts`, `src/sim/headless/headless.interleave.campaign.test.ts` | none |
| B.1 `createHeadlessRun` for all five maps, both vehicles, map hand-offs | PARTIAL | d1ff828: `src/sim/headless/createHeadlessRun.ts`; raft only on delta. The `performSeamlessMapHandoff` coverage was not found. | NOT covered |
| B.2 one pin per map equal to the browser | PARTIAL | `src/sim/headless/browserPins.campaign.test.ts`: meander, delta, hydro pinned. Glacial and lumber are explicitly unpinned (their SWE water parts from the page's). | NOT covered |
| B.2 `test:replay-smoke` gains the delta raft run | PARTIAL | #617 A.3: `verification/replay_smoke.mjs` has a `delta-raft` run, opt-in (`REPLAY_SMOKE_RUNS=delta-raft`): the raft's browser replay is not yet deterministic (BALANCE.md, What it does not cover yet). | #617 A.3 |
| B.3 campaign job under 5 min, report sim s per wall s | PARTIAL | `simPerWall` is in `RunReport` (`docs/reference/BALANCE.md:60`). The baselines step has `timeout-minutes: 10`; the BALANCE doc mentions a 600-run sweep. The CI time was not measured. | none |
| C.1 `Pilot` interface over a player-visible observation | LANDED | 95b6d41, 7c1ec71: `src/sim/headless/pilots/pilot.ts` | none |
| C.2 cautious / racer / novice, seeded noise | LANDED | 7c1ec71: `pilots/cautious.ts`, `racer.ts`, `novice.ts` | none |
| C.3 pilot run exports a `.wsghost` that replays | LANDED | 7c1ec71: `src/sim/headless/report/pilotGhost.ts`; CLI `--ghosts` | none |
| D.1 `RunReport` JSON | LANDED | 7c1ec71: `src/sim/headless/report/runReport.ts` | none |
| D.2 baselines in `verification/campaign-baselines/`, CI fails on 5 % drift | LANDED | 7c1ec71 and d1ff828: 18 files (5 maps, vehicle-keyed); `.github/workflows/build.yml` "Balance baselines" step | none |
| D.2 "CI fails when a map stops being finishable by cautious" | LANDED | #617 D.3: `balanceRules` (`report/baseline.ts`) fails `pnpm campaign --baselines` on a cautious baseline with `finished:false` outside `CAUTIOUS_UNFINISHED_ALLOW` (empty, ceiling 0). Every cautious baseline finishes. | none |
| D.3 CI posts report diff as a PR comment | PARTIAL | Written to `$GITHUB_STEP_SUMMARY` plus an uploaded `campaign-reports` artifact (build.yml). No PR comment. | NOT covered |
| E.1 `pnpm campaign` with map/hour/pilot/seeds/assists/`--set`, worker_threads | LANDED | 7c1ec71: `scripts/campaign.mjs` (issue says `tools/campaign.mjs`); `--set` via `report/tunables.ts`. The assists flag was not checked. | none |
| E.2 `--sweep hour=0..23` | LANDED | `scripts/campaign.mjs:111-113`; BALANCE.md has a hydro sweep. | none |
| E.3 `docs/reference/BALANCE.md` | LANDED | 7c1ec71, 68aa8c2 | none |
| F.1 Workshop "Verify river" in a worker | MISSING | No `verifyRiver` or `createHeadlessRun` reference under `src/workshop`; `src/` outside headless has no consumer. | #611 (Verify river, novice pilot) |
| F.2 rival ghost from the `racer` pilot when no PB | MISSING | No consumer of `pilotGhost` in app code (grep of `src/` outside `sim/headless`). | NOT covered |
| Accept: dependency guard covers both vehicles, no `useFrame` steps gameplay | LANDED | See A.1, A.2. | none |
| Accept: headless pins for all five maps and delta raft equal browser | PARTIAL | See B.2. A raft probe fixture exists (`verification/fixtures/headless/delta_raft_probe.json`). | NOT covered |
| Accept: two interleaved runs equal solo | LANDED | f50a449 | none |
| Accept: cautious finishes every campaign map at 06:00 and 14:00 | LANDED | #617 D.1: baselines at 06, 14 and 18 for every map × vehicle × pilot (`<map>-<vehicle>-<pilot>-hHH.json`); every cautious run finishes. | none |
| Accept: `--map meander --seeds 100` under 60 s on 4 cores | UNVERIFIABLE | Needs the 4-core runner and a timing run. | none |
| Accept: pilot `.wsghost` replays in browser with identical splits | UNVERIFIABLE | The browser replay of a pilot ghost was not run. | none |
| Accept: assisted runs key apart (`meander~a3:seed`) in reports/baselines | UNVERIFIABLE | Not checked in `RunReport`/baselines. | none |

## #578 the river fights back (#553 re-cut)

**Closed with 17 items missing (E counted as one row), 0 partial.** Only phase A (the dam release) and most of F landed.

| item | status | evidence | owner of remainder |
|---|---|---|---|
| A.1 `damRelease` through the routed upstream stage | LANDED | 883a4aa: `hazardReleaseDischarge`, `RiverRouter.setRelease`, `hazardLive.ts` | none |
| A.2 telegraph: wall band, water-edge decal, palette keys, HUD glyph+word, horn, caption, haptic | LANDED | 883a4aa: `src/components/Hazards/HazardTelegraph.tsx`, `HazardBanner`, `telegraphGeometry.ts` | none |
| A.3 authored in `hydro_dam.json` at 14:00 only; `hydroContrast` case; schema | LANDED | 883a4aa: `src/maps/hydro_dam.json` (`hydro-dam-release`), `hydroContrast.release.test.ts` | none |
| A.4 proven headless: cautious survives, ignoring pilot does not | LANDED | 883a4aa: `src/systems/hazards/damRelease.campaign.test.ts` | none |
| B.1 `logJam` | MISSING | `HAZARD_KINDS` names it; no behaviour, no map entry (`grep '"hazards"' src/maps/*.json` = 1 file, hydro_dam). | #610 |
| B.1 `iceBridge` | MISSING | Same. | #610 |
| B.1 `flashFlood` | MISSING | Same. | #610 |
| B.2 river stones (placement category, collection, `.wsghost`) | MISSING | No match in `src/terrain/placement.ts`. | #611 A |
| B.3 (planned: <src>/systems/progression/) unlock table | MISSING | Directory absent. | #611 A |
| B.4 each map at least two hazards across two launch hours | MISSING | 1 hazard total (hydro). | #610 (each declared kind fires in a shipped map; "two per map" not stated) |
| C.1 `PARSE_GLB` on sim worker | MISSING | Not in `src/sim/simWorkerProtocol.ts`. | NOT covered |
| C.2 one pack per biome, 6-10 props each, KTX2 | MISSING | `public/packs/` and `assets/src/` hold `core` only. | NOT covered |
| C.3 `packMaxBytes` per biome | MISSING | `build-budget.json` has `core` only. | NOT covered |
| C.4 second and third rock texture sets | MISSING | `public/textures` is Rock031 only. | NOT covered |
| D.1 schema-driven inspector with coverage test | MISSING | `src/workshop/SegmentInspector.tsx` is still the 706-line hand-written one. | #611 B |
| D.2 24 h timeline | MISSING | No timeline under `src/workshop/`. | #611 B (segment timeline; the 24 h launch-hour axis is not stated) |
| D.3 live SWE preview in the editor | MISSING | Not found. | NOT covered |
| D.4 `TransformControls` placement | MISSING | Only a comment in `viewportPrimitives.tsx:11`. | NOT covered |
| E.1-E.4 Director (replay, cameras, `VideoEncoder` + mediabunny export, photo mode) | MISSING | No (planned: <src>/director/), no `VideoEncoder`, no `mediabunny` dependency. | #612 (photo mode is not mentioned) |
| F.1 manifest, icons, service worker, update prompt | LANDED | f5fa43c (#597 E.2, E.3): `src/platform/sw.ts`, `vite.config.ts` manifest, `ServiceWorkerToast` | none |
| F.2 IndexedDB store with localStorage migration | LANDED | b92d156: `src/systems/persistence/store.ts` | none |
| F.2 `.wsprofile` export/import, `.wschallenge` | MISSING | No match in `src/` or `scripts/`. | NOT covered |
| F.3 `verify:deploy` offline check | LANDED | f5fa43c: `verification/verify_deploy.mjs` (real SW install check) and `verification/offline_smoke.mjs` | none |
| G.1/G.2 `riverVoice.worklet.ts`, mixed under `audioMix` | MISSING | `src/systems/audio/worklets/` has only `speedWind.worklet.ts`. | #613 (a C++ wasm design instead of JS DSP) |
| Accept: Lighthouse installable | UNVERIFIABLE | Needs a Lighthouse run. | none |
| Accept: perf targets on a GPU box with hazards and packs | UNVERIFIABLE | Needs a GPU box. | none |
| Accept: a11y audit still passes, telegraph colours follow palette | UNVERIFIABLE | CI result. Palette keys are consumed by `HazardTelegraph` (`access.ts`, `palettes.ts`). | none |

## #592 main green, gates, tree hygiene

**Closed correctly.** All code items landed in 142396d (PR #598). The CI-green acceptance cannot be confirmed offline.

| item | status | evidence | owner of remainder |
|---|---|---|---|
| A.1 fix #591 test fakes (nodePost, composer, screenshot API) | LANDED | 142396d: `nodePostPipeline.test.ts`, `PostProcessingPipeline.composer.test.ts`, `useScreenshotApi.test.tsx` | none |
| A.2 find the +4 kB, hazard runtime lazy, budget raise with a reason | LANDED | 142396d: `build-budget.json` `a2PayloadNote` attributes it to #591's viewport pass (+4,154 B), not hazards. `hazardSimSystem.lazy.test.ts` exists (18afb2e). Entry ceiling is now 795,000. | none |
| A.3 regenerate BOARD.md | LANDED | 142396d: `docs/reference/BOARD.md` lists #592-#597 | none |
| B.1 smokes depend on Build only, not Unit tests | LANDED | `.github/workflows/build.yml` smoke jobs have `needs: build-without-emscripten` | none |
| B.2 `board.mjs --check` falls back to `gh auth token`; fail without `--offline` | LANDED | 142396d: `scripts/board.mjs:8-13,82,102` | none |
| C.1 `.gitignore` `emscripten/build*/` and `compile_commands.json` | LANDED | 142396d: `.gitignore:10,12` | none |
| C.2 `pnpm native:compdb` | LANDED | 142396d: `package.json:55` runs `build.sh --compdb`; `emscripten/sync_compile_commands.cmake`; WASM.md updated | none |
| C.3 `check-tracked-junk.mjs` warns on stale `emscripten/build*` | LANDED | 142396d: `scripts/check-tracked-junk.mjs:58,95-97` (+ `native-hygiene.test.ts`) | none |
| Accept: every `main` job green, six smokes run | UNVERIFIABLE | CI state is not visible offline. | none |
| Accept: failing unit test still runs the visual smoke | UNVERIFIABLE | Inferred from B.1 only; not run. | none |

## #593 RunContext

**Closed with 1 item missing, 1 partial.** The core landed in f50a449; the store split and the browser restart are documented as not done.

| item | status | evidence | owner of remainder |
|---|---|---|---|
| A.1 `check-run-state.mjs` ratchet in typecheck | LANDED | f50a449: `scripts/check-run-state.mjs` (wired in `package.json` typecheck); 154 `// run-state:` annotations | none |
| A.2 `RUN_CONTEXT.md` | LANDED | f50a449: `docs/reference/RUN_CONTEXT.md` | none |
| B.1 `RunContext` value | LANDED | f50a449: `src/sim/core/RunContext.ts`, `runScope.ts` (`defineRunState` slots, `withRun`, `disposeRun`) | none |
| B.2 systems receive the context | LANDED | f50a449: SimSystems get `ctx.run`. The RUN_CONTEXT.md says "explicit context everywhere" is still the end state. | none |
| C.1 water singletons and segment frames in the context | LANDED | f50a449 | none |
| C.2 run session, score, recorders in the context | LANDED | f50a449 | none |
| C.3 `RunStoreBridge`; game store as a projection | PARTIAL | The game store is one run slot as a whole (`RUN_CONTEXT.md:73`); `RunStoreBridge` is explicitly "a follow-up" (`:136`). The GameState dependency rule exists (`scripts/check-dependency-direction.mjs:32,118`). | NOT covered |
| C.4 remove the `*ForTests` resets for run state | LANDED | f50a449: the remaining `*ForTests` are session state (persistence, settings, wasm loader, install prompt) | none |
| D.1 interleave campaign test | LANDED | f50a449: `headless.interleave.campaign.test.ts` | none |
| D.2 two contexts, same map and seed, identical digests | LANDED | f50a449: same file | none |
| D.3 browser restart disposes the context and makes a new one | MISSING | `RUN_CONTEXT.md:127-131`: "The page still restarts inside its one browser run"; `disposeRun` is not called from app code. | NOT covered |
| Accept: replay-smoke / visual / perf unchanged | UNVERIFIABLE | CI. | none |


Owner column: #609 = TSL/renderer re-cut, #610 = hazards, #611 = stones/unlocks/Workshop timeline/Verify river, #612 = Director, #613 = river voice. NONE = not covered by any open issue.

## #594 Rendering: TSL by default (closed with 12 items missing/partial)

| item | status | evidence | owner of remainder |
|---|---|---|---|
| B.2 parity run per biome x preset, residue to threshold, report committed as baseline | PARTIAL | c1732cb (#594 B.2) closed particle/VFX/fog residues; the `maxMismatch` ratchet lived in `hostParity.ts`, which is deleted with the parity gate (nothing is left to compare); no committed per-biome x preset parity report exists in `verification/baselines/` (only `visual-smoke`) | #609 item 1 (moss/caustics, dusk stars) |
| B.3 TSL first-3s program count <= GLSL on every map (programCount.ts) | PARTIAL | 7bf741c (#576 A): 731 -> 46 programs on meander only; `verification/shader_warmup_report.mjs` gate is an absolute 80, meander only; GLSL comparison not enforced | #609 (indirectly; not named) |
| C.1 `materialBackend` defaults to tsl, `?material=glsl` escape hatch recorded by bootCrashGuard | LANDED (moot) | Done by the GLSL-escape-hatch deletion (#609 item 6, with the #576 / #594 residue). The material-backend module and the escape hatch are deleted; a renderer that cannot start throws `RendererUnavailableError`, which the boot-crash guard records as `renderer-throw`. | n/a |
| C.2 smoke + perf-trace baselines re-captured on TSL as the gate | MISSING | `verification/perf-baselines/meander.json` is a GLSL-path recording; only `__material-tsl` visual-smoke baselines exist as a secondary job (.github/workflows/build.yml) | #609 |
| D.1 `createGameRenderer` builds WebGPURenderer only, one creation path | MISSING | `src/rendering/createRenderer.ts` still has `createWebGLRenderer` (l.115) as the default GLSL branch plus forceWebGL and native branches (l.130-194) | #609 item 3 |
| D.2 WebGPU auto (adapter probe w/ timeout, `?renderer=webgl` forces WebGL2, stop persisting `webgl` on no-op) | MISSING | `createRenderer.ts:193` `persistRendererPreference('webgl')` still on no-op path; native only with `?material=tsl&renderer=webgpu` (RENDERER.md "Visual notes") | #609 item 4 |
| D.2b gameplay SWE defaults to wasm-worker on every backend, `?swe=wgsl` opt-in | LANDED | 95e3d68; `src/systems/water/sweBackend.ts:43,84,93` (`default-wasm`, `wasm-worker`) | n/a |
| D.3 `reversedDepthBuffer: true`, probe records EXT_clip_control, delete `LOGARITHMIC_DEPTH_BUFFER_ENABLED` | MISSING | `src/rendering/deriveRendererContextOptions.ts:111` constant still `false`, used at l.287; no `reversedDepthBuffer` in src (only a read in `instancing/instancePool.ts:417`); Z-fight screenshot check absent | #609 item 5 |
| D.4 RENDERER_CONTRACT.md rewritten for one path; createRenderer.test.ts shrinks | MISSING | last touched bc6560e (#534 E); `createRenderer.test.ts` = 1033 lines (unchanged) | #609 |
| E.1 remove 11 construction sites, GLSL post stack, hostParity.ts, allowlist/guard; PostProcessingPipeline < 300 lines | LANDED | Done by the GLSL-escape-hatch deletion (#609 item 6, with the #576 / #594 residue). Construction sites, `src/utils/{River,Rock,Tree,Vegetation}Shader.ts`, `hostParity.ts`, the allowlist and `check-glsl-hosts.mjs` are gone; `PostProcessingPipeline.tsx` is 165 lines. | n/a |
| E.2 total JS goes down, delta recorded in BUILD_HYGIENE.md | MISSING | nothing deleted; bootJsMaxBytes 2,134,000 in `build-budget.json` | #609 |
| Acceptance: fresh WebGPU Chrome boots native with no flags; both paths pass smoke | MISSING | see C.1/D.2 | #609 |
| Acceptance: `git grep onBeforeCompile src` empty; `src/utils/*Shader.ts` gone | LANDED | Done by the GLSL-escape-hatch deletion (#609 item 6, with the #576 / #594 residue). No file under `src/` matches `onBeforeCompile` or `ShaderMaterial`; `src/utils/*Shader.ts` is gone. | n/a |
| Acceptance: perf p95 <= GLSL baseline; program count <= 46 in first 3 s | UNVERIFIABLE | needs browser/GPU run; 46 measured at 7bf741c on SwiftShader meander (RENDERER.md) | n/a |
| Acceptance: glacial_source seg 30+ z-fight screenshot over 120 frames | MISSING | no such harness/test found | #609 (implied by item 5; not stated) |

## #595 GPU compute (closed with 8 items missing/partial)

**Update, visual water field (the #595 C follow-up):** the field, the weather particles, the waterfall sheet and the divergence-gated spray landed; the rows below are marked with their evidence. The GPU cull + indirect draw (B.2) is still open, now with the reason recorded (RENDERER.md, *Decoration pools*, "Not yet").

| item | status | evidence | owner of remainder |
|---|---|---|---|
| A.1 TSL compute kernel (emit/integrate/collide/die) for waterfall, splash, weather, pillar-break | LANDED | f7aa103; `src/rendering/compute/particleCompute.ts`, `particleRecipes.ts` (waterfall, splash, rain splash, pillar dust). Weather rain / snow moved by the #595 C follow-up: `createWeatherDropsGpu` / `createWeatherGpu` (columns led by the player, tracked landings → splash + field ring); the node renderer is the default since #609 | n/a |
| A.2 retire `particles.cpp` ABI where gameplay doesn't read it | MISSING (deferred by design) | `emscripten/abi.def:290-327` still has particle entries; RENDERER.md "particles.cpp inventory (A.2)" keeps them until GLSL is deleted | #609 item 6 (implicit; no explicit abi bump item) |
| A.3 waterfall p95 improves on perf-trace gate; 400 cap raised per High | PARTIAL | f7aa103; RENDERER.md "Counts (A.3, provisional)": High x3 = 1200/1800 on segment 14; the #595 C follow-up adds the 20 000-slot sheet on High / Ultra with native WebGPU (`waterfallFlow.ts`, ×24 / ×34, droplets √(3/density)). No perf-trace gate on a waterfall segment and no GPU box in CI, so the ≥ 55 FPS at capacity is unmeasured | #592 (GPU runner) |
| B.1 BatchedMesh per material family per biome | MISSING (replaced) | 43c54ba, 5419fd2, 20f6197 landed treadmill-wide InstancedMesh pools instead (`src/rendering/instancing/instancePool.ts`, comment l.12: BatchedMesh draws per-instance on WebGPU r185); zero BatchedMesh use in src | n/a (documented deviation) |
| B.2 GPU frustum/distance cull + LOD in compute -> indirect draw (WebGPU); CPU cull per batch on WebGL2 | PARTIAL (blocked) | CPU prefix cull per camera landed (43c54ba, `instancePool.ts`). Compute/indirect cull deferred with the reason in RENDERER.md (*Decoration pools*, "Not yet"): r185 submits compute at once while nested shadow / reflector passes run mid-list, so a shared culled buffer is overwritten before the outer pass reads it, and per-camera buffers need per-camera geometry three does not bind | NONE (needs per-pass indirect state in three) |
| B.3 draw calls on meander seg 10 drop >= 50% | LANDED (loosely) | f53a6d2 + c9d958e (counter `main/renderer draw calls`), c3d3b58 (shadows once/frame); `verification/perf-baselines/meander.json`: p50 269.5 -> 104.5 (-61%), p95 699 -> 346 (-51%), whole-meander not seg 10, SwiftShader local run | n/a |
| C.0 reuse swe.wgsl/WgslSweSim as visual-field kernel | MISSING (replaced) | The field has its own TSL kernel (`waterField.ts`): a wave / foam / spray step forced by the SWE frame, not a second SWE solve, so it runs on the WebGL2 backend too (fragment ping-pong) | n/a (documented deviation) |
| C.1 (planned: <src>/materials/water/visualField.ts) fine GPU field | LANDED | `src/rendering/compute/waterField.ts` (compute + fragment drivers), `waterFieldCore.ts` (budget, window, CPU reference), host `components/VisualWaterField.tsx`; 512² on High / Ultra native WebGPU, 256² on Medium and WebGL2, off on Low | n/a |
| C.2 FlowingWater node material samples the visual field | LANDED | `materials/water/waterNodeColor.ts`: field normals + advected foam inside its window (`fieldMap` uniforms, `components/waterUniforms.ts`) | n/a |
| C.3 camera-proximity turbulence in the visual field (not a uniform) | PARTIAL | The field's chop is flow- and divergence-driven in the field itself and the window follows the camera at 2× the resolution on High; the old `cameraHeight` uniform was replaced by the per-vertex `nearSurfaceTurbulence` term (visual brief C.1) | NONE |
| C.4 contract test: digests identical with visual field on/off | LANDED | `pnpm test:replay-smoke` replays the ghost once more with `?waterField=0` (splits, SWE checksums, hazard log must match); `check-dependency-direction.mjs` bans sim layers from importing `rendering/compute/waterField*`; kernel parity in `pnpm test:particle-compute` (`waterFieldParity.ts`) | n/a |
| Acceptance: no gameplay numbers change | LANDED | 95e3d68 keeps WASM gameplay field; campaign baselines unchanged | n/a |
| Acceptance: High perf-trace p95 improves on waterfall and meander vs #594 baseline; Low CPU fallback holds 60 FPS | UNVERIFIABLE | SwiftShader/CI numbers only, no GPU; #594 baseline never existed | n/a |
| Acceptance: visual-smoke baselines updated once with side-by-side | UNVERIFIABLE | PR artefact, not in repo | n/a |

## #596 Headless sim / balance lab (closed with 5 items missing/partial)

| item | status | evidence | owner of remainder |
|---|---|---|---|
| A.4 run owns its RunContext; two interleaved maps equal solo runs | LANDED | f50a449 (#593); `src/sim/headless/headless.interleave.campaign.test.ts` | n/a |
| B.1 glacial, lumber, delta + raft on delta + performSeamlessMapHandoff chain headless | PARTIAL | 7c1ec71, d1ff828; baselines for 5 maps x runner and delta raft in `verification/campaign-baselines/` (18 files); `src/sim/headless/raft.campaign.test.ts`. No `performSeamlessMapHandoff` chain test found | NONE |
| B.2 one scripted pin per map equal to browser (splits, positions, 4 SWE checksums) | LANDED | d1ff828; `src/sim/headless/browserPins.campaign.test.ts` | n/a |
| B.2b `test:replay-smoke` gains the delta raft run | PARTIAL | #617 A.3: `verification/replay_smoke.mjs` `RUN_CASES.delta-raft`, opt-in until the raft's browser replay is deterministic | #617 A.3 |
| B.3 campaign CI < 5 min; sim-s per wall-s per map | PARTIAL | `simPerWall` reported (`src/sim/headless/campaign/campaignJob.ts:60,103`); CI job at `.github/workflows/build.yml:457`; job duration UNVERIFIABLE offline | n/a |
| C.1 Pilot observation type limited to player-perceivable data + dependency rule | LANDED | 7c1ec71; `src/sim/headless/pilots/pilot.ts`; `scripts/check-dependency-direction.mjs` "pilot observation" rule (l.42-44, 101) | n/a |
| C.2 racer, novice (seeded noise), raft pilot | LANDED | 7c1ec71, d1ff828; `pilots/racer.ts`, `novice.ts`, `raft.ts` | n/a |
| C.3 pilot run exports `.wsghost` that replays in browser | LANDED | 7c1ec71; `src/sim/headless/report/pilotGhost.ts` (browser replay not verifiable offline) | n/a |
| D.1 RunReport JSON | LANDED | 7c1ec71; `src/sim/headless/report/runReport.ts` | n/a |
| D.2 baselines with tolerances, fail on cautious unable to finish / >5% time move | LANDED | 7c1ec71; `report/baseline.ts` (timePct 5), `verification/campaign-baselines/*.json` | n/a |
| D.3 CI uploads reports artifact AND posts a diff comment | PARTIAL | `.github/workflows/build.yml:490-513`: job summary + `campaign-reports` artifact; no PR comment step | NONE |
| E.1 `pnpm campaign` (tools/campaign.mjs) flags over worker_threads | LANDED | 7c1ec71; `scripts/campaign.mjs` (path is scripts/, not tools/): --map --hour --pilot --seeds --assists --set --json --baselines, `node:worker_threads` | n/a |
| E.2 `--sweep hour=0..23` | LANDED | 7c1ec71; `scripts/campaign.mjs:111`; 68aa8c2 documents 600 runs in 6m44s on 4 cores | n/a |
| E.3 `docs/reference/BALANCE.md` | LANDED | 7c1ec71, d1ff828 | n/a |
| F.1 Workshop "Verify river" (harness in Web Worker, heatmap on minimap) | MISSING | no `verifyRiver`/headless import in `src/workshop/` | #611 (Verify river bullet) |
| F.2 rival ghost from `racer` on maps without a PB, keyed as pilot ghost | MISSING | `report/pilotGhost.ts` exports only; `GhostReplayer.tsx` rival = player-loaded rival (`judgeStoredRival`), no auto pilot rival | NONE |
| Acceptance: `pnpm test:campaign` covers 5 maps x vehicles with browser-equal pins | LANDED | browserPins.campaign.test.ts + baselines | n/a |
| Acceptance: `--map all --sweep hour=0..23 --seeds 3` < 10 min on CI | UNVERIFIABLE | docs measure 6m44s/600 runs on 4 cores locally; no CI timing | n/a |
| Acceptance: PHYSICS_CONSTANTS change without baseline update fails readably | LANDED | `report/baseline.ts` diff lines; BALANCE.md example (GRAVITY -20 -> -23) | n/a |

## #597 Content & platform (closed with 24 items missing/partial; only E landed)

| item | status | evidence | owner of remainder |
|---|---|---|---|
| (prior) A: damRelease hazard end to end | LANDED | 883a4aa; `src/systems/hazards/`, `src/maps/hydro_dam.json` | n/a |
| B.1 logJam, iceBridge, flashFlood | MISSING | names in `HAZARD_KINDS` only (`hazardTypes.ts:23`); no handlers, no map entries | #610 |
| B.2 river stones: placement category, SimCore collection, saved in .wsghost | MISSING | no stone code in `src/terrain/placement/` | #611 A |
| B.3 (planned: <src>/systems/progression/) unlock table | MISSING | directory absent | #611 A (as `systems/journey/stones.ts`; unlock table for launch hours/raft/hulls covered loosely) |
| B.4 every map >= 2 hazards across >= 2 launch hours, cautious survivable | MISSING | `grep -c hazards src/maps/*.json`: only hydro_dam has 1 | #610 (one hazard per map; >=2 per map NOT stated) |
| C.1 PARSE_GLB on sim worker | MISSING | `PARSE_GLB` is only a trace span in `src/assets/AssetPack.ts:14,125`; no `src/sim` command | NONE |
| C.2 glacial/lumber/canyon/hydro/delta packs, 6-10 props each, packMaxBytes 1.5 MB, load at biome boundary | MISSING | `public/packs/` has only `core`; `build-budget.json` packMaxBytes core 64000 | NONE (#611 mentions "Workshop prop packs" as unlocks only) |
| C.3 2nd/3rd rock texture sets | MISSING | `public/textures/` only Rock031 KTX2 (5 files); `scripts/build-textures.mjs` uses `ktx` CLI, not pinned `toktx` | NONE |
| D.1 schema-driven inspector from level.schema.json + coverage test, replaces SegmentInspector | MISSING | `src/workshop/SegmentInspector.tsx` 706 lines hand-written | #611 B |
| D.2 24 h timeline (stage, hazard windows, hydroEvents tracks) | MISSING | none in `src/workshop/` | #611 B (issue's timeline is segments x tracks, not the 24 h hour axis; partial coverage) |
| D.3 live SWE preview for selected reach at Low | MISSING | none | NONE |
| D.4 drei TransformControls placement snapped to tile | MISSING | no TransformControls in `src/workshop/` | NONE |
| E.1 store.ts over idb-keyval, migration test for every localStorage key, readers routed | LANDED | b92d156; `src/systems/persistence/store.ts` (`STORE_KEYS`), `store.test.ts` (key-registry + migration tests); residual `localStorage` only in store.ts, userLevelStore.ts (comment), index.tsx (comment), bootCrashGuard (sessionStorage) | n/a |
| E.2 vite-plugin-pwa precache (entry, boot JS, WASM, core pack), update toast, verify:deploy checks SW scope/manifest | LANDED | f5fa43c; `src/platform/sw.ts`, `build-budget.json` precacheMaxBytes, `verification/verify_deploy.mjs`, `verification/offline_smoke.mjs` (Lighthouse installability itself UNVERIFIABLE offline) | n/a |
| E.3 install prompt in Start menu with i18n + a11y | LANDED | f5fa43c; `src/platform/installPrompt.ts`, `src/i18n/en/menu.ts:84-85` | n/a |
| F.1 Director: free/rail/follow cameras + keyframes on replay | MISSING | no (planned: <src>/director/), no camera rails | #612 |
| F.2 WebCodecs VideoEncoder + mediabunny MP4, directorMaxBytes | MISSING | `mediabunny` not in package.json; no VideoEncoder use; no directorMaxBytes in `build-budget.json` | #612 |
| G.1 AudioWorklet river voice from SWE field; caption cue for hazard telegraphs | MISSING | only `src/systems/audio/worklets/speedWind.worklet.ts` | #613 (voice); caption cue for telegraphs in #610 (telegraph = sound + caption + glyph) |
| Acceptance: five maps x >=2 hazards each with passing report; stones/unlocks persist | MISSING | see B.1-B.4 | #610 / #611 |
| Acceptance: Lighthouse installable; boots offline after one visit | UNVERIFIABLE (offline smoke exists) | f5fa43c `verification/offline_smoke.mjs` (`pnpm test:offline-smoke`); Lighthouse score not measurable offline | n/a |
| Acceptance: Director exports 30 s 1080p60 MP4 frame-matched | MISSING | no Director | #612 |
| Acceptance: build budgets hold, packs never in boot JS | LANDED (for core) | `check-build-manifest.mjs --budget`, `precacheMaxBytes`, `packMaxBytes.core` | n/a |

## Summary
- #594: 12 MISSING + 2 PARTIAL (of 15 rows; 1 landed D.2b, 1 unverifiable). Almost all covered by #609, except the glacial_source z-fight check (implied) and per-GLSL program-count comparison.
- #595: 8 MISSING/PARTIAL rows (A.1, A.2, A.3, B.2, C.0-C.4) at audit time; the #595 C follow-up landed A.1 (weather), C.1, C.2 and C.4, and replaced C.0 by its own kernel. Open: A.2 (ABI bump), A.3 (GPU perf gate, #592), B.2 (indirect cull, blocked on three), C.3. B.1 deliberately replaced BatchedMesh with pooled InstancedMesh.
- #596: 5 missing/partial (B.1 handoff chain, B.2b replay-smoke delta raft, D.3 PR diff comment, F.1 Verify river -> #611, F.2 rival pilot ghost).
- #597: B, C, D, F, G all missing; only A, E landed. Not covered by any open issue: C.1-C.3 (packs, PARSE_GLB, texture sets), D.3, D.4, 24 h hazard timeline track (partly #611), >=2 hazards per map, caption cue (partly #610).
