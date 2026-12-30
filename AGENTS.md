# AGENTS.md — Watershed Project Guide

**Watershed** is a high-fidelity 3D downhill action game that blends kinetic speed with survival simulation. The player navigates a river canyon from alpine source to valley delta across authored maps and biomes.

Package name: **`watershed`** (`v0.1.0` in `package.json`).

### Core Philosophy: "Shedding"

1. **Geographical:** Traversing an interconnected water system from source to delta
2. **Kinetic:** Moving with such velocity that the player "sheds" water as they pass it

---

## Architecture truth (read first)

| Living source | What it owns |
|---------------|--------------|
| [`docs/README.md`](./docs/README.md) | Doc layout + architecture pointers |
| [`CLAUDE.md`](./CLAUDE.md) | Human/agent onboarding, controls, visual targets |
| [`SYSTEMS.md`](./SYSTEMS.md) | Orchestration contracts (Reach / Biome / LOD / Splash / WASM) |
| [`docs/reference/`](./docs/reference/) | Living reference (testing, renderer, plans) |
| [`docs/archive/`](./docs/archive/) | Historical only — do **not** treat as current truth |

**Canonical entry / scene graph (as of main):**

```
App.tsx
  └─ Experience.tsx          # LODProvider → BiomeProvider → SunPositionProvider
       └─ InnerExperience.tsx
            ├─ EnhancedSky (biome store)
            ├─ WaterReflectionLayer / WaterPhysicsEffects  # experience/WaterStack.tsx
            │    ├─ WaterForceSystem
            │    └─ SplashSystem
            ├─ VehicleMount → RunnerVehicle | RaftVehicle
            ├─ TrackManager | ReachManager | LevelLoader
            └─ PostProcessingPipeline.tsx
```

Player movement lives in **`src/vehicles/`**, not a top-level `Player` component. Post-processing live path is **`PostProcessingPipeline.tsx`**. Water forces live in the **`water` SimSystem** (`src/systems/water/waterSimSystem.ts`, registered by `WaterForceSystem`) (the SWE field is the one water model; the segment-spline `WaterFlowForces.tsx` was deleted), and in the sim worker on the `wasm-worker` backend (`src/sim/simForces.ts`).

CI path check: `node scripts/validate-markdown-paths.js` (living markdown only; bans renamed/deleted dual stems — see the script).

---

## Technology Stack

| Layer | Technology | Purpose |
|-------|------------|---------|
| UI/Framework | React 19 + TypeScript 5.9 | Component architecture, state |
| 3D Rendering | Three.js 0.185 + React Three Fiber 9.8 | Scene graph, rendering |
| Post-processing | three's node `RenderPipeline` (TSL) via `PostProcessingPipeline.tsx` / `nodePostPipeline.ts` (`@react-three/postprocessing` / `postprocessing` are not dependencies — nothing imports them) | Bloom, vignette, SSAO, speed FX |
| Physics | Rapier 0.19 (`@dimforge/rapier3d-deterministic`, WASM), named only in `src/physics/rapierModule.ts`; level bodies from `LevelPhysicsPlan` | Rigid bodies, collisions |
| Build | Vite 7.3 | Dev server + production bundle → `build/` |
| Tests | Vitest + Testing Library | Unit / component tests |
| Audio | Three.js `AudioLoader` via `AudioSystem.ts` | Ambient + SFX (not Howler) |
| State | Zustand (`GameState.ts`) | Shared game state |
| Package manager | pnpm (`pnpm-lock.yaml`) | Dependencies |
| Validation | ajv + ajv-formats | Level / reach JSON schemas |

### Key dependencies

```json
{
  "@react-three/fiber": "~9.8.2",
  "@react-three/drei": "^10.7.9",
  "three": "0.185.0",
  "@dimforge/rapier3d-deterministic": "0.19.2",
  "zustand": "^5.1.0",
  "ajv": "^8.20.0"
}
```

### Configuration

| File | Purpose |
|------|---------|
| `vite.config.ts` | Dev server port 3000, `base: './'`, manual vendor chunks, outDir `build/` |
| `tsconfig.json` / `tsconfig.typecheck.json` | App TS + typed-surface typecheck |
| `package.json` | Scripts: `dev`, `build`, `test`, `typecheck` |

---

## Directory map

Matches `git ls-files src` (star = primary touch points). Full listing: `git ls-files src`.

```
src/
├── App.tsx                      # Canvas, renderer toggle, error boundaries
├── Experience.tsx               # ★ Provider shell (LOD → Biome → SunPosition)
├── index.tsx                    # Rapier pre-init, global handlers
├── style.css
│
├── experience/                  # Scene composition
│   ├── InnerExperience.tsx      # ★ Track, vehicle, post-processing
│   ├── WaterStack.tsx           # ★ Reflection + Splash + WaterForceSystem
│   ├── VehicleMount.tsx
│   ├── SceneLighting.tsx
│   ├── ExperienceUI.tsx
│   └── hooks/
│
├── components/
│   ├── TrackManager.tsx         # ★ Chunk treadmill (MapSystem-driven)
│   ├── TrackSegment/            # ★ Canyon geometry + decorations
│   ├── FlowingWater.tsx         # ★ Water surface (createWaterMaterial, TSL)
│   ├── PostProcessingPipeline.tsx
│   ├── EnhancedSky.tsx          # biome store sky / fog
│   ├── WaterReflection.tsx
│   ├── Environment/             # 25+ biome decorations
│   ├── Obstacles/ / VFX/ / LevelEditor/
│   └── GameHUD.tsx / Loader.tsx / …
│
├── vehicles/
│   ├── RunnerVehicle/           # ★ Default first-person runner
│   └── RaftVehicle/             # ★ Raft buoyancy / paddle
│
├── systems/                     # See SYSTEMS.md
│   ├── map/MapSystem.ts         # ★ JSON maps, chunk config
│   ├── map/ChunkManager.ts
│   ├── reach/ReachStreamer.ts / ReachNormalizer.ts (ReachManager / LevelLoader hosts live in experience/)
│   ├── events/GameEvents.ts     # typed event bus — never window.dispatchEvent
│   ├── biome/BiomeSystem.tsx / lod/LODManager.tsx / GameState.ts
│   ├── water/waterSimSystem.ts / water/splashSimSystem.ts (hosts: WaterForceSystem.tsx, SplashSystem.tsx) / audio/AudioSystem.ts
│   └── …
│
├── physics/                     # The page's one Rapier world, level bodies, water-force authority
├── maps/                        # Authored JSON + registry.ts
├── assets/                      # Authored glTF packs: manifest validator, loadPack, AssetRegistry, useAssetInstance (#536)
├── configs/ / constants/ / hooks/ / materials/ / rendering/
├── utils/                       # validators, …
└── formats/                     # level / reach schemas
```

Repo also has `public/` (textures, WASM, levels, `packs/` built from `assets/src/` by `scripts/build-assets.mjs` — see `docs/reference/ASSET_PACKS.md`), `emscripten/` (optional native WASM), `docs/`, and build scripts. There is **no** AssemblyScript `assembly/` tree.

---

## Build and development

```bash
pnpm install
pnpm dev          # Vite on :3000 (alias: pnpm start)
pnpm test         # vitest run --project unit (one-shot; behaviour only)
pnpm test:perf    # wall-time / heap budgets (*.perf.test.ts)
pnpm typecheck    # tsc -p tsconfig.typecheck.json --noEmit
pnpm typecheck:test  # tsc -p tsconfig.test.json --noEmit (tests, mocks, src/testing)
pnpm build        # vite → build/ (ships the committed WASM pair)
```

Use pnpm only — the pinned version lives in `package.json`'s `packageManager` field; do not commit `package-lock.json` (it is gitignored). The `preinstall` guard (`scripts/only-pnpm.mjs`) fails `npm install`/`yarn` outright: a stray local `package-lock.json` once pinned three r168 against r185 and broke typecheck, tests and build.

`pnpm build` does not compile WASM: `public/watershed_native.{js,wasm}` are committed and CI verifies them. To rebuild them, `bash scripts/emsdk-pinned.sh` once, then `pnpm build:wasm` (or `pnpm build:full` for WASM + Vite). `build.sh` refuses any emcc other than `emscripten/EMCC_VERSION` (#467) — see [`WASM.md`](./WASM.md#toolchain-pin-467).

---

## Key architecture notes

### Track treadmill (`TrackManager.tsx`)

- Map-driven via `MapSystem` / `maps/registry.ts` (`?map=` or `ACTIVE_MAP_ID`)
- Pool: ~7 active segments, recycle behind player
- Segments: CatmullRom control points; decorations via `TrackSegment/`

### Vehicles

| Vehicle | Path | Role |
|---------|------|------|
| Runner | `src/vehicles/RunnerVehicle/` | Default on-foot FPS |
| Raft | `src/vehicles/RaftVehicle/` | Buoyancy, paddle, tip |

Orchestration: `VehicleMount` + `VehicleSystem`; both vehicles step on SimCore and read `ctx.input` through `fillPlayerControls` (`input/playerControls.ts`).

### Coordinates

```
Y (up) — canyon rim ~+15, water ~0.5
Z — downstream (gameplay forward is −Z)
X — left / right
```

Spawn defaults are map-driven; see `MapSystem` / active map registry.

### Audio

`AudioSystem.ts` uses Three.js `AudioLoader` / `AudioBuffer`. Do **not** add Howler.

### Renderer

Three's `WebGPURenderer` with NodeMaterial / TSL only: native WebGPU where a hardware adapter passes the boot probe (`?renderer=auto`, the default), its WebGL2 backend otherwise (`?renderer=webgl` forces it). There is no GLSL / `WebGLRenderer` path; if neither backend starts, boot throws `RendererUnavailableError`. See [`docs/reference/RENDERER.md`](./docs/reference/RENDERER.md).

### gpu-chores (#369)

HUD/minimap helpers (`grid-reduce`, `luma-histogram`, `downsample-2d`, blur) live in [`src/rendering/gpuChores/`](src/rendering/gpuChores/). Backend order: **WebGPU → WASM → JS**. The kit adopts the renderer session `GPUDevice` when Three's backend is native WebGPU; it never `requestDevice()`s. `?no_gpu_compute` closes that WebGPU lane only — WASM water and WASM/TS chores still run. SWE / `heightmap_flow.wgsl` / TSL water materials stay domain. See [`docs/reference/GPU_CHORES.md`](docs/reference/GPU_CHORES.md).

### Reach API

`ReachStreamer` hits `/api/reaches/...`. There is **no** backend in this repo — 404s fall back to procedural / map mode. Expected in cloud/dev.

---

## Key files

| File | Purpose |
|------|---------|
| `src/App.tsx` | Canvas, renderer factory, error boundaries |
| `src/Experience.tsx` | LOD / Biome / SunPosition providers |
| `src/experience/InnerExperience.tsx` | Physics, vehicle, track, post-FX |
| `src/experience/WaterStack.tsx` | Reflection + water force + splash mount points |
| `src/components/TrackManager.tsx` | Segment pool / map treadmill |
| `src/components/TrackSegment/` | Canyon meshes + placement |
| `src/components/FlowingWater.tsx` | Water shader |
| `src/components/PostProcessingPipeline.tsx` | Live post-processing stack |
| `src/vehicles/RunnerVehicle/` / `RaftVehicle/` | Player vehicles |
| `src/rendering/createRenderer.ts` / `gpuChores/` | Renderer factory + HUD hist/reduce helpers |
| `src/systems/map/MapSystem.ts` | Maps, chunks, spawn |
| `src/systems/biome/BiomeSystem.tsx` | Biome context (`useBiome`) |
| `src/systems/audio/AudioSystem.ts` | Three.js audio |
| `src/sim/simForces.ts` | Sim-worker water-force batch (TS mirror: `systems/water/waterForceFallback.ts`) |
| `vite.config.ts` | Vite build |

---

## Testing

```bash
pnpm test
pnpm typecheck          # tsc + strict-buffers ratchet + TS-only src/ guard + layout guards + knip
pnpm build
pnpm test:visual-smoke   # headless WebGL gate (preview serving build/)
node scripts/validate-markdown-paths.js
# chore goldens: src/rendering/gpuChores/reduceParity.test.ts (not pixelmatch)
```

### Before you push (main stays green, #639)

- **Native C++:** `pnpm format:native` (use `CLANG_FORMAT=clang-format-18` to match CI) before committing anything under `emscripten/`; `pnpm lint:native` is the CI check and fails on any drift.
- **The board:** `docs/reference/BOARD.md` is generated from the open issues. **A PR whose body says `Closes #N` regenerates the board** (`node scripts/board.mjs`, committed in that PR), or the `Board matches the issue list` job goes red on the merge. Where `gh issue list` is unavailable (GraphQL blocked), dump the open issues over REST and pass `--from issues.json`.
- **Perf:** a gated `perf-trace` regression is attributed to a commit (bisect with `PERF_TRACE_MAPS=<map> pnpm test:perf-trace`, 3 runs each) before any baseline is re-recorded, and a re-record needs its reason in `verification/perf-baselines/README.md`.

### Typecheck surface (honest foundation)

`tsconfig.typecheck.json` is `tsconfig.json` with nothing added: all `src/**/*.ts` and `src/**/*.tsx`, tests excluded (they have `pnpm typecheck:test`). There is no `allowJs` and no untyped allowlist: `scripts/check-typecheck-surface.mjs` fails on any `.js` / `.jsx` / `.mjs` / `.cjs` under `src/` (the precompiled validators are emitted as `.ts`). `verbatimModuleSyntax` is on — import a type with `import type` / `type X`. `noUncheckedIndexedAccess` is ratcheted per file by `scripts/check-strict-buffers.mjs` (`tsconfig.strict-buffers.json`, opt-in list `scripts/strict-buffers.json`, which only grows; `--write` adds every clean file under the ratcheted directories).

| Status | Module group | Notes |
|--------|--------------|-------|
| **Typed** | `Environment/*`, `CanyonDecorations`, `LevelBodies`, `VFX/*` | Decoration hosts (`.tsx`); shared props in `Environment/types.ts` |
| **Typed** | `FlowingWater`, `EnhancedSky`, `PostProcessingPipeline`, `WaterReflection` | Frame-hot render hosts (`.tsx`) |
| **Typed** | `RockShader`, `TreeShader`, `VegetationShader` | Pure logic / shader injection (`.ts`) |
| **Typed** | `maps/registry.ts` | `assertLevelData()` at load — shipped maps validate under `level.schema.json` |

Shared decoration prop shapes live in `src/components/Environment/types.ts` (`BiomeDecorationProps`, built on `PlacementTransform` / `TreePlacement` / `FlowerPlacement` / `MistPlacement` from `TrackSegment/types.ts`). `KNOWN_LEVEL_SCHEMA_DEBT` is empty.

Manual smoke: spawn, WASD + pointer lock, track generates (−Z), textures visible, no console errors, no debug wireframes in polished mode.

---

## Cursor Cloud notes

Single-service frontend — only the Vite dev server. Dependencies come from `pnpm install`.

| Task | Command | Notes |
|------|---------|-------|
| Dev server | `pnpm dev` | Port 3000; use tmux/background |
| Tests | `pnpm test` | Vitest one-shot (`vitest run`) |
| Typecheck | `pnpm typecheck` | Typed surface |
| Build | `pnpm build` | Vite only; WASM pair is committed (`pnpm build:wasm` needs the pinned emcc) |
| Visual smoke | `pnpm test:visual-smoke` | Needs preview/dev + Chromium; see `docs/reference/TESTING.md` |
| Docs paths | `node scripts/validate-markdown-paths.js` | Living docs + banned stale stems |

**Do not** stand up a Reach API backend for local play. **Do not** reintroduce deleted dual Player/post-processing stems, legacy RiverTrack/CreekCanyon components, Howler, or `@xenova/transformers`.
