# Documentation Index

**Gatekeeper for all Watershed docs.** If a doc is not listed here, it is either archived or not maintained.

---

## Start here (root)

| Doc | Audience | Purpose |
|-----|----------|---------|
| [`README.md`](../../README.md) | Everyone | Project overview and quick start |
| [`CLAUDE.md`](../../CLAUDE.md) | AI assistants | Concise architecture + directory map |
| [`AGENTS.md`](../../AGENTS.md) | Contributors | Full stack reference |
| [`SYSTEMS.md`](../../SYSTEMS.md) | Systems work | Reach / Biome / LOD / Splash contract cards |

---

## Reference (living)

### Run, test, debug

| Doc | When to read |
|-----|----------------|
| [`BOARD.md`](./BOARD.md) | The live issue board and the remainder of closed ones (one screen) |
| [`TESTING.md`](./TESTING.md) | CI, harnesses, known friction log |
| [`DEPLOY_AUDIT.md`](./DEPLOY_AUDIT.md) | Live-vs-build provenance; DirectoryIndex shadow; `verify:deploy` |
| [`OFFLINE.md`](./OFFLINE.md) | Saved data in IndexedDB (the device store, its migration), the service worker / precache, install, `test:offline-smoke` (#597 E) |
| [`BUILD_HYGIENE.md`](./BUILD_HYGIENE.md) | Build determinism; the unhashed-passenger manifest contract; `check-build-manifest.mjs` |
| [`QUICK_TROUBLESHOOTING.md`](./QUICK_TROUBLESHOOTING.md) | Something broken right now |
| [`STARTUP_DIAGNOSTICS.md`](./STARTUP_DIAGNOSTICS.md) | Blank scene / shader / load failures |
| [`CODE_HEALTH_GUIDE.md`](./CODE_HEALTH_GUIDE.md) | Shader injection, geometry validation, red flags |
| [`ALLOCATION_BASELINE.md`](./ALLOCATION_BASELINE.md) | Per-frame allocation profile, lint inventory, CI warning ratchet |
| [`RUN_CONTEXT.md`](./RUN_CONTEXT.md) | A run as a value (#593): `defineRunState` slots, which run is active, the `check-run-state` ratchet and what stays per session |
| [`BALANCE.md`](./BALANCE.md) | The balance lab (#577): `pnpm campaign` sweeps, run reports, pilots, the committed baselines and the rule for gameplay PRs |
| [`TRACE.md`](./TRACE.md) | `?trace=1` / F3 → Record: one Perfetto timeline over every thread; the `test:perf-trace` p95 gate |

### Rendering & WASM

| Doc | When to read |
|-----|----------------|
| [`RENDERER.md`](./RENDERER.md) | WebGL2 renderer toggle, debug overlays |
| [`RENDERER_CONTRACT.md`](./RENDERER_CONTRACT.md) | WebGPU preference invariant + material guard |
| [`GPU_CHORES.md`](./GPU_CHORES.md) | Domain vs chores vs TSL; hist/reduce/downsample HUD helpers |
| [`ASSET_PACKS.md`](./ASSET_PACKS.md) | Authored glTF packs: `assets/src/` → `build-assets.mjs` → `public/packs/`, manifest, `AssetRegistry` (#536) |
| [`WASM.md`](../../WASM.md) | Native module layout + ABI version |
| [`WASM_WATER_FORCES.md`](./WASM_WATER_FORCES.md) | Emscripten build and TS bindings |
| [`ADR_WASM_RAPIER_WATER_FORCES.md`](./ADR_WASM_RAPIER_WATER_FORCES.md) | Rapier ↔ WASM coupling decision |
| [`ADR_SIM_THREAD.md`](./ADR_SIM_THREAD.md) | One sim thread (#661): the `?simThread=1` spike, its latency at 60 and 30 Hz, what gates it, and the plan for moving SimCore + Rapier off the main thread |

### Design & maps

| Doc | When to read |
|-----|----------------|
| [`PHYSICS_CONSTANTS.md`](./PHYSICS_CONSTANTS.md) | Tunable physics values |
| [`MAPSYSTEM_STEP5_CONTRACT.md`](./MAPSYSTEM_STEP5_CONTRACT.md) | MapSystem ↔ TrackManager contract |
| [`SURVIVAL_LAYER.md`](./SURVIVAL_LAYER.md) | Wetness, exposure, loadout, checkpoints (Track A) |
| [`ACCESS.md`](./ACCESS.md) | UI scale, contrast, colour-vision palettes, captions, assists and their fairness, the a11y audit (#558) |
| [`DIRECTOR.md`](./DIRECTOR.md) | Director mode: `?director=<ghost>` cinematic replay → MP4 (WebCodecs + mediabunny), camera rigs and rails, the bit-exact camera lend, `test:director-smoke` |
| [`SHARING_AND_HISTORY.md`](./SHARING_AND_HISTORY.md) | Run history, `.wsprofile`, `.wschallenge` / `#challenge=`, bundled racer rivals, run restart, Photo mode |
| [`GHOST_LEAGUE.md`](./GHOST_LEAGUE.md) | Checkpoint splits, `.wsghost` v3 fairness, rival ghost, `?ghost=` 404-silent (#375 / #391) |
| [`RUN_RECORD.md`](./RUN_RECORD.md) | `.wsrun` (#642 A): a run's per-step input log + setup + claim, `pnpm campaign --verify` re-simulates it headless; the fixed-clock limit, sizes, the sim fingerprint |
| [`EXPEDITION.md`](./EXPEDITION.md) | Expedition (#684): the endless generated river — the designer's tables and their version, the fork, the reserves, how it is proven finishable, how far out it still holds |
| [`RACE.md`](./RACE.md) | Race a friend (#671): two browsers over WebRTC with no server — links, what has to match, the wire, why the sim never sees the friend, `test:race-smoke` |
| [`LEAGUE_SERVICE.md`](./LEAGUE_SERVICE.md) | The online Ghost League's service (`server/`, #660): how a run is judged, seasons, routes, settings, turning it on, moderation, what it does not claim |
| [`LEAGUE_PRIVACY.md`](./LEAGUE_PRIVACY.md) | What the league sends, publishes and keeps, for how long, and erasure (#660 C) |
| [`IMPROVEMENT_PLAN.md`](../archive/IMPROVEMENT_PLAN.md) | Longer-term engineering backlog (aspirational) |
| [`plan.md`](./plan.md) | Biome / feature roadmap |
| [`river_plan.md`](./river_plan.md) | River systems planning notes |
| [`src/LEVEL_DESIGN.md`](../../src/LEVEL_DESIGN.md) | Segment progression and tuning |

### Integration guides

| Doc | Topic |
|-----|-------|
| [`integration_guides/GAMEHUD_INTEGRATION.md`](./integration_guides/GAMEHUD_INTEGRATION.md) | HUD overlay |
| [`integration_guides/RAFT_INTEGRATION_GUIDE.md`](./integration_guides/RAFT_INTEGRATION_GUIDE.md) | Raft vehicle |
| [`integration_guides/RAFT_AUDIO_INTEGRATION.md`](./integration_guides/RAFT_AUDIO_INTEGRATION.md) | Raft audio |
| [`integration_guides/RAFT_VORTEX_INTEGRATION.md`](./integration_guides/RAFT_VORTEX_INTEGRATION.md) | Vortex mechanic |

---

## Archive (historical)

Point-in-time write-ups. Useful for archaeology; **not** authoritative for current behavior.

| Doc | Snapshot |
|-----|----------|
| [`INVESTIGATION_SUMMARY.md`](../archive/INVESTIGATION_SUMMARY.md) | 2026-02 startup investigation executive summary |
| [`CHANGES_SUMMARY.md`](../archive/CHANGES_SUMMARY.md) | Past change log |
| [`VISUAL_ENHANCEMENT_SUMMARY.md`](../archive/VISUAL_ENHANCEMENT_SUMMARY.md) | Visual pass notes |
| [`LEVEL_AUTHORING_SUMMARY.md`](../archive/LEVEL_AUTHORING_SUMMARY.md) | Early level-authoring summary |
| [`IMPROVEMENT_PLAN.md`](../archive/IMPROVEMENT_PLAN.md) | Engineering backlog draft (aspirational) |
| [`plan-dec-25.md`](../archive/plan-dec-25.md) | December 2025 planning draft |
| [`.swarm-state.md`](../archive/.swarm-state.md) | Agent session state artifact (April 2026) |
| [`swarm/weekly_plan.md`](../archive/swarm/weekly_plan.md) | Daily board history since 2026-08 (was the root `weekly_plan.md`) |
| [`swarm/swarm-state.md`](../archive/swarm/swarm-state.md) | Per-PR swarm journal (was the root `.swarm-state.md`) |

---

## Non-docs

| Path | Note |
|------|------|
| [`notes/`](../../notes/) | Scratch prompts and personal scripts — not maintained |

---

**Path validation:** CI runs `node scripts/validate-markdown-paths.js` against `AGENTS.md`, `CLAUDE.md`, `SYSTEMS.md`, `docs/README.md`, and `docs/reference/` so broken `src/` links and banned stale stems are caught on every PR.
