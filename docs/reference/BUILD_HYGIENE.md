# Build Hygiene: Determinism and the Unhashed-Passenger Contract (2026-09-17)

Read-only investigation of `pnpm build` reproducibility, plus a manifest contract and a
standalone guard for the files Vite does **not** content-hash.

Scope lock honoured: `deploy.py`, `build_and_patch.py`, `vite.config.ts`, `index.html`,
`src/systems/water/`, `src/physics/`, and `verification/` were **read but not modified**.
`package.json` was not modified — see [§8](#8-recommended-package-json-entry) for the exact line to add.
Nothing in this document was fixed; everything is reported or guarded. Two deliverables were added:
this file and [`scripts/check-build-manifest.mjs`](../../scripts/check-build-manifest.mjs).

Commands run: `pnpm install --frozen-lockfile`, `pnpm build` ×2, `pnpm audit`.

> **Drift since this snapshot (updated 2026-10-08).** The figures below are the 2026-09-17
> measurements. Since then: the WASM pair is rebuilt for `ENVIRONMENT='web,worker'` with LTO,
> closure, `FILESYSTEM=0`, emmalloc and a 16 MB heap — current stamp **`e2d26214c2863608`**, pair
> **54,279 B** (glue 15,482 + wasm 38,797); the stamp still proves pairing exactly as §3 describes.
> The Three.js r168 pin (#419) is gone — `three` is 0.185 — so §7's "blocked by the r168 pin" group
> is historical. The `vendor-post` chunk and the `postprocessing` packages were removed (see
> `CLAUDE.md` Step 4), so §4's `vendor-post` finding is resolved.
> The pinned `public/` inventory is no longer 37. `.htaccess` (#461: `DirectoryIndex`, a UTF-8
> charset, no COOP/COEP; `verify:deploy` checks it), the Basis transcoder, and the Rock031 KTX2 set
> (#466 Phase D) bring `EXPECTED_PASSENGERS` to 45. The "37/37" row below is the 2026-09-17 measurement.

---

## 0. Summary

| Question | Answer |
|---|---|
| Is `pnpm build` deterministic? | **Yes, modulo one deliberate entropy source.** Every byte is reproducible except what derives from `BUILD_IDENTITY`, which embeds a wall-clock timestamp and a random nonce. |
| Do the `public/` passengers arrive byte-identical? | **Yes — 37/37**, verified by sha256. |
| Is the `watershed_native.js` / `.wasm` pair coherent? | **Yes.** `sha256(js ‖ wasm)[0:16]` = `4d5ade0f0dc990a0`, matching the stamp `emscripten/build.sh` recorded. Same emcc invocation. (Current stamp: `e2d26214c2863608`.) |
| Are the dead `shaders/*.wgsl` gone locally? | **Yes.** Neither `public/shaders/` nor `build/shaders/` exists; the source-side `shaders/` directory is gone too. |
| Do the chunk budgets still hold? | `vendor-rapier` 2.237 MB and entry 1.815 MB — **yes, essentially unchanged**. But they should not hold: see [§4](#4-chunk-sizes-against-budget). |
| `pnpm audit` | 47 advisories. **One group ships to browsers** (`fast-uri` via `ajv`). Exactly one group is blocked by the r168 pin (pin since lifted; `three` 0.185). |

Four findings not previously recorded are in [§6](#6-new-findings). The most consequential:
**Rapier's WASM ships three times, and one of the three copies is dead and divergent.**

---

## 1. Environment and build outcome

`pnpm install --frozen-lockfile` succeeded in 3.2 s against the committed `pnpm-lock.yaml`.
pnpm declined to run two postinstall scripts (`esbuild@0.27.7`, `puppeteer@24.40.0`); neither
blocked the build.

`pnpm build` is `npm run build:wasm && vite build`. As in the deploy audit, **`build:wasm` skipped
gracefully**: `emcc`/`emcmake` are not on `PATH`, `emscripten/build.sh` detects this, prints
`[build:wasm] Emscripten not found — skipping WASM compile`, and exits 0. The committed
`public/watershed_native.{js,wasm}` were reused rather than regenerated.

This is worth stating plainly, because it is also what makes the WASM half of the build trivially
reproducible here: **this run did not exercise emcc determinism at all.** A machine with emsdk
loaded would recompile both files, and whether *that* is byte-reproducible is a separate,
unanswered question. `WATERSHED_REQUIRE_WASM=1` converts the skip into a hard failure.

> **Superseded (#467).** `pnpm build` is now `vite build` alone and ships the committed pair;
> `pnpm build:full` is the old chain. `build.sh` fails without emcc or with an emcc other than
> `emscripten/EMCC_VERSION`, and rebuilding at the pin *is* byte-reproducible (it reproduces the
> committed stamp). See [`WASM.md`](../../WASM.md#toolchain-pin-467).

`vite build` succeeded both times: 1102 modules, ~12 s, no errors. The two pre-existing warnings
(dynamic-vs-static import of `three.webgpu.js`; >500 kB chunks) reproduced identically and are
unrelated to determinism.

---

## 2. Determinism: two builds compared

Both builds ran from the same clean tree at `736c0e0`, into separate preserved copies of `build/`.
Of 52 emitted files, **42 are byte-identical** and **10 differ**.

### Byte-identical across runs (42 files)

All 37 `public/` passengers, plus:

| File | Size |
|---|---|
| `assets/vendor-three-Dj7yHq31.js` | 1,068,786 |
| `assets/vendor-rapier-DW2HfIcf.js` | 2,237,128 |
| `assets/vendor-post-DD9N1iSc.js` | 700 |
| `assets/rapier.worker-B1wd4Aqq.js` | 2,244,843 |
| `assets/index-BOXWngyV.css` | 30,457 |

Identical filenames *and* identical bytes. Rollup's chunk ordering, module ID assignment, minified
identifier allocation, and CSS emission are all stable here. **There is no non-deterministic
chunk ordering and no embedded timestamp in the vendor output.**

### Differed across runs (10 files) — single root cause

```
BUILD_ID                                     (content)
index.html                                   (content)
assets/index-CH0CHYjD.js  → index-DXu6qYDC.js            (renamed + content)
assets/CanyonNodeMaterial-BMTxB5VC.js   → -DvmGzP4M.js   (renamed + content)
assets/CritterNodeMaterials-CvN7WUEl.js → -Bzrm4KKX.js   (renamed + content)
assets/FoliageNodeMaterials-Z10qtgTk.js → -D6yrfQ3J.js   (renamed + content)
assets/RiverNodeMaterial-CMVGaE04.js    → -OPY2XtjG.js   (renamed + content)
assets/SkyNodeMaterial-DC9y0dDd.js      → -DVjiz_6W.js   (renamed + content)
assets/WaterNodeMaterial-BuxFS2z1.js    → -CCZXFSz4.js   (renamed + content)
assets/WeatherNodeMaterial-CRu2nbL7.js  → -BmnTvL5P.js   (renamed + content)
```

The cause is **not** a guess. `vite.config.ts` builds a single string:

```ts
const BUILD_IDENTITY = `${shortGitSha()} ${readWasmArtifactStamp()} ${new Date().toISOString()} n${randomBytes(1)[0]}`;
```

Observed values:

```
run A:  736c0e0 4d5ade0f0dc990a0 2026-09-17T05:00:27.951Z n8
run B:  736c0e0 4d5ade0f0dc990a0 2026-09-17T05:00:55.390Z n133
```

The git SHA and WASM stamp are stable. `new Date().toISOString()` and `randomBytes(1)[0]` are the
entropy. Both are deliberate — the comment in `vite.config.ts` explains that the nonce exists
specifically so `index.html`'s byte length moves, defeating a size-based skip in `deploy.py`.

That entropy propagates through four mechanisms:

1. **`define: __WATERSHED_BUILD_IDENTITY__`** inlines the string into whichever chunk references
   it — the entry. Confirmed in the output: `const SZ="736c0e0 4d5ade0f0dc990a0 2026-09-17T05:00:27.951Z n8"`.
   Different bytes ⇒ different Rollup hash. **This is the whole cause.**
2. **Hash cascade.** The 7 lazy `*NodeMaterial*` chunks each statically
   `import … from"./index-<hash>.js"`. When the entry's hash changes, their *own* bytes change
   (the import specifier is part of the file), so their hashes change too. Verified: after
   normalizing `-XXXXXXXX.js` specifiers, every one of the 7 is **byte-identical** between runs.
   They contain no build identity of their own; they are pure collateral.
3. **`transformIndexHtml`** writes the identity into `<meta name="build-id">`, and `index.html`
   also carries the entry's new hash.
4. **`writeBundle`** writes `build/BUILD_ID`.

Verification that nothing else is at play: normalizing both the identity string and all
8-char hashes makes the entry chunk **byte-identical** between runs:

```
$ sed -E -e 's/2026-09-17T05:00:[0-9.]+Z n[0-9]+/STAMP/g' -e 's/-[A-Za-z0-9_-]{8}\.js/-HASH.js/g' …
ENTRY IDENTICAL after normalization
```

### What this costs, and the recommendation

`pnpm build` is reproducible. The build *identity*, by design, is not. Two consequences:

- **A content hash no longer signals a content change.** 8 of the 12 JS chunks re-hash on every
  build, including the 1.81 MB entry. The self-verifying property that makes `assets/` safe to
  deploy blind is preserved for the four vendor chunks and defeated for the rest. You cannot look
  at two builds' hashes and conclude whether any code changed.
- **Cache churn.** Every deploy forces every client to re-download the 1.81 MB entry (528 kB
  gzipped) plus 7 lazy chunks, even for a no-op rebuild.

**Recommendation (not applied — `vite.config.ts` is scope-locked):** derive the value passed to
`define` from *content only* — `shortGitSha()` + the WASM stamp — and keep the timestamp and nonce
in the `transformIndexHtml` meta tag and `BUILD_ID`, which are what `deploy.py`'s size-skip
actually reads. `index.html` and `BUILD_ID` would stay unique per build; the entry chunk and its 7
dependents would become content-addressed again. This is a change to a file another agent owns
this week, so it is filed here rather than made.

---

## 3. The manifest contract

52 files: **13 hashed** (all under `assets/`), **39 unhashed**, 15,253,502 bytes total.

Regenerate at any time:

```bash
node scripts/check-build-manifest.mjs --manifest
node scripts/check-build-manifest.mjs --json build-manifest.json
```

### Correction to `DEPLOY_AUDIT.md` §1

The audit lists **36** unhashed passengers. The correct figure is **37**, and two entries are wrong:

| Audit says | Actually |
|---|---|
| "6 `Rock031_*` textures" | **7 files.** `Rock031.png` (386,708 B) was omitted — it does not match the `Rock031_1K-JPG_*` naming and was missed. |
| "`shaders/heightmap_flow.wgsl`" | **Does not exist.** `public/shaders/` is gone (see [§5](#5-dead-file-verification)). |
| `index.html` "718 bytes" | **812 bytes.** The `<meta name="build-id">` line was added after the audit. |

Net: 36 − 1 (wgsl) + 1 (png) = **37**. Both errors were in the audit's *favour* (it under-counted
the real exposure by one live file while counting one dead one), which is why the count matched.

### The 39 unhashed files

| Group | Count | Bytes | Notes |
|---|---|---|---|
| `index.html` | 1 | 812 | generated; references 5 hashed files by exact name |
| `BUILD_ID` | 1 | 55 | generated by `writeBundle` |
| `Rock031*` textures | 7 | 6,181,147 | **largest group on disk** |
| `sounds/*.mp3` | 23 | 395,140 | see [§6.3](#63-the-23-mp3s-are-6-placeholder-stubs) (since replaced: 23 distinct, 681,264 B) |
| `rapier.wasm` | 1 | 1,569,588 | **dead — deleted, see [§6.1](#61-rapiers-wasm-ships-three-times)** |
| `levels/*` | 4 | 10,824 | 3 JSON + `README.md` |
| `watershed_native.{js,wasm}` | 2 | 60,869 | emcc pair (since rebuilt: 54,279 B, #454) |
| `collision.wav` | 1 | 324 | |

### The contract, as asserted by the guard

`scripts/check-build-manifest.mjs` asserts eight properties. Each one was tested by deliberately
breaking it against a throwaway copy of `build/`; all eight produce a non-zero exit and a
specific message.

| # | Assertion | Catches |
|---|---|---|
| 1 | Every `public/` file (except `index.html`) arrives in `build/` with an identical sha256 | A passenger whose bytes changed under a name that did not — **the exact class of bug that let the deploy serve an incoherent build for a month** |
| 2 | `build/index.html` is the *generated* document (has a `./assets/` module script, no `__WATERSHED_BUILD_ID__` placeholder) and is **not** byte-identical to `public/index.html` | See [§6.2](#62-publicindexhtml-is-a-blank-page-waiting-to-happen) |
| 3 | Every `assets/…` path `index.html` references exists in the build | A dangling entry reference — a white screen |
| 4 | `build/BUILD_ID` equals `index.html`'s `build-id` meta | Two halves of the output from different builds |
| 5 | `sha256(watershed_native.js ‖ .wasm)[0:16]` equals `WASM_ARTIFACT_STAMP`, matches `BUILD_ID`'s stamp field, and the glue references `"watershed_native.wasm"` | A `.js`/`.wasm` pair from **different emcc invocations**, or a JS bundle compiled against a different WASM than the one shipped beside it |
| 6 | No `build/shaders/` or `public/shaders/` | A resurrected dead asset lane; a stale output tree |
| 7 | Every unhashed file in `build/` is declared in the script | A **new** unguarded passenger added without anyone noticing |
| 8 | Every file under `assets/` carries an 8-char hash | A chunk silently losing its content hash |

Assertion 5 is the strongest guarantee available, and it is nearly free: `emscripten/build.sh:120`
already computes `sha256(js ‖ wasm)[0:16]` and writes it to
`src/systems/water/wasmArtifactStamp.ts`. That stamp *is* a pairing proof — recomputing it from
the shipped files proves the two came from one emcc run. Value at the time `4d5ade0f0dc990a0`, verified
identical across `public/`, `build/`, `BUILD_ID`, and the declared stamp (current: `e2d26214c2863608`).

The passenger inventory is **pinned in the script, not derived from `public/`**. Deriving it would
make assertion 7 vacuous: any file someone dropped into `public/` would be self-justifying. Adding
a passenger should be a line in a commit.

---

## 4. Chunk sizes against budget

Budgets: 60 FPS, <300 MB memory post-load.

| Chunk | Raw | gzip | vs. last measurement |
|---|---|---|---|
| `assets/rapier.worker-*.js` | 2,244,843 | 837,605 | — |
| `assets/vendor-rapier-*.js` | 2,237,128 | 834,218 | 2.2 MB → **holds** |
| `assets/index-*.js` (entry) | 1,814,777 | 527,420 | 1.77 MB → **holds** (+2.5%) |
| `assets/vendor-three-*.js` | 1,068,786 | 298,074 | — |
| `assets/index-*.css` | 30,457 | 5,839 | — |
| 7 lazy `*NodeMaterial*.js` | 24,760 | 10,843 | — |
| `assets/vendor-post-*.js` | **700** | 425 | — |
| **Total `assets/`** | **7,421,451** | ~2.51 MB | |
| **Total `build/`** | **15,253,502** | | |

Both prior figures still hold. Neither *should*.

**`vendor-rapier` at 2.237 MB is not a Rapier-sized number.** *(Historical: #485 took the wasm out,
#657 replaced the package, §10.)* It is
`@dimforge/rapier3d-compat` with its 1.57 MB `.wasm` base64-inlined into JavaScript — a single
2,092,530-character string literal. Base64 costs 33% over the wire *and* forces the whole module
through the JS parser before `WebAssembly.compile` ever sees it. It is then shipped **twice** (see
[§6.1](#61-rapiers-wasm-ships-three-times)).

**`vendor-post` at 700 bytes is a manualChunks split that is not doing its job.** *(Resolved: the
`postprocessing` packages and the `vendor-post` bucket have since been removed.)* It contains
only three Three.js base classes (`Pass`, `FullScreenQuad`, and a fullscreen triangle geometry).
The actual `postprocessing@6` package landed in the **entry chunk**, not here. `CLAUDE.md` already
notes that nothing imports `@react-three/postprocessing`; what it does not note is that naming
`postprocessing` in `manualChunks` failed to extract it, so the effect library is inflating the
1.81 MB entry instead of splitting out.

**`ajv` + `ajv-formats` ship to every player inside the entry chunk.** Confirmed by the `schemaEnv`
and `must be equal to one of the allowed values` markers in `index-*.js`. `ajv` is a runtime
JSON-Schema *compiler* (676 kB of `dist/` in `node_modules`), pulled in by `levelValidator.ts`,
`reachValidator.ts`, and `PersistenceSystem.ts`. It is the only reason `fast-uri` — the one
browser-reachable security advisory in [§7](#7-pnpm-audit) — is in the bundle at all. Validating
authored maps at runtime in a shipped game build is a design question worth asking; for map JSON
the project authors itself, schema validation belongs in `typecheck`/CI.

### Against the 300 MB budget

Nothing here is measured FPS or heap, and this task did not run the game. What the manifest
does establish is the *floor*: if a session loads both Rapier copies, decoded Rapier WASM alone is
~3.1 MB of `ArrayBuffer` plus two compiled `WebAssembly.Module`s, on top of ~4.19 MB of base64
string that must be parsed and then (hopefully) collected. That is a real, avoidable fraction of
the budget before a single canyon chunk exists. **Flagged, not measured.**

Nothing has grown unreasonably since the last measurement. The sizes were already unreasonable.

---

## 5. Dead-file verification

The audit found 4 `shaders/*.wgsl` on the server that the codebase no longer generates, plus
`heightmap_flow.wgsl` which it then listed among the live passengers. Locally, as of `736c0e0`:

```
$ ls public/shaders
ls: cannot access 'public/shaders': No such file or directory
$ ls build/shaders
ls: cannot access 'build/shaders': No such file or directory
```

The source-side shaders directory is gone as well (`ls` on it fails identically; it is not spelled
out here because `scripts/validate-markdown-paths.js` resolves any `src/…` token in living markdown
and would flag the citation as a broken path — which is precisely the point being made).

**`public/shaders/` and `build/shaders/` contain only what is expected: nothing.** The whole lane
is retired, including `heightmap_flow.wgsl` itself — so the server's dead-file count is **5**, not 4.

Checked for a dangling runtime fetch, since a retired asset that something still requests is worse
than a dead one: **there is none.** The `HeightmapFlow.ts` module that used to fetch it no longer
exists, and nothing under the source tree fetches a `.wgsl`. The only WGSL left is inline template literals in
`src/rendering/gpuChores/kernels.wgsl.ts` (compiled into the bundle, correct) and prose comments.
Guard assertion 6 keeps it that way.

Two documentation drifts, noted not fixed: `CLAUDE.md`'s directory map still lists
a source-side `shaders/HeightmapFlow.ts`, and `weekly_plan.md:213` (now `docs/archive/swarm/weekly_plan.md`) still describes
`public/shaders/heightmap_flow.wgsl` as existing and fetched.

---

## 6. New findings

### 6.1 Rapier's WASM ships three times

| Copy | Size | sha256 (16) | Reachable? |
|---|---|---|---|
| inlined in `assets/vendor-rapier-*.js` | 2,092,530 B base64 → 1,569,397 B wasm | `18157113bd106b5c` | yes |
| inlined in `assets/rapier.worker-*.js` | 2,092,530 B base64 → same | `18157113bd106b5c` | yes |
| `build/rapier.wasm` (passenger) | 1,569,588 B | `1ce1c8c4036b4dcd` | **no** |

Two distinct problems.

**The two inlined copies are byte-identical** — same 2,092,530-char base64 blob, same sha256 —
because `rapier.worker.ts` (deleted in #682) imports `@dimforge/rapier3d-compat`, and a Rollup worker
bundle cannot share a chunk with the main graph. So the engine is emitted once for the main thread
and once for the worker: **4.19 MB of base64 (1.67 MB gzipped) for one physics engine.**

**`build/rapier.wasm` is dead, and it is a *different build* of Rapier.** 1,569,588 bytes versus
the 1,569,397 actually executed — 191 bytes apart, valid WASM (`\0asm`), different sha256. Nothing
in the repo references it:

```
$ grep -rn 'rapier\.wasm' . | grep -v node_modules | grep -v '^\./build/'
# only docs/ prose — zero hits in src/
```

`rapier3d-compat` is the *compat* build precisely because it inlines its WASM and needs no
side-car file. So this passenger is **1.57 MB deployed on every release, never fetched by anything,
and skewed from the engine the game actually runs.** It is the single worst instance of the class
this task is about: unhashed, so its name never changes; unreferenced, so nothing errors; stale,
so anyone who does diff it against the running engine gets a false signal.

**Resolved:** `public/rapier.wasm` has been deleted and its line dropped from
`EXPECTED_PASSENGERS` — −1.57 MB per deploy. `deploy.py` had no reference to it, so nothing else
needed to change.

### 6.2 `public/index.html` is a blank page waiting to happen

`public/index.html` exists and is a **script-less duplicate** of the root `index.html` template —
same markup, but with no `<script type="module">` and no `build-id` meta.

Vite copies `publicDir` into `outDir` and *then* writes the generated `index.html`, so the
generated document wins today; the shipped file is 812 bytes and correct. But the correct outcome
depends entirely on that ordering, for a file that has no reason to exist. If the order ever
inverted — a Vite change, a plugin, a `build_and_patch.py` step — **the deploy would serve a
syntactically valid page that loads no JavaScript at all.** No build error, no 404, no console
error. A blank `<div id="root">`.

This is the one unhashed file whose failure mode is total and silent, which is why guard assertion
2 checks the *outcome* (is `build/index.html` the generated document?) rather than trusting the
ordering. **Resolved: `public/index.html` has been deleted**, and the guard's `PASSENGER_EXCLUDED`
set no longer carries it — if it is ever resurrected, the passenger-inventory check now fails
loudly on it instead of silently excluding it.

### 6.3 The 23 `.mp3`s are 6 placeholder stubs

All 23 `sounds/*.mp3` are **exactly 17,180 bytes**, and there are only **6 distinct sha256 values**
among them. `ambient_canyon`, `ambient_water`, `ambient_wind`, and `rapids_roar` are the same file;
so are all four `collide_*` plus `land_hard`/`land_impact`/`land_soft`/`raft_creak`; and so on.

These are placeholders, not audio. Not a defect — but worth recording, because 23 unhashed files
carrying 6 payloads will be replaced *in place* when real audio lands, one name at a time, with no
hash to signal it. That is precisely the deploy-invisibility this contract exists to cover, and
guard assertion 1 covers it.

**Resolved (2026-09).** All 23 were replaced in place by project-synthesized foley
(`scripts/generate-sounds.mjs`, byte-stable; recipes and license in `public/sounds/README.md`):
**23 distinct sha256 values**, 681,264 bytes. Filenames are unchanged, so `SOUND_DEFS` URLs did
not churn. `src/systems/audio/soundDefs.test.ts` now fails if two file entries share a hash —
names that legitimately share a payload say so with `aliasOf`. The replacement exercised exactly
the class above: `ambient_canyon.mp3` and `ambient_wind.mp3` are both 128,731 bytes, so a
size-only skip would have been wrong. `deploy.py` size-skips only `assets/<name>-<hash>.<ext>`,
so every `sounds/` file still uploads on every deploy. `public/sounds/README.md` is a new pinned
passenger in `scripts/check-build-manifest.mjs`.

### 6.4 `build:wasm`'s skip is silent in the one place it matters

When `emcc` is absent, `build.sh` exits 0 and the build proceeds against committed artifacts. The
stamp mechanism keeps that *coherent* — `wasmArtifactStamp.ts` still describes the committed pair,
and guard assertion 5 confirms it. So a skipped WASM build cannot produce a mismatched pair; it can
only produce an **old** one, which the stamp in `BUILD_ID` makes visible. Recording this because it
is the rare case where the existing design is already right, and the deploy audit's concern about
a `26999/33817`-byte pair being live is a *staleness* problem, not an incoherence one.

---

## 7. `pnpm audit`

47 advisories: **32 high, 13 moderate, 2 low**. Grouped by package, with the distinction the task
asked for — what the Three.js r168 pin (epic **#419**) blocks, versus what is independently fixable.

### Ships to the browser (1 group)

| Severity | Package | Path | Patched | Blocked by #419? |
|---|---|---|---|---|
| **high** ×7 | `fast-uri@3.1.0` | `. > ajv > fast-uri` | `>=3.1.6` | **No — independently fixable** |

The only advisory group reachable in a production build. `ajv@8.18.0` is a direct dependency
bundled into the entry chunk ([§4](#4-chunk-sizes-against-budget)); `fast-uri` is its URI resolver.
Seven advisories, all host-confusion / SSRF / path-traversal in URI parsing. Nothing to do with
`three`. A `pnpm.overrides` entry for `fast-uri@^3.1.6` resolves all seven without touching
`ajv`'s own version. **Highest-value independently fixable item in the audit.** The exposure is
limited (these paths are reached when resolving `$ref`/`$id` URIs in schemas the project authors
itself, not attacker-supplied ones), so this is a hygiene fix rather than an incident — and it
disappears entirely if `ajv` stops shipping to the browser at all.

### Blocked by the r168 pin (1 group) — historical; the pin has since been lifted

| Severity | Package | Path | Patched | Notes |
|---|---|---|---|---|
| moderate ×2 | `fflate@0.6.10` | `. > three-stdlib@2.36.1 > fflate` | `>=0.6.11` | `three-stdlib` 2.36.1 tracks r168 |
| moderate ×2 | `fflate@0.8.2` | `. > @types/three@0.168.0 > fflate` | `>=0.8.3` | types only, never shipped |

The only group genuinely gated on #419. Both are `unzipSync` infinite-loop-on-malformed-archive;
**neither reaches the bundle** — verified, `fflate` does not appear in any `build/assets/*.js`
(`three-stdlib`'s zip loaders are tree-shaken out, and `@types/three` is types-only). Low urgency,
and correctly deferred to the epic. Note `three@0.168.0` itself carries **no advisory** — the pin
blocks this one transitive `fflate`, and nothing else in the audit.

> **Follow-up at the r178 bump ([#434](https://github.com/ford442/Watershed/issues/434) phase B1):**
> the bump does **not** clear this group. `@types/three@0.178.0` still depends on `fflate ~0.8.2`,
> and `three-stdlib@2.36.1` reaches the tree through drei (and, until #657, `@react-three/rapier`), not through the
> `three` pin, so it still resolves `fflate@0.6.10`. Neither ships — re-checked on the r178 build,
> no `build/assets/*.js` contains `fflate` or `unzipSync`.

### Independently fixable, build/test tooling only (never shipped)

| Severity | Package | Path | Patched |
|---|---|---|---|
| high ×1, moderate ×1 | `vite` | `. > vite` | `>=7.3.5` |
| high ×4, moderate ×2 | `postcss` | `. > vite > postcss` | `>=8.5.23` |
| high ×3 | `nanoid` | `. > vite > postcss > nanoid` | `>=3.3.18` |
| low ×1 | `esbuild` | `. > vite > esbuild` | `>=0.28.1` |
| high ×6, moderate ×1 | `brace-expansion` | `. > @vitest/coverage-v8 > … > brace-expansion` | `>=2.1.4` / `>=5.0.9` |
| high ×4 | `js-yaml` | `. > @react-three/eslint-plugin > eslint > js-yaml` | — |
| high ×2 | `picomatch` | `. > typescript-eslint > … > picomatch` | — |
| high ×2 | `ws` | `. > jsdom > ws` | — |
| high ×2 | `browserslist`, moderate ×1 `baseline-browser-mapping` | `. > @vitejs/plugin-react > @babel/core > …` | `>=2.11.0` |
| low ×1 | `@babel/core` | `. > @vitejs/plugin-react > @babel/core` | `>=7.29.6` |
| moderate ×1 | `vitest`, `@vitest/mocker` | `. > vitest > @vitest/mocker` | `>=4.1.11` |
| high ×8 | `basic-ftp`, `extract-zip`, `ip-address` | `. > puppeteer > @puppeteer/browsers > …` | — |

**None of these reach a player.** Several are Windows-only dev-server issues (`vite`'s
`server.fs.deny` bypass, `esbuild`'s file read) on a project whose own docs target Chrome on
non-Windows hosts. The `puppeteer` chain is `test:visual-smoke` only. Most clear with a
`pnpm update` of `vite` and `vitest`, which is independent of `three`.

### Actionable summary

1. **`fast-uri`** — the only shipped one. Override to `>=3.1.6`, or stop shipping `ajv`.
2. **`vite` → `>=7.3.5`** — clears `vite`, `postcss`, `nanoid`, `esbuild`: 9 advisories, one bump.
3. **`vitest` → `>=4.1.11`**, **`@vitejs/plugin-react`** — tooling, unblocked.
4. **`fflate`** — leave to #419. Not shipped, low urgency.

`pnpm audit` exits **1**, so it cannot be added to a CI gate as-is without a severity threshold or
an allowlist. Recording that as a fact, not proposing the gate.

---

## 8. Recommended `package.json` entry

`package.json` was **not modified**, per scope. The guard is worth wiring in. Add to `"scripts"`:

```json
    "check:build-manifest": "node scripts/check-build-manifest.mjs",
```

The script needs no arguments, no build step of its own, and no network. It expects `build/` to
exist and exits **2** (distinct from a contract failure's **1**) if it does not, so it is safe to
run unconditionally after `pnpm build`. It can also be pointed at a preserved output with
`--build-dir`, which is how the determinism comparison in [§2](#2-determinism-two-builds-compared)
was made.

It is deliberately **not** chained into `build`. A build that produced a bad manifest is exactly
the build you want to be able to inspect.

---

## 9. Which unhashed files deserve a guard

All 39, but for three different reasons and at three different strengths.

| Files | Recommendation | Why |
|---|---|---|
| `watershed_native.js` + `.wasm` | **Strongest guard — assertion 5.** | The one pair with a *cross-file* coherence requirement. Either alone is valid; mismatched they fail at runtime, in WASM, far from the cause. The stamp makes this verifiable for free. Already the tightest check in the guard. |
| `index.html` | **Guard the outcome, not the bytes — assertions 2, 3, 4.** | Its content legitimately changes every build ([§2](#2-determinism-two-builds-compared)), so byte comparison is useless. What must hold is structural: it is the generated document, every hash it names exists, and `BUILD_ID` agrees. Highest-consequence failure mode of anything in the tree ([§6.2](#62-publicindexhtml-is-a-blank-page-waiting-to-happen)). |
| 37 `public/` passengers | **sha256 identity against `public/`, plus a pinned inventory — assertions 1, 7.** | These are the month-long-bug class verbatim. A pinned inventory matters as much as the hashes: the failure that actually happened was not a corrupted file but an *unnoticed* one. |
| `BUILD_ID` | **Cross-check only — assertion 4.** | Its bytes are entropy by design. Its only invariant is agreeing with `index.html`. |
| `build/rapier.wasm` | **Deleted.** | Was guarded as a passenger for contract completeness, but it was 1.57 MB of dead, divergent weight ([§6.1](#61-rapiers-wasm-ships-three-times)). Removed, along with its `EXPECTED_PASSENGERS` line. |
| `public/index.html` | **Deleted.** | Was not a passenger — an accident that Vite's copy ordering used to hide ([§6.2](#62-publicindexhtml-is-a-blank-page-waiting-to-happen)). |

Not recommended: hashing the passengers by giving them Vite-style names. They are referenced by
stable public URLs from game code (`resolvePublicAsset`), authored map JSON, and the audio system;
hashing them would mean an import-graph rewrite for files that change once a year. **sha256
identity verification at build time is the right strength for this class** — it gives the
self-verifying property the hashed assets get, without the naming churn.

The gap this contract does **not** close: it verifies `build/` against `public/`. It says nothing
about whether `build/` arrives on the server intact. That is `verify:deploy`'s job and
`DEPLOY_AUDIT.md`'s subject. The manifest is designed to be the input to that check — `--json`
emits path/size/sha256 for all 52 files in a form a deploy verifier can compare against a live
fetch.

---

## 10. Boot payload gate (#485)

§4 and §6.1 measured the payload on 2026-09-17 and called the sizes "already unreasonable".
#485 acts on it. Raw sizes of a plain `pnpm exec vite build`, `main` `9e9c746` vs this branch:

| Chunk | Before | After A+B |
|---|---|---|
| `vendor-rapier-*.js` | 2,237 kB | gone |
| `rapier.worker-*.js` | 2,243 kB | 149 kB |
| `rapier_wasm3d_bg-*.wasm` | inside both of the above, as base64 | 1,569 kB, one hashed asset |
| `index-*.js` (entry) | 1,891 kB | 1,342 kB |
| `three.webgpu-*.js` | inside the entry | 673 kB, loaded only by the TSL boot |
| `vendor-three-*.js` | 1,124 kB | 1,124 kB |
| **Total JS** | **~7.5 MB** | **3.49 MB** (gzip 2.65 → 1.04 MB) |

After C (precompiled validators, dev tools lazy): entry 1,355 kB raw / 390 kB gzip, total JS 3,512 kB
raw / 1,014 kB gzip. The entry is **12 kB larger raw than after B and 32 kB smaller gzipped** — see
"Validators" below for why, and what removes the rest.

**What keeps it that way**

- `node scripts/check-build-manifest.mjs --chunks --build-log build.log`: the entry and every chunk
  `index.html` loads must not contain `three.webgpu.js` definition markers, and `vite build` must not
  have printed "dynamic import will not move module into another chunk". (A literal `WebGPURenderer`
  grep cannot be the test: the app's own `isWebGPURenderer` flag reads contain it.)
- `node scripts/check-build-manifest.mjs --budget`: prints the chunk table and enforces
  `build-budget.json`. `build.chunkSizeWarningLimit` is read from the same file, so a local build
  and CI agree. Wasm is counted once by content. The Basis transcoder ships once, as KTX2Loader's own hashed
  asset (the `public/basis/` copy is gone, #466 audit D). Rapier's wasm must exist exactly once.
- `src/physics/rapierWasmAsset.test.ts` inspects `build/`: one `.wasm`, byte-equal to the package,
  no Rapier-sized base64 literal in any chunk.
- `public/.htaccess` cache section: `immutable` for `-<8 hash chars>.(js|css|wasm)` and for the
  stamped `watershed_native.{js,wasm}?v=<16 hex>` URL the loader fetches (not preloaded: the sim
  worker's fetch would not consume a document preload, so it would download twice — #467 gate);
  `no-cache` for `index.html`, `BUILD_ID`, the bare `watershed_native.*` and every other public/
  passenger (`.ktx2|.jpg|.png|.mp3|.wav|.json`), so nothing falls through to Apache's heuristics. `verify_deploy.mjs` asserts both on a live URL and
  skips them (with a note) on `localhost` / `127.0.0.1`, where `vite preview` does not run `.htaccess`.

**Validators (C).** `levelValidator.ts` / `reachValidator.ts` no longer build an `Ajv` in the browser.
`scripts/compile-validators.mjs` (`pnpm compile:validators`) turns `level.schema.json` /
`reach.schema.json` into self-contained `src/formats/*.validate.ts` with `ajv/dist/standalone` (a `// @ts-nocheck` body with a typed `SchemaValidateFunction` export — #535 retired the `.js` + `.d.ts` pair and `allowJs`);
`ajv` is a devDependency, and `ajv`, `ajv-formats`, `fast-uri` are gone from `pnpm why -P`. The generated
code is trimmed of what no caller reads (`verbose`, `schemaPath`, annotation text; the `value` of an error is
recovered from `instancePath` by `src/formats/valueAtPointer.ts`) and `validators.drift.test.ts` fails if a
checked-in file is stale or stops matching a verbose Ajv on the authored maps plus thousands of mutated documents.
`PersistenceSystem.ts` checks its own save shape with a hand-written guard that
`PersistenceSystem.guard.test.ts` cross-checks against `persistence.schema.json` on a mutation corpus.

The honest cost: the two validators (~185 kB minified) roughly replace Ajv + the schema JSON (~181 kB), so
the raw entry does not shrink — only the gzip does. They stay in the entry because `maps/registry.ts`
validates the eight bundled maps at import time and `ReachStreamer` imports `reachValidator`. Both
callers' maps are already validated by `pnpm test`; skipping or deferring that call at runtime is the
~237 kB-raw / ~22 kB-gzip follow-up that gets the entry toward its 700 kB target.

**Dev tools (C).** `DebugPanel` and `PhysicsPerfMonitor` are `React.lazy` chunks, fetched only for `?debug=1`
(the monitor also for `?cleanTest=1`, which `pnpm profile:physics` uses to read
`window.__watershed.physicsPerf`). `LevelEditor` and `WasmWaterForceTest` were already dynamic imports and are
absent from production builds. The vehicle tuner is **not** a dev tool — it is the boost / drift /
wall-riding physics, SimCore's `vehicle-tuner` (`systems/vehicle/vehicleTunerSimSystem.ts`, #577 A.2) — so it stays in the entry. `pnpm build:analyze` (`ANALYZE=1 vite build`) writes a
treemap and raw module graph to `build-analyze/` (git-ignored).

`three-stdlib` is no longer a direct dependency (the 8 `mergeBufferGeometries` imports now use three's
`BufferGeometryUtils.mergeGeometries`), but `@react-three/drei` still depends on
it, so ~17 kB of it remains inside `vendor-three`. `pnpm audit --prod` lists two moderate `fflate`
advisories through that path; `fflate` is tree-shaken to 0 bytes and no chunk contains `unzipSync`.

**Rapier, and why it is a build plugin.** *(Rewritten at #657 D.)* `@dimforge/rapier3d-deterministic` is
a wasm-bindgen *bundler* package: its entry does `import * as wasm from './rapier_wasm3d_bg.wasm'`, which
Vite does not load, and it has no `init()`. `rapierWasmPlugin` (`scripts/rapierWasmPlugin.ts`) rewrites that one entry
module to take its instance from `virtual:rapier-wasm`, whose `initRapierWasm()` streams the `.wasm` as a
hashed asset on the page and in workers, and reads it from disk under Node (vitest, `pnpm campaign`).
Nothing is base64 and nothing is patched in the engine's own glue. `src/physics/rapierModule.ts` is the one
module that names the package. `rapierBuild.test.ts` holds `RAPIER_BUILD`, which `SIM_FINGERPRINT` hashes, to the
version in `package.json`: a Rapier bump refuses old `.wsrun` records by name and re-records the baselines.

**What #657 did to the bundle** (raw bytes, same installed dependencies otherwise):

| | Before (`-compat` + `@react-three/rapier`) | After (`-deterministic`, no wrapper) |
|---|---|---|
| Boot JS (entry + `modulepreload`ed chunks) | 2,009,575 | **1,985,845** (−23,730) |
| `vendor-rapier` | 168,376 | 141,268 (−27,108) |
| entry | 677,758 | 683,245 (+5,487) |
| `vendor-three` | 1,163,441 | 1,161,332 (−2,109) |
| Rapier's `.wasm` | 1,569,397 | 1,601,253 (+31,856) |
| Rapier worker | 149,429 | 153,039 (+3,610) |
| sim worker | 70,835 | 80,614 (+9,779) |
| Verify river worker (lazy) | 523,143 | 562,342 (+39,199) |
| Total JS | 4,907,027 | 4,937,174 (+30,147) |
| Precache | 6,841,274 | 6,864,160 (+22,886) |

The wrapper leaves `vendor-rapier`. The entry carries what replaced it, `PhysicsStage` and
`LevelPhysicsWorld`. The sim worker builds the level plans; the Verify river worker (lazy, not
precached) now needs the placement builder, because a headless level includes every solid prop.

---

## 11. Entry and boot payload (follow-up to #485)

#485 left the entry at 1,166 kB against a 700 kB target. Raw sizes of a plain `pnpm exec vite build`:

| | Before | After |
|---|---|---|
| `index-*.js` (entry) | 1,174.7 kB | **698.3 kB** (target 700 kB, met) |
| Boot JS (entry + `modulepreload`ed chunks) | ~2,295 kB | **1,984.6 kB** |
| Total JS, every chunk | 3,542.0 kB | 3,552.6 kB (growth guard, no longer a target) |

**What left the entry, and what loads it**

| Chunk (raw) | Holds | Loaded by |
|---|---|---|
| `vendor-rapier` 167 kB | Rapier's JS glue (`@react-three/rapier` too, until #657) | static import, so `index.html` modulepreloads it next to the wasm; counted in boot JS |
| `GLTFLoader` 44 kB | glTF loader | first `ReachStreamer.preloadModel` (a manifest that lists models) |
| `KTX2Loader` 60 kB | KTX2 loader + zstddec + ktx-parse | `ktx2Textures.ts`; never fetched on a GPU with no compressed format (`rendererMayUseKtx2`) |
| `RaftVehicle` 23 kB | the raft, its controls and physics runtime | `vehicles/vehicleChunks.ts`; prefetched at idle in a runner session and at once for a raft-first map |
| `WgslSweSim` 22 kB | WGSL SWE stepper + `swe.wgsl` | `?swe=wgsl` on a native-WebGPU boot only |
| `extras` 42 kB | fauna, biome props, glacier / waterfall set pieces (`Environment/extras.ts`) | `Environment/lazyExtras.ts`, preloaded at idle once the app is up |
| `ReachManager` / `ReachStreamer` / `LevelLoader` 27 kB | the `?reachId=` and `?level=` map sources | mounted lazily by `InnerExperience` only for those URLs |
| `PauseMenu`, `SettingsPanel`, `RunResultsPanel`, debug overlays | UI that mounts on a user action or a flag | `lazyComponent`, preloaded at idle |

The pattern is `src/utils/lazyModule.ts` (a dynamic import with a synchronous `get()`) and
`src/utils/lazyComponent.ts` (`React.lazy` plus a `preload()` handle). Every lazy mount sits in its own
`<Suspense fallback={null}>` so a pending chunk never hides the rest of the scene. That is the one
behaviour change to know about: on a deep-linked boot straight into a run, the extras can appear a frame or two after the rest of
the segment. In the normal menu → START flow they are preloaded before the player gets there.

**Not done**

- **Per-biome decoration loading.** The biome-exclusive decorations are ~38 kB pre-minify in total, so they ride in
  `extras` with the fauna rather than adding a request per biome; nothing here depends on the biome transition.
- **Maps.** Done in #680: see below.
- **Total JS ≤ 3,500 kB.** Not reached and no longer the metric: each lazy split adds a few kB, and the remaining gap is
  ~53 kB of code that would have to be deleted. The gate now enforces **boot JS** (`bootJsMaxBytes`) and keeps the all-chunks
  number as a growth guard (`totalJsMaxBytes`). The gate computes boot JS from the `modulepreload` list in `index.html`, which is
  Vite's static-import closure of the entry.

`pnpm build:analyze` plus a dominator walk of `build-analyze/stats.json` is how to find the next candidate: the
remaining weight is the scene itself (`TrackManager` → `TrackSegment` ≈ 390 kB pre-minify, water ≈ 90 kB), which the first frame needs.

**The bundled levels (#680).** The six maps' level JSON is one chunk (`maps/levels.ts`, 39 kB), read through
`maps/levelStore.ts`; `maps/registry.ts` keeps what the menu needs and answers `levelData` from the store.
`index.tsx` asks for the chunk at boot, App's `bootReady` waits for it (so no run starts without it), the sim tick
skips the menu frames before it, and a menu chunk that reads levels loads with `withLevels`. Node entries and the
Workshop import `maps/levelsSync.ts`. To check a new menu-time reader, hold `assets/levels-*.js` back in a browser
(Playwright `page.route`) and watch the console.

| | Entry | Boot JS | Total JS | Precache |
|---|---|---|---|---|
| Build after #680 | 661,993 | 1,964,633 | 5,766,278 | 7,029,126 |
| Ceiling | 693,000 | 1,995,000 | 5,790,000 | 7,050,000 |
| Room | 31,007 | 30,367 | 23,722 | 20,874 |

Boot JS does not count the level chunk (it is not modulepreloaded), though a run waits for it.

---

## 12. Delivery rehearsal after #615 (2026-12-10, `0036487`)

Fresh clone, `pnpm install --frozen-lockfile`, emcc 4.0.23 from `scripts/emsdk-pinned.sh`, Chrome 146 on SwiftShader.

**Verdict: NO-GO for a release until someone has run this build on a GPU.** The build is sound. The caveat that matters
the other way: the live directory URL is blank today, so almost any current build is better than what is served.

### Gates

| Gate | Result |
|---|---|
| `typecheck`, `typecheck:test`, `typecheck:native`, `lint --max-warnings 0`, `check:assets`, docs paths, version table | pass |
| `pnpm test` | 2719 passed, 38 skipped |
| `pnpm build:full` | pass; tree stays clean (WASM pair and stamp reproduce) |
| `board.mjs --check` | **fail**: #617–#622 were filed after the last regeneration |
| `test:a11y` | pass; 3 screens skipped |
| `test:replay-smoke`, default and `material=glsl` | pass; identical splits and SWE checksums |
| `test:visual-smoke` | pass, but compared **5 of 16** shots; 11 skipped |
| `test:offline-smoke` | **fail**, 3 of 3 runs (passes in CI, see below) |
| `test:post-parity` | **fail**, same numbers as CI |

### Budgets (nothing raised)

| Budget | Bytes | Ceiling | Margin |
|---|---|---|---|
| entry | 800,149 | 801,000 | 851 |
| boot JS | 2,139,330 | 2,140,000 | 670 |
| total JS | 4,104,061 | 4,105,000 | 939 |
| precache | 6,325,365 | 6,326,000 | 635 |

`--chunks` passes: no node-stack markers in entry, `vendor-rapier` or `vendor-three`. All 98 precache entries exist in
`build/`; the WASM stamp matches and 49 of 49 unhashed passengers equal `public/`.

**Stale:** boot JS counts only entry + `modulepreload`. Since #609 the default node renderer also imports
`three.webgpu` (673 kB) and the node post pipeline before the first frame, so the number no longer measures a default boot.
The CI perf trace also records no `post:*` spans any more, though its baseline has them.

### Offline shell

- A run needs the five KTX2 rock textures, which are not precached. They are cached by the first-visit warm-up, which
  depends on timing: locally they were missing in all three smoke runs, and present in two unhurried probes.
- With them missing, offline boot ends on **Application Error** (`TypeError: Failed to fetch`). There is no fallback.
- The smoke's `offline: run started` is not evidence: it waits for `window.__watershedScreenshot`, which exists as soon
  as the scene mounts. CI's `03_offline_run.png` for `0036487` is the start menu. Only the failed-request check caught
  this. Both fixes (the harness, the texture fallback) are outside this change.
  **Update (#639 C.2):** the harness is fixed. The scene mounting is only half the cause: the click was swallowed by a
  START button that re-disables itself while the world's assets load. The smoke now needs the menu gone and a live run, and
  a run that does not come up fails; see [`OFFLINE.md`](./OFFLINE.md), "Why the offline smoke used to pass with the menu up".

### CI on `0036487`: red, both older than #615

- **GLSL vs TSL parity:** with god rays on, the GLSL frame is almost black (luma 0.0092, node 0.4681). God rays are on
  at Medium and High, and GLSL is the fallback path. Not checked on a GPU.
- **Perf trace:** every gated span passes; the live raft phase times out after 120 s.

### Needs a GPU

The 11 skipped visual shots and their contrast gates, the 3 skipped a11y screens, god rays under `?material=glsl`,
WebGPU auto and reversed-Z on real hardware, frame rate, and the perf trace's live raft phase.

### Live site (not deployed to)

`https://test.1ink.us/watershed/` still serves build `6dae9a5` (stamped 2026-09-26): 729 bytes of UTF-8 labelled
`charset=utf-16`, so a browser loads no scripts. `pnpm verify:deploy --skip-zip` fails 23 checks.

- `build.yml` has **no deploy job**. Deploying is manual: `python3 build_and_patch.py` with `DEPLOY_TOKEN`.
- Its upload step (`deploy.py`, bundle POST) has not published an `index.html` or `BUILD_ID` since 09-26. So the
  `.htaccess` charset / header fix and the service worker are not on the host (`sw.js` answers 302).
- `watershed_native.{js,wasm}` on the host are dated 10-01 and do not match that bundle. How they got there is not visible
  from outside.
- `deploy.py` says a token once committed to git history must be rotated. Rotation was not checked.

### Before GO

1. On a GPU machine, play the preview build once with default settings and once with `?material=glsl` at High.
2. Decide on the offline crash: fix the texture miss first, or accept it for this upload.
3. Run `python3 build_and_patch.py`, then `pnpm verify:deploy`.

---

## 13. ABI 20: the particle SoA retired (#656 B)

`particles.cpp` had no caller after the GPU particle fields (#595 A) but still shipped in every
`watershed_native.wasm`, and its five exports were required at bind. Pinned emcc 4.0.23; a rebuild
of the ABI 19 tree on the same toolchain first reproduced the committed pair byte for byte.

| File | ABI 19 | ABI 20 | Delta |
|---|---:|---:|---:|
| `public/watershed_native.wasm` | 40,210 B | 37,075 B | −3,135 B |
| `public/watershed_native.js` | 3,123 B | 2,971 B | −152 B |

No kernel changed: `native_digest.h`, the SWE goldens and the river voice binary are as before.

---

## Appendix: reproducing this

```bash
pnpm install --frozen-lockfile
pnpm build
node scripts/check-build-manifest.mjs --manifest          # contract + manifest
node scripts/check-build-manifest.mjs --json /tmp/a.json  # machine-readable

# determinism check
cp -a build /tmp/runA && rm -rf build && pnpm build && cp -a build /tmp/runB
diff -qr /tmp/runA /tmp/runB     # expect: BUILD_ID, index.html, entry + 7 lazy chunks
```

Environment: Linux 6.18.44, Node 22.22.2, pnpm 10.33.0, tree at `736c0e0`, no `emcc` on `PATH`.
