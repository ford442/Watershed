# Deploy Pipeline Provenance Audit (2026-09-09)

**Correction 2026-09-16:** §5(a)(4) below originally theorized a re-encode of `index.html`.
That theory is withdrawn. `/watershed/` and `/watershed/index.html` are two different files;
see the rewritten §5(a)(4).

**Addendum 2026-10-07 (#461):** the 2026-09-26 shadow clone is what made the `charset=utf-16`
label lethal. The old shadow was UTF-16LE *with a BOM*, so its label was right; `deploy.py` cloned
BOM-less UTF-8 onto it and left the label, and Chrome (BOM, then `Content-Type`, then `<meta>`) read
the bytes as UTF-16LE and loaded zero scripts. The old `decodeHtml` sniffed only the BOM, so it could
pass while the page was blank. Fixed in the pipeline: `verify:deploy` decodes in browser order and
fetches both URLs, `deploy.py` clones UTF-8 **with a BOM** (correct under any label), and
`public/.htaccess` pins `DirectoryIndex index.html` and a UTF-8 charset. The vhost's
`Cross-Origin-Embedder-Policy` / `Cross-Origin-Opener-Policy` headers are out of band (not in this
repo); `public/.htaccess` only unsets them for this directory — the web build is single-threaded
and must not require COOP/COEP.

## Owner runbook (the one run that needs `DEPLOY_TOKEN`)

```bash
export DEPLOY_TOKEN="<token from the VPS env>"        # only steps 1, 3 and 5 use it
python3 deploy.py --list-remote                        # 1. note the 1438-byte root HTML: the DirectoryIndex shadow
pnpm deploy:rehearse                                   # 2. build, budget, local verify:deploy, deploy.py --dry-run --offline (no token, localhost only)
python3 build_and_patch.py                             # 3. build:full + upload; the zip is written hashed assets -> wasm pair -> the rest -> index.html -> BUILD_ID
pnpm verify:deploy                                     # 4. against the LIVE directory URL; must print "VERDICT: LIVE" (this is the first check of .htaccess, charset and cache headers)
python3 deploy.py --prune-orphans --dry-run            # 5. lists remote files build/ lacks; deletes nothing (`--yes` is refused: no delete endpoint is known)
```

Stop at the first non-zero exit; a failed rehearsal (2) means do not run 3. Limits: the rehearsal's local server does
not run `public/.htaccess`, so only step 4 proves the vhost; and the server's extraction order of the zip is not
verified from here, so "index.html last" is the order the bundle is written in, not a measured server behaviour.

---

## Deploying from CI (#639 D)

`.github/workflows/deploy.yml` runs the runbook above from GitHub. It is dispatched by hand only (Actions, Deploy,
Run workflow) and only from `main`: there is no push, pull request, schedule or tag trigger. It runs the existing
scripts (`pnpm build:full`, `deploy.py`, `pnpm verify:deploy`) and adds the refusals around them.

| Job | Secrets | What it does |
|-----|---------|--------------|
| `guard` | none | Fails unless the ref is `main`; to publish, the `confirm` input is the word `deploy`, and the **Build workflow's push run for this exact commit has finished green** (still running, absent or red is a no). A dry run skips the last two. |
| `build` | none | `pnpm build:full` with the emcc pinned in `emscripten/EMCC_VERSION`, then the same `git diff --exit-code` on the WASM pair and stamps as `build-with-emscripten`, so what ships is the pair Build verified. Uploads `build/` as the run's `build` artifact. A dry run also runs `deploy.py --dry-run --offline`: the exact upload list and order, no network. |
| `deploy` | `DEPLOY_TOKEN`, in the one step that runs `deploy.py` | Only for a real run. Environment `production`. `deploy.py`, then `pnpm verify:deploy`, which must print exactly `VERDICT: LIVE` (`LIVE (render check skipped)` also exits 0, and is refused here). |

A second dispatch waits for the first (`concurrency: deploy-live`, never cancelling an upload half way); GitHub keeps only
one waiting run, so a third replaces the second.

### One-time setup (the owner; nothing here is in the repository)

1. **Rotate the token first.** `deploy.py` says a token was once committed to this repository and is in git history, so it
   "MUST be treated as compromised". Rotating it on the VPS and scrubbing history are owner actions and **have not been
   confirmed**. Do not store the old token as the secret.
2. Settings, Environments, New environment: `production`. Add yourself under **Required reviewers** (the approval prompt
   shows the commit), and under **Deployment branches** pick *Selected branches* and allow `main`.
3. In that environment, Environment secrets, add `DEPLOY_TOKEN` (the new token). An environment secret is readable only by
   an approved `deploy` job; a repository secret would be readable by any job that asks for it.
4. Optional: require the Build checks on `main` in branch protection. The guard already refuses a commit whose Build run is
   not green, so this only moves the refusal earlier.
5. Optional: a repository **variable** `VITE_LEAGUE_URL` (not a secret: it is in the bundle) builds the site with the Ghost
   League and makes `pnpm verify:deploy` ask the service's `/healthz` as the page would. The service is deployed apart from
   the site, and before it on a sim change ([`LEAGUE_SERVICE.md`](./LEAGUE_SERVICE.md), *Turning it on*).

### First use, and each time

1. Run workflow from `main` with **dry run ticked** (the default). Read the `build` job's upload list; a dry run never
   reads a secret and never needs approval.
2. Run workflow again with dry run **unticked** and `deploy` typed. Approve the `production` deployment when asked.
3. The run is a success only when `verify:deploy` printed `VERDICT: LIVE`. Any other end is a failure with an error
   annotation naming the step.

| It stops with | Meaning |
|---------------|---------|
| Not main / Not confirmed | The dispatch was refused before anything ran. |
| No Build run / Build still running / Build not green | `main` at this commit has not passed CI. Wait or fix `main`; nothing was built. |
| The WASM `git diff` step | The committed pair is not what the pinned emcc builds. Run `pnpm build:wasm`, commit the pair and its stamps. |
| No DEPLOY_TOKEN | The secret is missing or empty in `production`. Nothing was sent. |
| `deploy.py` non-zero | The upload failed. The bundle is written hashed assets, WASM pair, the rest, `index.html`, `BUILD_ID`, so a partial upload does not leave an `index.html` naming files that are not there; confirm with `python3 deploy.py --list-remote`. |
| Not LIVE | The upload ran and verification did not pass. Run `pnpm verify:deploy` locally for the failing check before dispatching again. |

Not covered: the GitHub runner renders on SwiftShader, so a LIVE verdict does not satisfy #626's "rendered on a hardware
GPU"; that stays a check by someone with one. The workflow does not prune remote orphans (`deploy.py --prune-orphans` is
list-only) and does not rotate or scrub anything.

---

Read-only, full round-trip audit of `pnpm build` → `deploy.py` → `https://test.1ink.us/watershed/`.
No credential was requested, printed, or committed; `DEPLOY_TOKEN` was unset for the whole audit
and every finding that depends on it says so explicitly. `deploy.py`, `build_and_patch.py`, and
`verification/` were read but not modified, per the task's scope lock.

---

## 1. Local build truth

`pnpm install` (3.8s, clean) then `pnpm build` (`npm run build:wasm && vite build`):

- **`build:wasm` skipped, as expected.** `emcc`/`emcmake` is not on `PATH` in this environment.
  `emscripten/build.sh:56-64` detects this (`command -v emcmake`), prints
  `[build:wasm] Emscripten not found — skipping WASM compile...`, and exits **0** — a graceful
  skip, not a failure. This means `public/watershed_native.{js,wasm}` were **not regenerated**;
  the build re-used the two files already committed to the repo (`public/watershed_native.js`,
  27029 bytes; `public/watershed_native.wasm`, 33840 bytes). `WATERSHED_REQUIRE_WASM=1` would have
  turned this into a hard failure (`build.sh:58-60`); it wasn't set, and CI apparently doesn't set
  it for this build either, since a 26999/33817-byte pair is what's actually live (see §3).
- **`vite build` succeeded**, 1074 modules, 11.0s, no errors. Two pre-existing informational
  warnings (dynamic-vs-static import of `three.webgpu.js` and `VfxNodeMaterials.ts`, and a
  >500 kB chunk-size notice) — unrelated to deploy provenance, not investigated further.

**Full manifest of `build/`** — 52 files, sha256 for every one:

| Category | Count | Notes |
|---|---|---|
| Content-hashed by Vite (`build/assets/*-[8-char-hash].{js,css}`) | 15 | `index-*.js`, `vendor-three-*.js`, `vendor-rapier-*.js`, `vendor-post-*.js`, `rapier.worker-*.js`, `*NodeMaterial-*.js`/`WeatherNodeMaterial-*.js`, `index-*.css`. Hash is always exactly 8 base64url chars (Rollup default) — confirmed on every file in this build and on every file the live site currently serves. |
| Unhashed, generated by Vite each build | 1 | `build/index.html` — 718 bytes UTF-8, references the 5 hashed entry files by exact name. |
| Unhashed passengers, copied verbatim from `public/` | 36 | 6 `Rock031_*` textures, `collision.wav`, `levels/*.json`+`README.md` (4), `rapier.wasm`, `shaders/heightmap_flow.wgsl`, `sounds/*.mp3` (23), `watershed_native.js`, `watershed_native.wasm`. None of these have a content hash in their filename — their identity on disk never changes across builds even when their bytes do. |

Full path/size/sha256 table saved at
`/tmp/claude-0/-home-user-Watershed/6e0cc4e2-ccc9-5252-b320-ef95064c1ca1/scratchpad/build_manifest.tsv`
(not committed — scratch artifact). Total `build/` size: 15 MB, 52 files.

---

## 2. Packaging truth

`python3 deploy.py --dry-run`, run with `DEPLOY_TOKEN` unset (as required — never exported it):

```
Checking remote file sizes...
  ! sizes HTTP 403; uploading all files
  + <all 52 files>
Archive size: 8998.8 KB
Dry run: ... Stopping before network upload.
```

**Finding: in this run, the dry-run manifest is identical to the build manifest — trivially, and
for a reason worth stating plainly.** `fetch_remote_sizes()` (`deploy.py:51-71`) sends
`X-Deploy-Token` only `if token:` (line 57-58); with no token set it still makes the GET, gets back
**HTTP 403**, hits the `except`-free `if response.status_code == 200` branch's `else`
(`deploy.py:68`), prints `! sizes HTTP 403; uploading all files`, and returns `{}`. An empty
`skip_sizes` dict means `build_zip()`'s `(skip_sizes or {}).get(rel_s) == local_size` (line 88) is
never true, so every file is written to the zip. **The dry-run's fidelity to the real
(authenticated) upload behavior depends on whether the sizes endpoint is reachable and authorized
at the moment `--dry-run` is invoked** — an unauthenticated or network-failing dry run always
reports "upload everything" and tells you nothing about what the size-skip would actually skip.
That is a gap in the tool, not a bug in this run.

**Reading `build_zip()` (`deploy.py:74-93`) and `fetch_remote_sizes()` (`deploy.py:51-71`)
line-by-line, the skip mechanism is:**
- Keyed on **remote byte-size equality only** — no hash, no mtime, no ETag comparison
  (`deploy.py:88`: `if (skip_sizes or {}).get(rel_s) == local_size`).
- **Never deletes** anything remote — `build_zip` only ever adds files to the outgoing zip; there
  is no code path anywhere in `deploy.py` that removes a remote path. Confirmed by reading the
  whole file (206 lines): the only remote-affecting calls are the one `GET .../sizes` and the one
  `POST .../bundle`.
- The upload itself is **not atomic in a way this script can see**: `deploy_bundle()` sends the
  whole zip as one POST (`deploy.py:138-144`), but the server-side extraction is a separate system
  (`storage.noahcohn.com`, not in this repo) whose own docstring says it "pushes all files over one
  persistent SFTP connection" — i.e., many small remote writes behind one HTTP response, not one
  transaction. This script has no way to observe or protect against that push dying partway; see
  §5(a) item 2.

**Which classes of file can be skipped incorrectly (with a valid token this time)?** Since I can't
get a 200 from the sizes endpoint without `DEPLOY_TOKEN`, I reconstructed the equivalent
comparison directly: I fetched live byte sizes for every path in the local build manifest (§3) and
diffed them against local sizes. This is a size-for-size stand-in for what `fetch_remote_sizes()`
+ `build_zip()`'s skip check would do with a working token, and it reproduces the mechanism exactly
because the skip predicate is *only* `local_size == remote_size`:

| Path class | Local vs. live size | Would size-skip? |
|---|---|---|
| All 15 hashed `assets/*` files | Live path 404s (hash differs every build unless content is byte-identical) | **No** — a changed hash is a new remote path, `skip_sizes.get()` returns `None`, never equal, always uploads. This part of the mechanism is actually safe by construction. |
| `index.html` | Local 718 B; live serves 1438 B (UTF-16, see §3) but that's the *post-storage* size, not necessarily what the sizes API reports pre-conversion | **Unknown / can't measure** — the sizes API lives on the VPS, out of this repo's scope, and is unreachable without a token. But see §5(a) item 1: the file's *byte length is highly likely to be size-invariant across builds* because the only thing that changes in it is a fixed 8-char hash substring per reference, so any given local build has a real chance of coincidentally matching whatever length the remote already reports, independent of whether the hashes inside actually changed. |
| `watershed_native.js` | Local 27029 B; live 26999 B | **No** — sizes differ by 30 bytes, would upload |
| `watershed_native.wasm` | Local 33840 B; live 33817 B | **No** — sizes differ by 23 bytes, would upload |
| 6 `Rock031_*` textures, `collision.wav`, 4 `levels/*`, `rapier.wasm`, `shaders/heightmap_flow.wgsl`, 23 `sounds/*.mp3` (36 files total) | All byte-identical, local == live | **Yes** — all 36 would be skipped, correctly (their content hasn't changed) |

So: **the only files whose skip-by-size check is a real correctness risk are the unhashed ones
whose content changes but whose byte length doesn't move enough to differ from whatever's already
remote — and `index.html` is the one file in that class that also determines which hashed bundle
the browser loads.** §4 and §5(a) show this isn't hypothetical; it already happened once, and its
evidence is still sitting on the server.

---

## 3. Live truth

Fetched `https://test.1ink.us/watershed/` and every asset it (or the wasm loader) references. Bytes
and headers only — the page was never executed.

```
GET /watershed/  → 200, content-length: 1438, content-type: text/html; charset=utf-16,
                    last-modified: Fri, 14 Aug 2026 12:21:30 GMT, server: Apache
```

Downloaded and decoded (UTF-16LE, BOM `ff fe` confirmed via `file` + `iconv`) — **1438 bytes for
what is a 718-byte UTF-8 document**, i.e. exactly ~2x + BOM, consistent with a straight UTF-16
re-encode of the same content, not a different document. Decoded body references:

```html
<script type="module" crossorigin src="./assets/index-8Gl23hpQ.js"></script>
<link rel="modulepreload" crossorigin href="./assets/vendor-three-DG0wkH3Q.js">
<link rel="modulepreload" crossorigin href="./assets/vendor-rapier-DW2HfIcf.js">
<link rel="modulepreload" crossorigin href="./assets/vendor-post-BAqfnivm.js">
<link rel="stylesheet" crossorigin href="./assets/index-oyc_X4uC.css">
```

Headers for those 5 files, plus `watershed_native.js`/`.wasm` (loaded dynamically, not referenced
by `index.html`) and `rapier.wasm`:

| File | Live size | Live last-modified |
|---|---|---|
| `index.html` | 1438 (UTF-16) | **Fri, 14 Aug 2026 12:21:30** |
| `assets/index-8Gl23hpQ.js` | 887468 | Fri, 14 Aug 2026 12:21:49 |
| `assets/vendor-three-DG0wkH3Q.js` | 1074543 | Fri, 14 Aug 2026 12:21:57 |
| `assets/vendor-rapier-DW2HfIcf.js` | 2237128 | Fri, 14 Aug 2026 12:21:56 |
| `assets/vendor-post-BAqfnivm.js` | 700 | Fri, 14 Aug 2026 12:21:54 |
| `assets/index-oyc_X4uC.css` | 25098 | Fri, 14 Aug 2026 12:21:50 |
| `rapier.wasm` | 1569588 | Fri, 14 Aug 2026 12:22:03 |
| `watershed_native.js` | 26999 | **Fri, 14 Aug 2026 12:22:28** ← wait, see below |
| `watershed_native.wasm` | 33817 | **Mon, 31 Aug 2026 01:27:12** |

(`watershed_native.js`'s live `last-modified` is Fri 14 Aug — it did **not** move on the Aug‑31
event; only the `.wasm` half of that pair did. That asymmetry is itself evidence, see §5(a)
item 2.)

This reproduces the user-supplied headline exactly: **everything is 2026-08-14 except
`watershed_native.wasm`, which is 2026-08-31.**

### Directory-listing sweep (Apache `Options +Indexes` is on for subdirectories without their own
`index.html`) — this surfaced far more than the headline:

- **`assets/` has 184 files, not 5.** Only the 5 referenced above are reachable from the live page.
  **179 files are orphaned** — unreferenced by anything the live `index.html` points to — dating
  from **2026-02-06 12:21 to 2026-08-30 18:27**. Approximate total size of `assets/`: **278 MB**;
  orphaned portion alone: **~274 MB**, against an actual live app footprint of ~4.2 MB
  (the 5 referenced files). Individual orphaned `index-*.js` bundles run up to **5.7 MB** each —
  these are old monolithic (pre-manualChunks, or differently-chunked) builds.
- **`shaders/` has 5 files; the current source tree (and this session's fresh build) produces
  exactly 1** (`heightmap_flow.wgsl`, confirmed against `public/shaders/` and `build/shaders/`
  locally). The other 4 — `sky.wgsl`, `terrain.wgsl`, `tree.wgsl`, `water.wgsl`, all dated
  **2026-06-28** — are **true dead orphans**: nothing in the current codebase generates them
  anymore, and `deploy.py` has no delete path to remove them (§2).
- **`levels/` (4 files) and `sounds/` (23 files) have no orphans** — every listed file matches what
  the current build produces, by name, and all but `levels/README.md` are byte-identical to what
  this session's fresh build emits (`levels/README.md` alone carries a **31 Aug** mtime, size 471 —
  matching the local build's `levels/README.md` exactly; everything else in `levels/`/`sounds/` is
  14 Aug).
- **The smoking gun — one orphan in `assets/` is byte-identical to this session's brand-new build,
  right now, and it's from three weeks ago:** `assets/index-DpiTsYx-.css`, live size **28662**,
  last-modified **Mon, 31 Aug 2026 01:27:03** — same content-hash and, checked directly,
  **sha256-identical** to the `index-DpiTsYx-.css` this session's `pnpm build` just produced from
  current `HEAD`. It is **28662 − 25098 = 3564 bytes larger** than the CSS the live page actually
  serves, and diffing the two shows **~20+ new CSS rules** added since 14 Aug (`.action`,
  `.air-reward-popup`, `.confirm-*`, `.journey-complete-overlay`, `.crosshair`, `.game-hint`, etc.)
  and none removed (diff is 1 line removed / additions only, i.e. purely additive). **This is a
  measurement, not an inference**: on 2026-08-31, a deploy uploaded a CSS bundle matching today's
  `HEAD` — and the live `index.html` was never updated to reference it. The new CSS has been sitting
  on the server, completely unreachable by any live page, for 9 days as of this audit.

---

## 4. Three-way diff

| File | Build (this session, `HEAD`) | Dry-run (this run) | Live |
|---|---|---|---|
| `index.html` | 718 B, fresh hash refs | included (403 fallback — see §2) | **1438 B (UTF-16), Aug 14, points to Aug-14 hash refs** |
| `assets/index-*.js` (entry) | `index-CYsZuV4s.js`, 1769922 B | included | Aug‑14 `index-8Gl23hpQ.js` (887468 B) is what's *served*; **no build-identical entry JS is on the server at all** — the closest same-content candidate would need a diff of decompiled output, not attempted (out of scope: bundle content differs for real reasons — code has moved on since Aug 14) |
| `assets/index-*.css` | `index-DpiTsYx-.css`, 28662 B | included | **Byte-identical orphan present** (`index-DpiTsYx-.css`, Aug 31) but **not what's served** (Aug‑14 `index-oyc_X4uC.css`, 25098 B, is) |
| `assets/vendor-rapier-*.js` | `vendor-rapier-DW2HfIcf.js`, 2237128 B | included | **Byte-identical, same hash, same size, and it's the file actually served** — Rapier's vendored chunk hasn't changed since at least 14 Aug and is the one part of the bundle graph that's provably in sync |
| `watershed_native.js` | 27029 B | included (differs from remote → would really upload) | 26999 B, Aug 14 |
| `watershed_native.wasm` | 33840 B | included (differs from remote → would really upload) | 33817 B, **Aug 31** |
| 6 `Rock031_*`, `collision.wav`, `rapier.wasm`, `shaders/heightmap_flow.wgsl`, 23 `sounds/*.mp3` (31 files) | matches | included this run only because of the 403 fallback; a real authenticated run would **skip all 31, correctly** | byte-identical to build, Aug 14 |
| `levels/*.json` (3) | matches | same as above | byte-identical, Aug 14 |
| `levels/README.md` | matches | same as above | byte-identical, **Aug 31** |
| 179 files in `assets/`, 4 files in `shaders/` | **not in current build at all** | **not in the dry-run zip** (correctly — they're not local files, `build_zip` only ever walks `build_path`) | **present on the server, unreferenced, never deleted** |

**What this implies about "when was each thing last shipped":**
- The **JS entry bundle and its two accompanying vendor chunks that actually load** (`three`,
  `postprocessing`) are frozen at **14 Aug** — three weeks (as of the Aug-31 event) to 26 days
  (as of today, 9 Sep) of drift from `HEAD`.
- **CSS was rebuilt and uploaded on 31 Aug** (proven byte-identical to `HEAD`'s CSS) but the pointer
  to it (`index.html`) was never updated, so the 31-Aug CSS has never once been served to a real
  browser.
- **`watershed_native.wasm` was rebuilt and uploaded on 31 Aug**, in place (unhashed filename, no
  orphan created) — but **`watershed_native.js`, its glue/ABI partner, was not** (still 14-Aug
  bytes). Whatever changed in the wasm binary between 14 and 31 Aug is being driven by 14-Aug-era
  JS glue that has never seen it. This is the `#402`/ABI-mismatch condition the project's own
  `weekly_plan.md` already flagged; this audit independently reproduces it byte-for-byte rather
  than taking that entry's word for it.
- `dry-run`'s manifest matches the build manifest **only because this run had no valid token**
  (§2). It is not evidence that a real deploy would upload everything — the size-based
  reconstruction in §2 shows a real run would skip 34 of 52 files (36 unhashed passengers, minus
  the 2 wasm-pair files that do differ) and upload the 15 hashed `assets/*` files plus the 2 wasm
  files unconditionally.

---

## 5. Findings

### (a) Every way this pipeline can serve an incoherent build, ranked by likelihood

1. **Highest likelihood, already observed in the wild: an unhashed file's byte length
   coincidentally matches what's already remote, so a real content change is silently skipped.**
   Code path: `deploy.py:88` (`if (skip_sizes or {}).get(rel_s) == local_size: ... continue`) —
   size equality is the *entire* correctness check, for *every* unhashed file, forever. `index.html`
   is uniquely dangerous in this class because (i) it is unhashed, so it's subject to this check at
   all (unlike everything in `assets/`), and (ii) its only variable content — five 8-character
   Rollup hashes embedded in fixed-width `src=`/`href=` attributes — means its total byte count is
   very likely to stay constant across builds even when the hashes (and thus which bundle the
   browser loads) change completely. §3's `index-DpiTsYx-.css` orphan is measured, direct evidence
   that *some* class of file got a fresh upload on 31 Aug while `index.html` did not; that
   `index.html`'s byte-length-is-usually-invariant property is the mechanism that explains it is
   inference (I can't reach the VPS-side sizes endpoint without the token to confirm what it
   reported that day), but it is the only mechanism in this file that fits every observed fact:
   new-hash CSS/JS landed (size differed from remote → not skipped), `watershed_native.{js,wasm}`
   partially landed (size differed enough for the `.wasm` half only → not skipped for wasm, skipped
   or not-attempted for js — see finding 2), and `index.html` alone stayed byte-for-byte the old
   version.
2. **Second: the same "unhashed file, size-only check" hole, applied to `watershed_native.js` vs.
   `.wasm` as a pair, silently splits a two-file atomic unit.** Same code path
   (`deploy.py:74-93`). The glue (`.js`) and binary (`.wasm`) must come from the exact same `emcc`
   invocation — `emscripten/build.sh:66-67` says so explicitly ("Mixing 3.1.x glue with 6.x wasm...
   throws at `__embind_register_value_object_field`"). Nothing in `deploy.py` treats them as a
   pair; each is size-checked independently. On 31 Aug the `.wasm` half's byte size moved enough to
   upload; the `.js` half's did not (26999 stayed 26999, live-confirmed) — whether because its size
   genuinely didn't change, or changed by a coincidentally-matching amount, either way the two are
   now provably out of sync in production (§4). This is a structural property of the size-check
   design, not a one-off mistake: any future deploy that changes one half of the pair by a byte
   count that happens to equal the current remote size (or that changes only one half at all) will
   reproduce it.
3. **Third, lower confidence (inference, not measured): the server-side push is not a single
   transaction.** `deploy.py`'s own module docstring (lines 12-14) describes the far side as
   pushing files "over one persistent SFTP connection" — i.e., the atomicity guarantee, if any,
   lives entirely in a service outside this repo that I have no visibility into. If that push can
   die partway (network blip, disk-full on the VPS, request timeout on a multi-MB bundle), the zip
   is applied file-by-file rather than as a unit, and a partial application is indistinguishable
   from the front-end's perspective — `deploy_bundle()` only checks the HTTP response's top-level
   `failed` list (`deploy.py:151-156`), not a per-file confirmation against what was actually
   asked for. I found no direct evidence this happened for the 31-Aug event specifically (finding 1
   fully explains it without needing this), but the code has no defense against it either way, so
   it stays on the list as a live risk for any future deploy, ranked below the two above because
   there's no measured instance of it.
4. **Withdrawn (2026-09-16). There is no re-encoder.** This item originally claimed that
   something between `vite build` and Apache transcoded `index.html` to UTF-16LE. That is
   false. Re-verified with `curl -I` on 2026-09-16:

   | URL | last-modified | content-length | etag | content-type |
   |---|---|---|---|---|
   | `https://test.1ink.us/watershed/` | Fri, 14 Aug 2026 **12:21:30** | **1438** | `"59e-65900dc4a04cd"` | `text/html; charset=utf-16` |
   | `https://test.1ink.us/watershed/index.html` | Fri, 14 Aug 2026 **12:21:58** | **718** | `"2ce-65900ddf3c889"` | `text/html` |

   Two `last-modified` values prove two files on disk. One file cannot have two mtimes, and an
   Apache output filter does not rewrite `Last-Modified`. The bodies are semantically identical
   HTML (same `<title>WATERSHED</title>`, same five 08-14 asset hashes) — one stored UTF-8, one
   stored UTF-16LE with a `ff fe` BOM. Apache `DirectoryIndex` resolves the **directory URL** to
   the UTF-16 file. `deploy.py` writes only `index.html`. A perfect upload therefore changes
   nothing a browser at `/watershed/` sees: it keeps loading the 1438-byte shadow, which names
   `assets/index-8Gl23hpQ.js`, and because the upload never deletes remote files that August
   bundle still returns 200.

   This is **Mechanism 1** and it outranks the size-skip (Mechanism 2, findings 1–2). Guessed
   DirectoryIndex names (`index.htm`, `default.htm`, `default.html`, `Index.html`) all 404; the
   shadow's on-disk name is the 1438-byte root HTML file in `GET /api/deploy/watershed/sizes`
   (`python3 deploy.py --list-remote`). `verification/verify_deploy.mjs` fetches the directory
   URL, not `index.html`. Nothing re-encodes anything.
5. **Fifth, lowest severity: the dry run itself doesn't mean what it looks like it means without a
   working token.** (§2.) Not a way to *serve* an incoherent build, but a way to be falsely
   reassured about one before deploying — a `--dry-run` in an environment where the sizes endpoint
   is unreachable reports "upload everything," which looks like a conservative worst-case but
   actually tells you nothing about which files a *real* run would (or wouldn't) skip.

### (b) What is currently orphaned on the server (measured)

- **179 files in `/watershed/assets/`, ~274 MB, dated 2026-02-06 through 2026-08-30.** Every
  content-hashed bundle ever uploaded and never superseded by the exact same filename is still
  there; nothing in `deploy.py` deletes. Includes at least one bundle (`index-DpiTsYx-.css`) that
  is `HEAD`'s current output, uploaded 9 days ago, and never linked to.
- **4 files in `/watershed/shaders/`** (`sky.wgsl`, `terrain.wgsl`, `tree.wgsl`, `water.wgsl`,
  all dated 2026-06-28) that the current codebase no longer generates at all — confirmed against
  both `public/shaders/` and this session's `build/shaders/` (both contain only
  `heightmap_flow.wgsl`). These are dead weight from a shader-architecture change with no
  corresponding cleanup.
- **`levels/`, `sounds/`, and the 6 `Rock031_*` root textures have no orphans** — every file present
  matches something the current build still produces.

### (c) The minimum change that would make "which commit is live?" answerable in one command

Given everything above, the smallest change that actually closes the gap is **not** a bigger
rewrite of the upload mechanism — it's making the one file that already determines the whole
bundle's identity (`index.html`) *provably* carry a build identity, and then giving whoever is
asking a single thing to fetch and compare:

1. Add one `vite.config.ts` `define` (e.g. `__BUILD_ID__`, a short git SHA or content hash of the
   full manifest) and stamp it into `index.html` as an HTML comment or a `<meta>` tag — since it's
   part of the templated HTML content, it participates in the existing byte-length-changes-on-real-
   change property that already protects every other Vite-hashed file, which *also* incidentally
   fixes finding (a)(1): a build-id `<meta>` tag whose value changes every build means `index.html`
   can no longer coincidentally match a stale remote byte count.
2. Serve that same identifier at one fixed, unhashed, well-known path (e.g. `/watershed/BUILD_ID`
   or a `X-Build-Id` response header on `index.html` if the VPS-side server can be configured to add
   one) so "what's live" is `curl https://test.1ink.us/watershed/BUILD_ID` — one command, no page
   execution, no directory-listing archaeology like this audit had to do.
3. That alone would have made every finding in this report visible from a single `diff` between
   `git rev-parse HEAD` and that one fetched value, instead of a 52-file manifest, a directory-listing
   sweep, and a byte-for-byte CSS comparison.

This is a recommendation, not a patch — no code was changed as part of this audit, per the task's
scope lock on `deploy.py`, `build_and_patch.py`, and `verification/`.

---

## Rehearsal 2026-11-11

Run 2026-11-13 on `372cf05` (main after #560/#554). No `DEPLOY_TOKEN` was set, asked for or printed. Live site not contacted.

- **Sizes:** `build/` 15.6 MB, 122 files (75 hashed, 47 unhashed); zip 11,140 KB; `index.html` 1,251 B (UTF-8); entry 757 kB, boot JS 2,096 kB, total JS 3,970 kB; unique wasm 2,135 kB.
- **Committed pair ships:** `public/` and `build/` `watershed_native.{js,wasm}` are sha256-identical (js `61886991…f093`, wasm `02de0f1a…2c06`); sha256(glue‖wasm)[:16] = `1e884f8a06b365f5` = `WASM_ARTIFACT_STAMP`; wasm[:16] = `02de0f1a8c20811e` = `WASM_BINARY_SHA`. PASS.
- **Preload:** `build/index.html` preloads `./watershed_native.wasm?v=1e884f8a06b365f5` and `./assets/rapier_wasm3d_bg-Dl0GQskJ.wasm`; `resolvePublicAsset()` + `withArtifactStamp()` (wasmLoader.ts:164, 397) build the same stamped URL, and the entry declares the stamp (checked by `verify_deploy`). PASS.
- **One copy of each wasm** (`check-build-manifest.mjs --budget`): `basis_transcoder-VXdx5NbI` 527 kB, `rapier_wasm3d_bg-Dl0GQskJ` 1,569 kB, `watershed_native` 38 kB; 45/45 passengers byte-identical to `public/`. PASS.
- **`pnpm build:wasm` (emcc 4.0.23 via `scripts/emsdk-pinned.sh`):** reproduces the committed js, wasm and stamp byte for byte; `git status` clean afterwards. PASS. Nothing rebuilt was committed.
- **`pnpm deploy:rehearse`:** build, manifest, local `verify:deploy` (`VERDICT: LIVE`, headless render), `deploy.py --dry-run --offline` (122 files; wasm pair before `index.html`, then `BUILD_ID` last) all exit 0. PASS.
- **`public/.htaccess` (read-and-reason; the local server does not run it):**
  - immutable: l.61-62 `-[A-Za-z0-9_-]{8}\.(js|css|wasm)$` matches all 75 `build/assets/*` names (checked by script, 0 misses); l.70-71 `<If>` makes `watershed_native.{js,wasm}?v=<16 hex>` immutable (the preload href matches; it is merged after `<FilesMatch>`, l.48).
  - no-cache: l.64-65 `^(index\.html|BUILD_ID|watershed_native\..*)$`; none of these match the immutable regex. Bare `watershed_native.*` stays no-cache.
  - charset: l.22-23 `AddDefaultCharset UTF-8` + `AddCharset UTF-8 .html .js .wasm`; l.17 `DirectoryIndex index.html`. UTF-8 is declared; `.css` relies on `AddDefaultCharset` (text/plain, text/html) or the document charset. The wasm is read as bytes, so its label does not matter.
  - **Unproven until live:** `<If>` ordering and `AllowOverride` (a forbidden class means HTTP 500 for the directory). Only runbook step 4 (`pnpm verify:deploy` on the live URL) proves them.
- **Not proven here:** the server's zip extraction order; `--prune-orphans` (needs the token).

**GO** for the owner runbook: steps 1–5 may run in order. No failing step. If step 4 is not `VERDICT: LIVE`, delete the remote `.htaccess` (its documented rollback) and re-run step 4.
