#!/usr/bin/env node
/**
 * check-build-manifest.mjs — the unhashed-passenger contract guard.
 *
 * Vite content-hashes everything in build/assets/ with an 8-char Rollup hash, so
 * those files are self-verifying: changed bytes mean a changed filename. The rest
 * of build/ is NOT hashed — index.html, BUILD_ID, and the files copied verbatim
 * from public/. Their identity on disk never changes even when their bytes do,
 * which is the exact class of file that let this project's deploy serve an
 * incoherent build for over a month (see docs/reference/DEPLOY_AUDIT.md).
 *
 * This script asserts the contract those unhashed files must satisfy after a
 * build, and can emit a full manifest (path, size, sha256, hashed flag).
 *
 * Usage (standalone, no build step, no package.json entry required):
 *   node scripts/check-build-manifest.mjs
 *   node scripts/check-build-manifest.mjs --manifest
 *   node scripts/check-build-manifest.mjs --json build-manifest.json
 *   node scripts/check-build-manifest.mjs --build-dir build --public-dir public
 *
 * Exit codes: 0 = contract holds, 1 = contract violated, 2 = could not run
 * (missing build directory, bad arguments).
 *
 * This guard REPORTS. It never writes into build/ and never mutates sources.
 */

import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { leagueBaseUrl } from './league-url.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* Writing a long manifest into `| head` closes stdout early; that is a normal
 * way to use this script, not a crash. */
process.stdout.on('error', (err) => {
  if (err && err.code === 'EPIPE') process.exit(0);
  throw err;
});

/* ------------------------------------------------------------------ *
 * Declared inventory.
 *
 * Deliberately pinned rather than derived, so that ADDING or REMOVING a
 * public/ passenger is a decision someone records here, not a silent drift.
 * If you legitimately add an asset to public/, add it here in the same commit.
 * ------------------------------------------------------------------ */
const EXPECTED_PASSENGERS = [
  '.htaccess', // directory-owned Apache config (DirectoryIndex, UTF-8 charset, no COOP/COEP) — #461
  'Rock031.png',
  'Rock031_1K-JPG_AmbientOcclusion.jpg',
  'Rock031_1K-JPG_Color.jpg',
  'Rock031_1K-JPG_Displacement.jpg',
  'Rock031_1K-JPG_NormalGL.jpg',
  'Rock031_1K-JPG_Roughness.jpg',
  'collision.wav',
  // The installable app's icons (#597 E.2): named by build/manifest.webmanifest and
  // index.html (rel="icon": the 192; apple-touch-icon), rendered from
  // assets/icons/icon.svg by scripts/build-icons.mjs.
  'icons/apple-touch-icon.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'levels/README.md',
  // Authored asset packs (#536 A; scripts/build-assets.mjs from assets/src/). Each
  // .glb is fetched as <file>?v=<stamp>, the stamp read from its pack's manifest;
  // check 5b below holds the manifest and its files to one build.
  // The racer pilot's bundled rival ghosts (B.1; `pnpm campaign` + scripts/pack-rivals.mjs):
  // deflated .wsghost files fetched by bundledRival.ts and precached under their SW revision.
  'rivals/delta-runner.wsghost.z',
  'rivals/glacial-runner.wsghost.z',
  'rivals/hydro-runner.wsghost.z',
  'rivals/lumber-runner.wsghost.z',
  'rivals/meander-runner.wsghost.z',
  'packs/core/manifest.json',
  'packs/core/kayak.hull.default.glb',
  'packs/core/kayak.paddle.default.glb',
  'packs/core/raft.hull.default.glb',
  'packs/canyon/canyon.arch-fragment.glb',
  'packs/canyon/canyon.boulder.glb',
  'packs/canyon/canyon.hoodoo.glb',
  'packs/canyon/canyon.ledge.glb',
  'packs/canyon/canyon.rubble.glb',
  'packs/canyon/canyon.slab.glb',
  'packs/canyon/manifest.json',
  'packs/delta/delta.cattail.glb',
  'packs/delta/delta.driftwood-snag.glb',
  'packs/delta/delta.driftwood.glb',
  'packs/delta/delta.mud-mound.glb',
  'packs/delta/delta.reed-clump.glb',
  'packs/delta/delta.sandbar.glb',
  'packs/delta/manifest.json',
  'packs/glacial/glacial.erratic.glb',
  'packs/glacial/glacial.ice-chunk.glb',
  'packs/glacial/glacial.ice-shelf.glb',
  'packs/glacial/glacial.icicle-cluster.glb',
  'packs/glacial/glacial.serac.glb',
  'packs/glacial/glacial.snow-drift.glb',
  'packs/glacial/manifest.json',
  'packs/hydro/hydro.concrete-block.glb',
  'packs/hydro/hydro.grate.glb',
  'packs/hydro/hydro.pipe-section.glb',
  'packs/hydro/hydro.rebar-bundle.glb',
  'packs/hydro/hydro.spillway-lip.glb',
  'packs/hydro/hydro.warning-post.glb',
  'packs/hydro/manifest.json',
  'packs/lumber/lumber.flume-board.glb',
  'packs/lumber/lumber.log-pile.glb',
  'packs/lumber/lumber.log.glb',
  'packs/lumber/lumber.plank-stack.glb',
  'packs/lumber/lumber.stump.glb',
  'packs/lumber/lumber.trestle-post.glb',
  'packs/lumber/manifest.json',
  'levels/autumn-rapids.json',
  'levels/devils-gorge.json',
  'levels/gentle-creek.json',
  'sounds/README.md',
  'sounds/ambient_canyon.mp3',
  'sounds/ambient_water.mp3',
  'sounds/ambient_wind.mp3',
  'sounds/boost.mp3',
  'sounds/collide_concrete.mp3',
  'sounds/collide_moss.mp3',
  'sounds/collide_rock.mp3',
  'sounds/collide_wood.mp3',
  'sounds/footstep_moss.mp3',
  'sounds/footstep_rock.mp3',
  'sounds/footstep_wet.mp3',
  'sounds/footstep_wood.mp3',
  'sounds/jump.mp3',
  'sounds/jump_double.mp3',
  'sounds/land_hard.mp3',
  'sounds/land_impact.mp3',
  'sounds/land_soft.mp3',
  'sounds/paddle_left.mp3',
  'sounds/paddle_right.mp3',
  'sounds/raft_creak.mp3',
  'sounds/rapids_roar.mp3',
  'sounds/splash.mp3',
  'sounds/water_crash.mp3',
  // KTX2 twin of the Rock031 set (#466 Phase D; scripts/build-textures.mjs).
  // Loaded instead of the JPGs on GPUs with a compressed target format
  // (src/rendering/ktx2Textures.ts). Three's Basis transcoder is NOT a
  // passenger any more: KTX2Loader's own `new URL(…, import.meta.url)` makes it
  // a hashed asset locked to the installed three (#466 audit D).
  'textures/Rock031_AmbientOcclusion.ktx2',
  'textures/Rock031_Color.ktx2',
  'textures/Rock031_Displacement.ktx2',
  'textures/Rock031_NormalGL.ktx2',
  'textures/Rock031_Roughness.ktx2',
  'textures/Concrete034_Color.ktx2',
  'textures/Concrete034_Displacement.ktx2',
  'textures/Concrete034_NormalGL.ktx2',
  'textures/Concrete034_Roughness.ktx2',
  'textures/Rock029_AmbientOcclusion.ktx2',
  'textures/Rock029_Color.ktx2',
  'textures/Rock029_Displacement.ktx2',
  'textures/Rock029_NormalGL.ktx2',
  'textures/Rock029_Roughness.ktx2',
  'textures/Rock058_AmbientOcclusion.ktx2',
  'textures/Rock058_Color.ktx2',
  'textures/Rock058_Displacement.ktx2',
  'textures/Rock058_NormalGL.ktx2',
  'textures/Rock058_Roughness.ktx2',
  'watershed_native.js',
  'watershed_native.wasm',
];

/** public/ files that must NOT be copied through to build/ as-is.
 *  public/index.html — the stale, script-less duplicate of the root index.html
 *  template that made this exclusion necessary — has been deleted (§6.2). If it
 *  is ever resurrected, leaving this set empty means the passenger-inventory
 *  check below fails loudly on it instead of silently excluding it again. */
const PASSENGER_EXCLUDED = new Set();

/** Unhashed files build/ is allowed to contain besides the passengers. */
const EXPECTED_GENERATED_UNHASHED = [
  'index.html',
  'BUILD_ID',
  // vite-plugin-pwa (#597 E.2). Both names are fixed by the platform, not by us: the
  // web manifest is linked from index.html, and the worker's URL is its identity —
  // the browser byte-compares sw.js on every navigation and installs a changed one
  // (its precache list carries a revision per file). .htaccess serves both no-cache.
  'manifest.webmanifest',
  'sw.js',
];

/** Retired asset lanes. Their presence means a stale tree or a resurrected
 *  dead file. The WGSL compute lane was retired with #256 path B; src/shaders/
 *  no longer exists and nothing fetches a .wgsl at runtime. */
const RETIRED_PATHS = ['shaders'];

/** The emcc pair. build.sh stamps sha256(js || wasm)[0:16] into
 *  wasmArtifactStamp.ts, which is the proof the two came from one invocation. */
const NATIVE_JS = 'watershed_native.js';
const NATIVE_WASM = 'watershed_native.wasm';
const STAMP_SOURCE = 'src/systems/water/wasmArtifactStamp.ts';

const HASHED_RE = /-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/;

/* ------------------------------------------------------------------ */

function parseArgs(argv) {
  const opts = {
    buildDir: 'build',
    publicDir: 'public',
    manifest: false,
    json: null,
    chunks: false,
    buildLog: null,
    budget: false,
    budgetFile: 'build-budget.json',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) fail(`${arg} needs a value`);
      i += 1;
      return v;
    };
    if (arg === '--build-dir') opts.buildDir = next();
    else if (arg === '--public-dir') opts.publicDir = next();
    else if (arg === '--manifest') opts.manifest = true;
    else if (arg === '--json') opts.json = next();
    else if (arg === '--chunks') opts.chunks = true;
    else if (arg === '--build-log') opts.buildLog = next();
    else if (arg === '--budget') opts.budget = true;
    else if (arg === '--budget-file') opts.budgetFile = next();
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write(HELP);
      process.exit(0);
    } else fail(`unknown argument: ${arg}`);
  }
  return opts;
}

const HELP = `check-build-manifest.mjs — assert the unhashed-passenger contract

  --build-dir <dir>   build output to check      (default: build)
  --public-dir <dir>  passenger sources          (default: public)
  --manifest          print the full manifest to stdout
  --json <file>       write the manifest as JSON
  --chunks            assert the eager entry chunks carry no three.webgpu node stack
                      (#485 A); with --build-log, also that vite emitted no
                      "dynamic import will not move module into another chunk" warning
  --budget            enforce build-budget.json (entry / boot JS / vendor-three / workshop / per-chunk /
                      all-chunks JS ceilings, wasm counted once, per-pack ceilings) and print
                      the chunk table (#485 D, #536)
  --budget-file <f>   budget to enforce          (default: build-budget.json)
  --build-log <file>  captured \`vite build\` stdout+stderr to scan (used by --chunks)
  -h, --help          this text

Exit 0 contract holds | 1 violated | 2 cannot run
`;

function fail(message) {
  process.stderr.write(`check-build-manifest: ${message}\n`);
  process.exit(2);
}

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function walk(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

/* ------------------------------------------------------------------ */

const opts = parseArgs(process.argv.slice(2));
const buildDir = path.resolve(REPO_ROOT, opts.buildDir);
const publicDir = path.resolve(REPO_ROOT, opts.publicDir);

if (!fs.existsSync(buildDir)) {
  fail(`build directory not found: ${buildDir}\n  run \`pnpm build\` first, or pass --build-dir`);
}
if (!fs.existsSync(path.join(buildDir, 'assets'))) {
  fail(`${opts.buildDir}/assets/ not found — that is not a Vite build output`);
}

const failures = [];
const notes = [];
const check = (ok, message) => { if (!ok) failures.push(message); };

/* --- manifest ----------------------------------------------------- */

const buildFiles = walk(buildDir);
const manifest = buildFiles.map((rel) => {
  const abs = path.join(buildDir, rel);
  const hashed = rel.startsWith('assets/') && HASHED_RE.test(rel);
  return { path: rel, size: fs.statSync(abs).size, sha256: sha256(abs), hashed };
});
const byPath = new Map(manifest.map((e) => [e.path, e]));
const unhashed = manifest.filter((e) => !e.hashed);

/* --- 1. index.html is the GENERATED one, not the public duplicate --- */

const indexEntry = byPath.get('index.html');
if (!indexEntry) {
  failures.push('build/index.html is missing');
} else {
  const html = fs.readFileSync(path.join(buildDir, 'index.html'), 'utf8');
  check(
    /<script type="module"[^>]*src="\.\/assets\//.test(html),
    'build/index.html has no hashed module entry script — it looks like the stale\n' +
      '    public/index.html passenger copied over the generated file. Serving this\n' +
      '    would give every player a blank page.',
  );
  check(
    !html.includes('__WATERSHED_BUILD_ID__'),
    'build/index.html still contains the literal __WATERSHED_BUILD_ID__ placeholder —\n' +
      '    the build-identity plugin did not run.',
  );
  const buildIdMeta = html.match(/<meta name="build-id" content="([^"]*)"/);
  check(buildIdMeta !== null, 'build/index.html has no <meta name="build-id"> element');

  /* index.html references hashed assets by exact name; every one must exist. */
  const referenced = [...html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+)"/g)].map((m) => m[1]);
  check(referenced.length > 0, 'build/index.html references no assets/ files at all');
  for (const ref of referenced) {
    check(byPath.has(ref), `build/index.html references ${ref}, which is not in the build`);
  }
  notes.push(`index.html: ${indexEntry.size} bytes, references ${referenced.length} hashed files`);

  /* BUILD_ID must agree with the meta tag, or the deploy cannot be identified. */
  const buildIdFile = path.join(buildDir, 'BUILD_ID');
  if (!fs.existsSync(buildIdFile)) {
    failures.push('build/BUILD_ID is missing — the build-identity plugin did not write it');
  } else if (buildIdMeta) {
    const fileId = fs.readFileSync(buildIdFile, 'utf8').trim();
    check(
      fileId === buildIdMeta[1],
      `build/BUILD_ID (${fileId}) disagrees with index.html's build-id meta ` +
        `(${buildIdMeta[1]}) — the two halves came from different builds`,
    );
  }
}

/* --- 2. passenger inventory matches public/ ----------------------- */

if (!fs.existsSync(publicDir)) {
  failures.push(`public directory not found: ${publicDir} — cannot verify passengers`);
} else {
  const actualPublic = walk(publicDir).filter((f) => !PASSENGER_EXCLUDED.has(f));
  const expected = new Set(EXPECTED_PASSENGERS);
  for (const f of actualPublic) {
    check(
      expected.has(f),
      `public/${f} is a passenger the guard does not know about. If it is intended, ` +
        'add it to EXPECTED_PASSENGERS in this script.',
    );
  }
  for (const f of EXPECTED_PASSENGERS) {
    check(actualPublic.includes(f), `expected passenger public/${f} is missing from public/`);
  }

  /* --- 3. each passenger arrives byte-identical -------------------- */
  let identical = 0;
  for (const rel of actualPublic) {
    const built = byPath.get(rel);
    if (!built) {
      failures.push(`passenger public/${rel} did not arrive in ${opts.buildDir}/${rel}`);
      continue;
    }
    const srcSha = sha256(path.join(publicDir, rel));
    if (srcSha !== built.sha256) {
      failures.push(
        `passenger ${rel} is NOT byte-identical to its public/ source\n` +
          `    public/: ${srcSha}\n    build/ : ${built.sha256}`,
      );
    } else identical += 1;
    check(!built.hashed, `passenger ${rel} unexpectedly carries a content hash`);
  }
  notes.push(`passengers: ${identical}/${actualPublic.length} byte-identical to public/`);

  /* --- 4. public/index.html must not have won ---------------------- */
  const strayIndex = path.join(publicDir, 'index.html');
  if (fs.existsSync(strayIndex) && indexEntry) {
    check(
      sha256(strayIndex) !== indexEntry.sha256,
      'build/index.html is byte-identical to public/index.html — the stale passenger ' +
        'overwrote the generated entry document.',
    );
    notes.push(
      'warning: public/index.html exists and is a script-less duplicate of the root ' +
        'template; it is shadowed by the generated file, not needed, and a hazard.',
    );
  }
}

/* --- 5. the emcc pair came from one invocation -------------------- */

const nativeJs = byPath.get(NATIVE_JS);
const nativeWasm = byPath.get(NATIVE_WASM);
if (!nativeJs || !nativeWasm) {
  failures.push(`the native WASM pair is incomplete in ${opts.buildDir}/ ` +
    `(${NATIVE_JS}: ${nativeJs ? 'present' : 'MISSING'}, ` +
    `${NATIVE_WASM}: ${nativeWasm ? 'present' : 'MISSING'})`);
} else {
  const pairStamp = createHash('sha256')
    .update(fs.readFileSync(path.join(buildDir, NATIVE_JS)))
    .update(fs.readFileSync(path.join(buildDir, NATIVE_WASM)))
    .digest('hex')
    .slice(0, 16);

  const stampFile = path.resolve(REPO_ROOT, STAMP_SOURCE);
  if (!fs.existsSync(stampFile)) {
    failures.push(`${STAMP_SOURCE} is missing — cannot verify the emcc pair`);
  } else {
    const declared = fs.readFileSync(stampFile, 'utf8').match(/WASM_ARTIFACT_STAMP = '([^']+)'/);
    if (!declared) {
      failures.push(`${STAMP_SOURCE} does not declare WASM_ARTIFACT_STAMP`);
    } else {
      check(
        declared[1] === pairStamp,
        `the shipped ${NATIVE_JS}/${NATIVE_WASM} pair does not match the artifact stamp\n` +
          `    ${STAMP_SOURCE}: ${declared[1]}\n` +
          `    sha256(js||wasm)[0:16]: ${pairStamp}\n` +
          '    The .js and .wasm are from different emcc invocations, or the stamp is stale.\n' +
          '    Re-run `pnpm build:wasm`.',
      );
      notes.push(`emcc pair stamp: ${pairStamp} (matches ${STAMP_SOURCE})`);

      /* BUILD_ID embeds the stamp; if it disagrees, the JS bundle was compiled
       * against a different WASM than the one being shipped beside it. */
      const buildIdFile = path.join(buildDir, 'BUILD_ID');
      if (fs.existsSync(buildIdFile)) {
        const parts = fs.readFileSync(buildIdFile, 'utf8').trim().split(/\s+/);
        if (parts.length >= 2 && parts[1] !== 'unknown') {
          check(
            parts[1] === pairStamp,
            `build/BUILD_ID records WASM stamp ${parts[1]} but the shipped pair hashes to ` +
              `${pairStamp} — the bundle and the WASM beside it are from different builds`,
          );
        }
      }
    }
  }

  check(
    fs.readFileSync(path.join(buildDir, NATIVE_JS), 'utf8').includes(`"${NATIVE_WASM}"`),
    `${NATIVE_JS} does not reference "${NATIVE_WASM}" — the loader glue and the module ` +
      'binary are not a matched pair',
  );
}

/* --- 5b. each asset pack's manifest describes the files beside it (#536) --- */

/* The runtime fetches every .glb as <file>?v=<stamp> and rejects bytes whose size or sha256
 * disagree with the manifest (src/assets/AssetPack.ts). So a deploy where the manifest and
 * a .glb came from different builds would fail at load: catch it here instead. */
const packManifests = manifest.filter((e) => /^packs\/[^/]+\/manifest\.json$/.test(e.path));
for (const pm of packManifests) {
  const packDir = path.dirname(pm.path);
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(path.join(buildDir, pm.path), 'utf8'));
  } catch (err) {
    failures.push(`${pm.path} is not JSON: ${err instanceof Error ? err.message : err}`);
    continue;
  }
  const listed = new Set();
  for (const [name, entry] of Object.entries(parsed.assets ?? {})) {
    const rel = `${packDir}/${entry.file}`;
    listed.add(rel);
    const built = byPath.get(rel);
    if (!built) {
      failures.push(`${pm.path} lists ${name} → ${entry.file}, which is not in ${opts.buildDir}/${packDir}/`);
      continue;
    }
    check(
      built.size === entry.bytes && built.sha256 === entry.sha256,
      `${rel} (${built.size} B, ${built.sha256.slice(0, 12)}…) is not the file ${pm.path} describes ` +
        `(${entry.bytes} B, ${String(entry.sha256).slice(0, 12)}…) — run \`pnpm build:assets\``,
    );
  }
  for (const e of manifest) {
    if (path.dirname(e.path) === packDir && e.path !== pm.path) {
      check(listed.has(e.path), `${e.path} is in a pack directory but not in ${pm.path}`);
    }
  }
  notes.push(`pack ${parsed.pack}: stamp ${parsed.stamp}, ${listed.size} asset(s) match the manifest`);
}

/* --- 6. retired lanes stay retired -------------------------------- */

for (const rel of RETIRED_PATHS) {
  check(
    !fs.existsSync(path.join(buildDir, rel)),
    `${opts.buildDir}/${rel}/ exists but that asset lane is retired — stale output tree, ` +
      'or a dead file was resurrected. Remove it rather than deploying it.',
  );
  check(
    !fs.existsSync(path.join(publicDir, rel)),
    `${opts.publicDir}/${rel}/ exists but that asset lane is retired.`,
  );
}

/* --- 7. no unknown unhashed file in build/ ------------------------ */

const allowedUnhashed = new Set([...EXPECTED_GENERATED_UNHASHED, ...EXPECTED_PASSENGERS]);
for (const entry of unhashed) {
  check(
    allowedUnhashed.has(entry.path),
    `${opts.buildDir}/${entry.path} is unhashed and unaccounted for. Every unhashed file ` +
      'is deploy-invisible: its name never changes when its bytes do. Either give it a ' +
      'content hash or declare it in this script.',
  );
}

/* --- 8. every assets/ file is hashed ------------------------------ */

for (const entry of manifest) {
  if (!entry.path.startsWith('assets/')) continue;
  check(
    entry.hashed,
    `${opts.buildDir}/${entry.path} lives in assets/ but has no 8-char content hash`,
  );
}

/* --- 9a. No league URL, no league code (#660 C) --------------------------- */

/** What only the league's own modules hold: its routes and its name. */
const LEAGUE_MARKS = ['/v1/submissions', '/v1/devices', 'Ghost League'];
const leagueFiles = buildFiles
  .filter((rel) => /\.(js|css|html)$/.test(rel))
  .filter((rel) => {
    const text = fs.readFileSync(path.join(buildDir, rel), 'utf8');
    return LEAGUE_MARKS.some((mark) => text.includes(mark));
  });
// Read as the build read it: the environment, then .env files.
const leagueUrl = leagueBaseUrl(loadEnv('production', REPO_ROOT).VITE_LEAGUE_URL);
if (leagueUrl) {
  check(leagueFiles.length > 0, `VITE_LEAGUE_URL is ${leagueUrl}, and ${opts.buildDir}/ has no league code: it was built without it`);
  notes.push(`league: ${leagueUrl}`);
} else {
  check(leagueFiles.length === 0, `league code in a build with no VITE_LEAGUE_URL (src/config/league.ts): ${leagueFiles.join(', ')}`);
  if (!leagueFiles.length) notes.push('league: none in this build (VITE_LEAGUE_URL is unset)');
}

/* --- 9. --chunks: the entry chunk must not carry the node stack (#485 A) -- */

/* Why markers and not a bare "WebGPURenderer" grep: app code legitimately holds
 * that string (`isWebGPURenderer` flag reads, diagnostic labels), so it appears
 * in the entry on a healthy build. These four only exist inside three.webgpu.js:
 * the WGSL builder, the WebGL2 fallback backend, the node builder base class, and
 * the renderer class's own `isWebGPURenderer = true` assignment. */
const WEBGPU_STACK_MARKERS = [
  { label: 'WGSLNodeBuilder', re: /WGSLNodeBuilder/ },
  { label: 'WebGLBackend', re: /WebGLBackend/ },
  { label: 'NodeBuilder', re: /NodeBuilder/ },
  { label: 'WebGPURenderer class (isWebGPURenderer = true)', re: /isWebGPURenderer\s*=\s*(!0|true)\b/ },
];

if (opts.chunks) {
  const eager = new Set(
    manifest.filter((e) => /^assets\/index-[^/]+\.js$/.test(e.path)).map((e) => e.path),
  );
  if (indexEntry) {
    const html = fs.readFileSync(path.join(buildDir, 'index.html'), 'utf8');
    for (const m of html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+\.js)"/g)) eager.add(m[1]);
  }
  check(eager.size > 0, '--chunks: found no eager JS chunk (assets/index-*.js) to inspect');
  for (const rel of [...eager].sort()) {
    const text = fs.readFileSync(path.join(buildDir, rel), 'utf8');
    for (const { label, re } of WEBGPU_STACK_MARKERS) {
      check(
        !re.test(text),
        `--chunks: ${rel} (loaded on every boot) contains ${label} — three.webgpu.js is in the ` +
          'entry chunk. Some module reachable from src/index.tsx imports three/webgpu, three/tsl ' +
          'or a *NodeMaterial statically; route it through src/materials/nodeMaterials.ts.',
      );
    }
  }
  notes.push(`--chunks: ${[...eager].sort().join(', ')} carry no three.webgpu node-stack markers`);

  if (opts.buildLog) {
    const logPath = path.resolve(process.cwd(), opts.buildLog);
    if (!fs.existsSync(logPath)) {
      failures.push(`--build-log ${opts.buildLog} does not exist`);
    } else {
      const log = fs.readFileSync(logPath, 'utf8');
      const hits = log.split('\n').filter((l) => l.includes('will not move module into another chunk'));
      check(
        hits.length === 0,
        `--chunks: vite build emitted ${hits.length} "dynamic import will not move module into ` +
          `another chunk" warning(s) — a lazy chunk is also imported statically, so the split is a ` +
          `no-op:\n${hits.map((h) => `      ${h.trim().replace(/\/[^ ]*\/node_modules\/\.pnpm\//g, '')}`).join('\n')}`,
      );
      notes.push(`--chunks: build log ${opts.buildLog} has ${hits.length} "will not move module" warnings`);
    }
  } else {
    notes.push('--chunks: no --build-log given, so the "will not move module" warning count was NOT checked');
  }
}

/* --- 10. --budget: the payload ceilings (#485 D) ------------------------- */

if (opts.budget) {
  const budgetPath = path.resolve(REPO_ROOT, opts.budgetFile);
  let budget = null;
  try {
    budget = JSON.parse(fs.readFileSync(budgetPath, 'utf8'));
  } catch (err) {
    failures.push(`--budget: cannot read ${opts.budgetFile}: ${err instanceof Error ? err.message : err}`);
  }

  if (budget) {
    const kB = (n) => `${(n / 1000).toLocaleString('en-US', { maximumFractionDigits: 0 })} kB`;
    const jsChunks = manifest
      .filter((e) => /^assets\/[^/]+\.js$/.test(e.path))
      .map((e) => ({ ...e, gzip: zlib.gzipSync(fs.readFileSync(path.join(buildDir, e.path))).length }));

    /* The entry is the module script index.html boots, not "whatever matches index-*". */
    let entryPath = null;
    if (indexEntry) {
      const html = fs.readFileSync(path.join(buildDir, 'index.html'), 'utf8');
      const m = html.match(/<script type="module"[^>]*src="\.\/(assets\/[^"]+\.js)"/);
      entryPath = m ? m[1] : null;
    }
    const entry = jsChunks.find((c) => c.path === entryPath);
    /* Boot JS = the entry plus every chunk index.html modulepreloads. Vite emits that list as the
     * entry's static-import closure, so it is exactly what a boot must fetch before the first
     * module runs; dynamic imports (the TSL node stack, validators, overlays, raft, ...) are not in it. */
    const bootPaths = new Set(entryPath ? [entryPath] : []);
    if (indexEntry) {
      const html = fs.readFileSync(path.join(buildDir, 'index.html'), 'utf8');
      for (const m of html.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="\.\/(assets\/[^"]+\.js)"/g)) bootPaths.add(m[1]);
    }
    const bootChunks = jsChunks.filter((c) => bootPaths.has(c.path));
    const bootJs = bootChunks.reduce((n, c) => n + c.size, 0);
    const bootJsGzip = bootChunks.reduce((n, c) => n + c.gzip, 0);
    const vendorThree = jsChunks.find((c) => /^assets\/vendor-three-/.test(c.path));
    const totalJs = jsChunks.reduce((n, c) => n + c.size, 0);
    const totalJsGzip = jsChunks.reduce((n, c) => n + c.gzip, 0);
    const biggest = jsChunks.reduce((a, c) => (c.size > a.size ? c : a), { size: 0, path: '(none)' });

    /* The River Workshop's lazy chunk (src/workshop/Workshop.tsx): one chunk, its own row. */
    const isWorkshop = (c) => /^assets\/Workshop-[^/]+\.js$/.test(c.path);
    const limitFor = (c) => {
      if (c.path === entryPath) return budget.entryMaxBytes;
      if (/^assets\/vendor-three-/.test(c.path)) return budget.vendorThreeMaxBytes;
      if (isWorkshop(c) && budget.workshopMaxBytes) return budget.workshopMaxBytes;
      return budget.chunkMaxBytes;
    };
    const ceilings = jsChunks.map((c) => ({ c, limit: Math.min(limitFor(c), budget.chunkMaxBytes) }));

    /* wasm: bytes counted once (by content), duplicates reported. */
    const wasmFiles = manifest.filter((e) => e.path.endsWith('.wasm'));
    const bySha = new Map();
    for (const w of wasmFiles) {
      const group = bySha.get(w.sha256) ?? [];
      group.push(w);
      bySha.set(w.sha256, group);
    }
    const uniqueWasmBytes = [...bySha.values()].reduce((n, g) => n + g[0].size, 0);

    /* ---- the table the log must show ---- */
    const rows = [...jsChunks].sort((a, b) => b.size - a.size);
    const pad = (v, n) => String(v).padStart(n);
    process.stdout.write('\nBUDGET  (raw bytes of build/assets/*.js; wasm counted once by content)\n');
    process.stdout.write(`${'CHUNK'.padEnd(46)}${pad('RAW', 11)}${pad('GZIP', 11)}${pad('CEILING', 11)}  STATUS\n`);
    for (const c of rows) {
      const limit = ceilings.find((x) => x.c === c).limit;
      const tag =
        c.path === entryPath
          ? ' [entry]'
          : /^assets\/vendor-three-/.test(c.path)
            ? ' [vendor-three]'
            : isWorkshop(c)
              ? ' [workshop]'
              : bootPaths.has(c.path)
              ? ' [boot]'
              : '';
      process.stdout.write(
        `${(c.path.replace(/^assets\//, '') + tag).padEnd(46)}${pad(kB(c.size), 11)}${pad(kB(c.gzip), 11)}` +
          `${pad(kB(limit), 11)}  ${c.size <= limit ? 'ok' : 'OVER'}\n`,
      );
    }
    process.stdout.write(
      `${'BOOT JS (entry + modulepreload)'.padEnd(46)}${pad(kB(bootJs), 11)}${pad(kB(bootJsGzip), 11)}` +
        `${pad(budget.bootJsMaxBytes ? kB(budget.bootJsMaxBytes) : '-', 11)}  ` +
        `${!budget.bootJsMaxBytes || bootJs <= budget.bootJsMaxBytes ? 'ok' : 'OVER'}\n`,
    );
    process.stdout.write(
      `${'TOTAL JS (all chunks, growth guard)'.padEnd(46)}${pad(kB(totalJs), 11)}${pad(kB(totalJsGzip), 11)}${pad(kB(budget.totalJsMaxBytes), 11)}  ` +
        `${totalJs <= budget.totalJsMaxBytes ? 'ok' : 'OVER'}\n`,
    );
    for (const group of bySha.values()) {
      const label = `wasm ${path.basename(group[0].path)}`;
      process.stdout.write(
        `${label.slice(0, 46).padEnd(46)}${pad(kB(group[0].size), 11)}` +
          `${group.length > 1 ? `   x${group.length} (counted once): ${group.map((g) => g.path).join(', ')}` : ''}\n`,
      );
    }
    process.stdout.write(`${'TOTAL WASM (unique bytes)'.padEnd(46)}${pad(kB(uniqueWasmBytes), 11)}\n`);
    /* Targets are the issue's numbers; the ceilings above are what CI enforces today. */
    for (const [label, actual, target] of [
      ['entry', entry?.size, budget.entryTargetBytes],
      ['total JS', totalJs, budget.totalJsTargetBytes],
      ['boot JS', bootJs, budget.bootJsTargetBytes],
    ]) {
      if (!target || actual === undefined) continue;
      const over = actual - target;
      process.stdout.write(`${label} target ${kB(target)}: ${over > 0 ? `${kB(over)} still to remove` : 'met'}\n`);
    }

    /* Asset packs (#536 B.4): never JS, never in the boot closure; each has its own ceiling. */
    const packBytes = new Map();
    for (const e of manifest) {
      const m = /^packs\/([^/]+)\//.exec(e.path);
      if (m) packBytes.set(m[1], (packBytes.get(m[1]) ?? 0) + e.size);
    }
    for (const [pack, bytes] of [...packBytes].sort()) {
      const limit = budget.packMaxBytes?.[pack];
      process.stdout.write(
        `${`pack ${pack} (glb + manifest)`.padEnd(46)}${pad(kB(bytes), 11)}${pad('', 11)}${pad(limit ? kB(limit) : '-', 11)}  ` +
          `${limit && bytes <= limit ? 'ok' : 'OVER'}\n`,
      );
      check(limit !== undefined, `--budget: pack '${pack}' has no ceiling in build-budget.json packMaxBytes`);
      if (limit !== undefined) {
        check(bytes <= limit, `--budget: pack '${pack}' is ${bytes} B, over its ${limit} B ceiling (+${bytes - limit} B)`);
      }
    }

    /* KTX2 texture sets (#597 A.2): one ceiling over build/textures/ (scripts/build-textures.mjs). */
    if (budget.textureMaxBytes) {
      const textureBytes = manifest.filter((e) => e.path.startsWith('textures/')).reduce((sum, e) => sum + e.size, 0);
      process.stdout.write(
        `${'textures (ktx2)'.padEnd(46)}${pad(kB(textureBytes), 11)}${pad('', 11)}${pad(kB(budget.textureMaxBytes), 11)}  ` +
          `${textureBytes <= budget.textureMaxBytes ? 'ok' : 'OVER'}\n`,
      );
      check(
        textureBytes <= budget.textureMaxBytes,
        `--budget: build/textures/ is ${textureBytes} B, over textureMaxBytes ${budget.textureMaxBytes} B (+${textureBytes - budget.textureMaxBytes} B)`,
      );
    }

    /* The service worker's precache (#597 E.2): what installing downloads, in the
       background, before the game reports "ready to play offline" — the boot path and
       the lazy chunks a default player can reach (scripts/precache-plan.mjs). */
    if (budget.precacheMaxBytes) {
      const swFile = path.join(buildDir, 'sw.js');
      check(fs.existsSync(swFile), '--budget: build/sw.js missing (vite-plugin-pwa injectManifest)');
      if (fs.existsSync(swFile)) {
        const urls = [...fs.readFileSync(swFile, 'utf8').matchAll(/"url":"([^"]+)"/g)].map((m) => m[1]);
        const byPath = new Map(manifest.map((e) => [e.path, e]));
        let precacheBytes = 0;
        for (const url of urls) {
          const file = byPath.get(url);
          check(file !== undefined, `--budget: sw.js precaches ${url}, which build/ does not have`);
          if (file) precacheBytes += file.size;
        }
        check(urls.includes('index.html'), '--budget: sw.js does not precache index.html (no offline boot)');
        check(urls.includes(entryPath), `--budget: sw.js does not precache the entry ${entryPath}`);
        for (const c of bootChunks) check(urls.includes(c.path), `--budget: sw.js does not precache the boot chunk ${c.path}`);
        process.stdout.write(
          `${`PRECACHE (sw.js, ${urls.length} files)`.padEnd(46)}${pad(kB(precacheBytes), 11)}${pad('', 11)}` +
            `${pad(kB(budget.precacheMaxBytes), 11)}  ${precacheBytes <= budget.precacheMaxBytes ? 'ok' : 'OVER'}\n`,
        );
        check(
          precacheBytes <= budget.precacheMaxBytes,
          `--budget: the service worker precaches ${precacheBytes} B, over the ${budget.precacheMaxBytes} B ceiling ` +
            `(+${precacheBytes - budget.precacheMaxBytes} B). An opt-in path's chunk may have joined the play closure ` +
            '(PRECACHE_OPT_IN in scripts/precache-plan.mjs), or raise build-budget.json with a reason.',
        );
        notes.push(`--budget: precache ${urls.length} files, ${kB(precacheBytes)}`);
      }
    }

    /* ---- the gates ---- */
    check(entry !== undefined, `--budget: could not identify the entry chunk from build/index.html (${entryPath})`);
    if (entry) {
      check(
        entry.size <= budget.entryMaxBytes,
        `--budget: entry ${entry.path} is ${entry.size} B, over the ${budget.entryMaxBytes} B ceiling ` +
          `(+${entry.size - budget.entryMaxBytes} B). Something big joined the boot path; see ` +
          '`pnpm build:analyze` or raise build-budget.json with a reason.',
      );
    }
    check(vendorThree !== undefined, '--budget: no assets/vendor-three-*.js chunk found');
    if (vendorThree) {
      check(
        vendorThree.size <= budget.vendorThreeMaxBytes,
        `--budget: ${vendorThree.path} is ${vendorThree.size} B, over the ${budget.vendorThreeMaxBytes} B ceiling`,
      );
    }
    check(
      biggest.size <= budget.chunkMaxBytes,
      `--budget: ${biggest.path} is ${biggest.size} B, over the ${budget.chunkMaxBytes} B per-chunk ceiling`,
    );
    if (budget.workshopMaxBytes) {
      const workshop = jsChunks.filter(isWorkshop);
      check(
        workshop.length === 1,
        `--budget: expected exactly one assets/Workshop-*.js chunk (the River Workshop is one lazy chunk), found ${workshop.length}`,
      );
      for (const c of workshop) {
        check(
          !bootPaths.has(c.path),
          `--budget: ${c.path} is on the boot path; the River Workshop must stay a lazy chunk`,
        );
        check(
          c.size <= budget.workshopMaxBytes,
          `--budget: ${c.path} is ${c.size} B, over the ${budget.workshopMaxBytes} B workshop ceiling ` +
            `(+${c.size - budget.workshopMaxBytes} B)`,
        );
      }
    }
    if (budget.bootJsMaxBytes) {
      check(
        bootJs <= budget.bootJsMaxBytes,
        `--budget: boot JS (${[...bootPaths].join(', ')}) is ${bootJs} B, over the ${budget.bootJsMaxBytes} B ceiling ` +
          `(+${bootJs - budget.bootJsMaxBytes} B). A static import pulled something onto the boot path; ` +
          'see `pnpm build:analyze` or raise build-budget.json with a reason.',
      );
    }
    check(
      totalJs <= budget.totalJsMaxBytes,
      `--budget: total JS is ${totalJs} B, over the ${budget.totalJsMaxBytes} B ceiling (+${totalJs - budget.totalJsMaxBytes} B)`,
    );
    for (const name of budget.singleCopyWasm ?? []) {
      const copies = wasmFiles.filter((w) => path.basename(w.path).startsWith(name));
      check(copies.length === 1, `--budget: expected exactly one ${name}*.wasm in the build, found ${copies.length}`);
      /* Same bytes under a second name still counts as a second copy on the wire. */
      const shaCopies = copies.length === 1 ? bySha.get(copies[0].sha256).length : copies.length;
      check(shaCopies === 1, `--budget: ${name} wasm bytes ship ${shaCopies} times (once is the contract)`);
    }
    notes.push(
      `--budget: entry ${kB(entry?.size ?? 0)} / boot JS ${kB(bootJs)} / vendor-three ${kB(vendorThree?.size ?? 0)} / ` +
        `biggest chunk ${kB(biggest.size)} / total JS ${kB(totalJs)}; unique wasm ${kB(uniqueWasmBytes)}`,
    );
  }
}

/* ------------------------------------------------------------------ */

const hashedCount = manifest.length - unhashed.length;

if (opts.manifest) {
  process.stdout.write('\nMANIFEST\n');
  process.stdout.write(`${'HASH?'.padEnd(6)}${'SIZE'.padStart(10)}  ${'SHA256'.padEnd(16)}  PATH\n`);
  for (const e of manifest) {
    process.stdout.write(
      `${(e.hashed ? 'hashed' : 'UNHASH').padEnd(6)}${String(e.size).padStart(10)}  ` +
        `${e.sha256.slice(0, 16)}  ${e.path}\n`,
    );
  }
}

if (opts.json) {
  const out = path.resolve(process.cwd(), opts.json);
  fs.writeFileSync(
    out,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        buildDir: opts.buildDir,
        totals: {
          files: manifest.length,
          hashed: hashedCount,
          unhashed: unhashed.length,
          bytes: manifest.reduce((n, e) => n + e.size, 0),
        },
        files: manifest,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  process.stdout.write(`\nmanifest JSON written to ${out}\n`);
}

process.stdout.write(
  `\ncheck-build-manifest: ${manifest.length} files ` +
    `(${hashedCount} hashed, ${unhashed.length} unhashed)\n`,
);
for (const note of notes) process.stdout.write(`  note: ${note}\n`);

if (failures.length > 0) {
  process.stdout.write(`\nFAIL — ${failures.length} contract violation(s):\n`);
  for (const f of failures) process.stdout.write(`  - ${f}\n`);
  process.exit(1);
}

process.stdout.write('\nPASS — unhashed-passenger contract holds.\n');
