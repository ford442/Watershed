/**
 * precache-plan.mjs — what the service worker precaches (#597 E.2), for vite.config.ts.
 *
 * The precache is what "ready to play offline" promises, so it is the game a default
 * player can reach, not only its boot:
 *   - index.html, the web manifest (vite-plugin-pwa adds it itself) and the page icon
 *     (icons/icon-192.png, index.html's `rel="icon"`); the other icons are not: the
 *     browser stores an installed app's icon itself;
 *   - the boot path: what index.html names (the entry script, its modulepreloads, the
 *     CSS, Rapier's preloaded wasm), then, transitively, those chunks' static imports
 *     and the workers / worklets / wasm they start (`new URL("x", import.meta.url)`:
 *     the sim worker, the wind worklet, the Basis transcoder);
 *   - every lazy chunk reachable from there (`import("./x.js")`): a run's water
 *     reflection and perf monitor, the pause menu and Options, the Workshop, the raft,
 *     the KTX2 path — a first visit that only saw the menu must still start a run
 *     offline (verification/offline_smoke.mjs);
 *   - the WASM pair (watershed_native.{js,wasm}) and every authored asset pack (`core`
 *     and the biome packs): every bundled map is a menu pick away, and an offline run
 *     reaches a biome the first visit never rendered (the default map's glacier and slot
 *     canyon), so its pack manifest must already be cached (verification/offline_smoke.mjs).
 * Since #609 that includes three's node renderer, the TSL twins and the node post
 * chain (the default boot builds them), and the native-WebGPU chores (`auto` picks
 * WebGPU on a hardware adapter). Not the opt-in WGSL solver (PRECACHE_OPT_IN,
 * `?swe=wgsl`), nor Director mode (`?director=`: its chunks, the export loop and mediabunny),
 * nor the trace recorder's session, nor anything reached only through them. That, textures
 * and sounds are cached at runtime as they are used (platform/swRoutes.ts),
 * including what the first visit fetched before the worker took control.
 */
import fs from 'node:fs';
import path from 'node:path';

/** Globs (relative to build/) the precache is drawn from; `precacheTransform` trims `assets/`. */
export const PRECACHE_GLOBS = [
  'index.html',
  'icons/icon-192.png',
  'assets/*.{js,css,wasm}',
  'watershed_native.{js,wasm}',
  'packs/*/*', // core + the biome packs (~317 kB): a biome's props offline, too
  'rivals/*', // the bundled racer ghosts (B.1): the rival offline, too
];

/**
 * Lazy chunks left to the runtime cache, by Rollup chunk name (`[name]-[hash]`): the
 * opt-in GPU backends, the Workshop's Verify river worker (a click away inside a
 * screen most players never open), Director mode, the trace recorder's session and the
 * `.wsrun` writer (developer tools behind their own flags), the graphics benchmark, and the race room (it needs a friend online). A device that opts in caches them on first use. Each pattern
 * must still match a chunk (`precacheTransform` warns otherwise), so a rename cannot
 * silently move a backend into the precache.
 *
 * The node renderer (`three.webgpu`, `*NodeMaterial(s)`, `nodePostPipeline`) and the
 * native-WebGPU chores left this list with #609: they are the default boot now, and
 * an offline first run that could not fetch them could not start a renderer.
 */
export const PRECACHE_OPT_IN = [
  /^WgslSweSim-/, // ?swe=wgsl on native WebGPU
  /^verifyRiver\.worker-/, // the Workshop's Verify river (#611 B): the headless harness, on a click
  // The one-sim-thread spike (`?simThread=1`, #661 A): the page's half. The run the sim worker
  // loads for it is reached only through this chunk.
  /^SimThreadRunner-/,
  // Director mode (`?director=`): a replay rendered to MP4. Its in-Canvas stage opens the
  // panel; not traversed, so nothing only it reaches is precached either: the panel, the
  // export loop and mediabunny.
  /^DirectorStage-/,
  // The trace recorder's session (#559 D): `?trace=1`, or Record on a `?debug=1` page.
  // Never a default player's; its small control chunk stays (the F3 readout imports it).
  /^traceSession-/,
  // The `.wsrun` writer (#642 A): the run recorder, its codec and the gameplay tables'
  // fingerprint, fetched only by the `?screenshot=1` harness (harness/runRecordHarness.ts).
  /^runRecordHarness-/,
  // The graphics benchmark (#683 A): a page of its own, on a click in Options.
  /^benchmark-/,
  // The race room (#671): two players over the network, so there is nothing to open offline.
  /^raceRoom-/,
];

/** As PRECACHE_OPT_IN, in a build that has a league (#660 C; only then do these chunks exist). */
export const PRECACHE_LEAGUE_OPT_IN = [
  // The boards: nothing to show offline. The league clock stays in: a run is played and queued offline.
  /^LeaguePanel-/,
];

const HTML_ASSET_REF = /(?:src|href)=["']\.?\/?(assets\/[^"'?#]+)/g;
const STATIC_IMPORT = /\bfrom\s*["'](\.\/[^"']+)["']|\bimport\s*["'](\.\/[^"']+)["']/g;
const DYNAMIC_IMPORT = /\bimport\(\s*["'](\.\/[^"']+)["']\s*\)/g;
const URL_REF = /new URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g;

const isOptIn = (rel, optIn) => optIn.some((re) => re.test(path.posix.basename(rel)));

/**
 * `assets/…` files a default player can reach: index.html's references, closed over
 * static imports, `new URL(…, import.meta.url)` references (workers, worklets, wasm)
 * and dynamic imports, never entering a chunk `optIn` names. `readAsset(rel)` returns
 * a JS chunk's text (null when absent).
 */
export function playAssetClosure(indexHtml, readAsset, optIn = PRECACHE_OPT_IN) {
  const keep = new Set();
  const queue = [];
  const add = (rel) => {
    const clean = rel.split(/[?#]/)[0];
    if (!clean.startsWith('assets/') || keep.has(clean) || isOptIn(clean, optIn)) return;
    keep.add(clean);
    if (clean.endsWith('.js')) queue.push(clean);
  };
  for (const m of indexHtml.matchAll(HTML_ASSET_REF)) add(m[1]);
  while (queue.length > 0) {
    const rel = queue.shift();
    const text = readAsset(rel);
    if (text == null) continue;
    const dir = path.posix.dirname(rel);
    for (const m of text.matchAll(STATIC_IMPORT)) add(path.posix.join(dir, m[1] ?? m[2]));
    for (const m of text.matchAll(DYNAMIC_IMPORT)) add(path.posix.join(dir, m[1]));
    for (const m of text.matchAll(URL_REF)) {
      if (/^[a-z]+:/i.test(m[1]) || m[1].startsWith('/')) continue; // absolute: not a sibling asset
      add(path.posix.join(dir, m[1]));
    }
  }
  return keep;
}

/**
 * workbox-build `manifestTransforms` entry: keep every non-`assets/` file the globs
 * matched, and of `assets/` only the play closure. Reads build/ from `outDir`. `optInFor()` is
 * asked when the build is done: what the build has is not known when the config is read.
 */
export function precacheTransform(outDir, optInFor = () => PRECACHE_OPT_IN) {
  return async (entries) => {
    const optIn = optInFor();
    const indexHtml = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
    const keep = playAssetClosure(
      indexHtml,
      (rel) => {
        const file = path.join(outDir, rel);
        return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
      },
      optIn,
    );
    const warnings = [];
    for (const rel of keep) {
      if (!entries.some((e) => e.url === rel)) warnings.push(`precache: ${rel} is reachable but matched no glob`);
    }
    for (const re of optIn) {
      if (!entries.some((e) => e.url.startsWith('assets/') && re.test(path.posix.basename(e.url)))) {
        warnings.push(`precache: opt-in pattern ${re} matches no chunk (renamed?)`);
      }
    }
    return { manifest: entries.filter((e) => !e.url.startsWith('assets/') || keep.has(e.url)), warnings };
  };
}
