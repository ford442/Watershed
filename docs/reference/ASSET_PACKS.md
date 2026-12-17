# Asset packs (#536)

Authored meshes ship as **packs**: one directory of meshopt-compressed `.glb` files and a
`manifest.json` per pack, built from committed sources at build time. A prop that has an
authored mesh draws today's primitive until its pack lands, and keeps the primitive for the
session if the pack never does. Packs are visuals: colliders, hull samples and everything a
replay hashes come from the code paths they always came from.

Status: **phase A** (the pipeline, the runtime loader, the `core` pack with the raft hull) and
**#597 B–D.1**: GLBs parse on the sim worker (`PARSE_GLB`), five biome packs (`glacial`,
`lumber`, `hydro`, `canyon`, `delta`, six props each) stream in when a segment of their biome
joins the treadmill, and pooled decorations swap their primitive for the pack mesh in place.
Still open: per-biome rock texture *selection* at runtime (the sets are encoded, see
`RENDERER.md`), material warm-up across a boundary plus per-map perf traces that cross one
(#597 D.2), and the owner-committed `20_biome_*` poses (D.3).

## Layout

| Path | What |
|------|------|
| `assets/src/<pack>/<name>.glb` | Authored source (metres, +Y up, forward −Z). Committed. |
| `assets/src/<pack>/<name>.json` | Sidecar (required): licence, source and the LOD ladder (below). |
| `scripts/author/biome-packs.mjs` | Writes the five biome packs' sources (procedural, fixed seeds, CC0). |
| `scripts/build-assets.mjs` | The pipeline: sources → `public/packs/<pack>/`. |
| `public/packs/<pack>/*.glb` + `manifest.json` | Build output. Committed; CI holds it to the sources. |
| `src/assets/packManifest.ts` | The manifest's types and validator (worker-safe). |
| `src/assets/AssetPack.ts` | `loadPack(id)`: fetch, verify, decode (worker parse, else main-thread parse, else GLTFLoader). |
| `src/assets/glbParse.ts` / `glbBuild.ts` | The GLB as transferable arrays (three-free; the sim worker's `PARSE_GLB`), and the main-thread wrap into three objects. |
| `src/assets/AssetRegistry.ts` | Prop id → pack, biome → pack, pooled kind → prop; `requestAsset` / `preloadBiomeAssets` / `instantiateAsset`. |
| `src/assets/packPoolGeometry.ts` | A prop as a drop-in for a pooled primitive (`<PooledInstances upgrade>`). |
| `src/assets/useAssetInstance.ts` | React: the authored instance, or the primitive until it lands. |

The output lives in `public/packs/`, not `public/assets/`: Vite writes its hashed chunks to
`build/assets/`, and `check-build-manifest.mjs` requires every file there to carry a hash.

Asset names are dotted prop ids (`raft.hull.default`, later `rock.boulder`, `trestle.deck`);
the file name is the id. Pack ids are lower-case kebab. `core` carries what any run can need
whatever the biome (vehicles, cosmetics) and is precached; the biome packs (`glacial`,
`lumber`, `hydro`, `canyon`, `delta`) are runtime-cached on first load only (OFFLINE.md).

## The pipeline

```bash
pnpm build:assets    # assets/src/ → public/packs/ (also runs at the start of `pnpm build`)
pnpm check:assets    # rebuild in memory, exit 1 if public/packs/ differs (CI)
```

Per source: `dedup` + `weld`, one baked level per sidecar entry (each re-reads the source
and runs meshopt's simplifier at that level's `ratio` / `error`, so no level simplifies a
simplified mesh), then `EXT_meshopt_compression` + `KHR_mesh_quantization`. Each level is a
root child node `lod<N>` (no dots: GLTFLoader strips them from node names).

```json
{ "licence": "CC0-1.0",
  "source": "scripts/author/raft-hull.mjs",
  "lods": [ { "distance": 0 },
            { "ratio": 0.45, "error": 0.01, "distance": 14 },
            { "ratio": 0.15, "error": 0.04, "distance": 40 } ] }
```

`distance` is the camera distance (m) from which a level is drawn (`THREE.LOD`); level 0 is
the source at distance 0. `licence` (an SPDX id) and `source` (a URL, or the in-repo authoring
script) are required and copied into the manifest: every shipped mesh says where it came from.

**Reproducible**: sorted inputs, no timestamps, gltf-transform and meshoptimizer pinned to
exact versions in `package.json` (and recorded in each manifest's `tools`). CI's "Asset packs
match their sources" step runs `--check` — the asset twin of the WASM stamp diff. A source
edited without a rebuild, or a hand-edited output, fails it. If a pinned tool is bumped, rebuild
and commit the new bytes in the same PR.

## The manifest

`public/packs/<pack>/manifest.json` (schema 1):

| Field | Meaning |
|-------|---------|
| `pack`, `schema` | Checked against the request; a mismatch is a load failure. |
| `stamp` | sha256 over the pack's assets, 16 hex. Every `.glb` is fetched as `<file>?v=<stamp>`. |
| `assets[name].bytes`, `.sha256` | The runtime rejects bytes that disagree (size always; sha256 where `crypto.subtle` exists). |
| `assets[name].sourceSha256` | Hash of the source `.glb` + sidecar it was built from. |
| `assets[name].bounds` | From the uncompressed source: `min` / `max` / `center` / `radius`. |
| `assets[name].lods` | `{ distance, triangles }` per baked level. |
| `assets[name].textures` | True when the `.glb` carries KTX2 images (the loader then brings KTX2Loader). |
| `assets[name].licence`, `.source` | From the sidecar (#597 C.1). |

Delivery: the manifest revalidates (`no-cache`); a stamped `.glb` is immutable
(`public/.htaccess`). `check-build-manifest.mjs` (check 5b) fails a build whose manifest
does not describe the files beside it. Every pack file is pinned in its `EXPECTED_PASSENGERS`,
and `--budget` enforces `packMaxBytes` per pack from `build-budget.json`.

## Adding an asset

1. Put `<prop.id>.glb` and its sidecar (licence, source, LODs) in `assets/src/<pack>/`. Keep
   the conventions: metres, +Y up, forward −Z, origin where the consumer expects it.
2. `pnpm build:assets`; add the new `public/packs/<pack>/<prop.id>.glb` to
   `EXPECTED_PASSENGERS` in `scripts/check-build-manifest.mjs`.
3. Add the prop id → pack row to `PROP_PACKS` in `src/assets/AssetRegistry.ts` (and, for a
   pooled decoration, a row in `POOLED_PROPS`; see *Biome packs* below).
4. In the consumer: `useAssetInstance('<prop.id>', buildPrimitive)`, where `buildPrimitive`
   is a module-level function returning today's primitive as an `AssetInstance`. Never derive
   physics from the visual (for the raft, `colliders={false}` + the explicit cuboids in
   `src/vehicles/RaftVehicle/raftHull.ts`).

## The raft hull (phase A.3)

`assets/src/core/raft.hull.default.glb` is written by `scripts/author/raft-hull.mjs` (seven
lashed logs, two cross-beams, a plank seat, one material, colour in `COLOR_0`). It is a
procedural *source*, not a build step: a hull exported from Blender can replace the `.glb` with
no code change. The wet-hull tint scales the instance's own material from its dry colour.

The colliders did not change: `RAFT_HULL_COLLIDERS` is the pair of cuboids
`@react-three/rapier` used to derive from the primitive boxes (pinned by `raftHull.test.ts`),
now declared explicitly so the auto-collider pass can never pick up the authored mesh. The
worker body keeps its own half-extents.

Loading: the hull's pack is requested when the raft chunk lands (the idle prefetch in
`VehicleMount`, or the menu prefetch for a raft-start map), so a swap usually mounts the
authored hull on its first frame. Until then, or if the pack fails, the primitive boxes draw.

## Parsing on the sim worker (#597 B)

`loadPack` fetches and verifies a pack's files on the main thread, then hands each `.glb` to
the session's sim worker (`PARSE_GLB`, `src/sim/simWorkerCore.ts`) when one is live
(`joinSimWorkerProxy()`: it waits for a handshake in flight, and never starts one). The worker runs `parseGlb`
(`src/assets/glbParse.ts`): the GLB container, the meshopt decode of every buffer view, and
a dense copy of each accessor, posted back as transferred `ArrayBuffer`s with a small node /
material table and the `lod<N>` roots. The main thread only wraps them (`buildGlbLevels`,
`glbBuild.ts`): `BufferAttribute` views, one `MeshStandardMaterial` per glTF material, the node
tree — the same objects GLTFLoader builds for these files.

- **No worker** (`?simWorker=0`, a failed handshake, a worker that dies before or during the
  request): the same `parseGlb` runs on the main thread. `glbParse.test.ts` pins worker =
  main-thread arrays, and both = GLTFLoader (values, transforms, materials), for every committed
  pack.
- **Outside the parser's scope** (a manifest row with `textures: true` skips the parser; in the
  file, KTX2 textures, sparse accessors, external buffers, non-triangle modes:
  `GlbUnsupportedError`): GLTFLoader on the main thread, as before. Only this path imports the
  GLTFLoader chunk; a pack parsed by either `parseGlb` run never requests it.
- **A broken file** (bad magic, not glTF 2.0, no JSON chunk, a chunk past the end of the file,
  a missing accessor): a plain `Error`, not `GlbUnsupportedError` — GLTFLoader cannot read it
  either. The worker answers with the error, the main-thread parse throws it again, `loadPack`
  rejects, and `AssetRegistry` marks the prop failed: the primitive stays. (Bytes reach the
  parser only after the manifest's size + sha256 check, so this means a bad build, not a bad
  download.)
- **The decoder** is `meshoptimizer/decoder` (`assets/meshoptDecoder.ts`; the release
  `build:assets` encodes with, a runtime dependency) on both threads, and GLTFLoader's
  `setMeshoptDecoder` on the fallback. Not three's vendored copy: the worker's module graph
  reaches no `three` import (`simWorkerGraph.test.ts`). `glbParse.test.ts` decodes its GLTFLoader
  reference with three's copy, so the two sides share no decoder.
- **Tests**: `AssetPackParsePaths.test.ts` drives `loadPack` through a real `SimWorkerProxy` and
  worker core: live worker, no worker, a worker death mid-request, two malformed hulls, a
  textured row; each ends in a loaded pack or the registry's primitive, and the GLTFLoader
  chunk is requested only for the textured row.
- **First request.** Boot does not await the sim worker: its handshake starts as the run mounts
  (`WaterForceSystem`, the physics and voice links), the same moment the first segments and the
  raft ask for their packs. `joinSimWorkerProxy()` therefore waits for a handshake in flight
  instead of taking the main-thread parse because the request was a few frames early; the
  primitive draws meanwhile. With no handshake started it answers null at once.
- **Trace** (`assets` track): `parse-glb-worker` on the sim worker; on the main thread
  `glb-build` (the wrap), and only on the fallbacks `parse-glb` / `parse-glb-loader`. A boundary
  crossing with a live worker shows no main-thread parse span.

## Biome packs (#597 C.1, D.1)

`scripts/author/biome-packs.mjs` writes six props per pack — glacial seracs, ice shelves,
erratics; lumber logs, log piles, trestle posts; hydro grates, rebar, spillway lips, concrete
blocks; red-sandstone boulders, hoodoos, slabs; delta reeds, sandbars, driftwood. They are
originals from fixed-seed PRNGs (CC0, `source` = the script), vertex-coloured, untextured and
low-poly (tens of kB per pack against a 1.5 MB `packMaxBytes` ceiling each). Any source can be
replaced by a DCC export or a CC0 scan with its own sidecar licence; nothing in code changes.

`AssetRegistry` maps biomes to packs (`glacialMelt` / `glacier` → `glacial`, `lumberFlume` →
`lumber`, `hydroDam` → `hydro`, `slotCanyon` → `canyon`, `delta` → `delta`) and pooled
decoration kinds to props per pack (`POOLED_PROPS`: `rock-scatter`, `driftwood`,
`canyon-deco-boulder`, `canyon-deco-wall-rock` today).

**Streaming.** A `TrackSegment` calls `preloadBiomeAssets(biome)` when it mounts. Segments
mount several ahead of the player, so a biome's pack is fetched and parsed (on the worker) a
reach before its boundary. A decoration layer passes `upgrade={packGeometryUpgrade(prop)}` to
`<PooledInstances>`; the prop id joins the pool key. The registry asks the upgrade once per
frame until it answers, then `InstancePool.swapGeometry` replaces the pool's InstancedMesh at
the same capacity — same blocks, same order, no React remount (`pool-geometry-swap` span).

**Same program.** `packPoolGeometry` bakes the prop's lod0 (node transforms, dequantisation),
fits its bounding box to the primitive's (same centre, same largest extent, so the placement
matrices size it the same), and conforms it to the primitive's exact attribute layout
(Float32, same names and item sizes; COLOR_0 → `color` only where the primitive has one, `uv` a
box projection). The material and its vertex layout are unchanged, so the swap reuses the
primitive's compiled program.
