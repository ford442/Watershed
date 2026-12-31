#!/usr/bin/env node
/**
 * Typecheck guard (#503 E): import direction between src/ layers.
 *
 * The layers below a React host must not reach up into one:
 *   - terrain/ is worker-safe by contract (the sim worker builds meshes with
 *     it) — no components/, vehicles/, experience/, hooks/ or ui/;
 *   - systems/, physics/ and sim/ hold the game's state and simulation —
 *     no components/ or vehicles/ (a vehicle tunable they read lives in
 *     constants/, a React host they mount lives in experience/);
 *   - assets/ loads authored packs for any consumer (#536) — a prop's primitive
 *     fallback is passed in by the vehicle / component that owns it, never imported;
 *   - math/ is a leaf: it imports nothing from src/;
 *   - constants/ imports only constants/ and configs/.
 *   - director/ (Director mode: cinematic cameras, the MP4 export) is presentation
 *     over a replay: no layer the sim steps (systems/, physics/, sim/, vehicles/,
 *     terrain/) may import it, so a camera can never feed the run it films.
 *   - race/ (a live race with a friend, #671) receives the other player's boat over the network:
 *     no layer the sim steps may import it, type imports included, so nothing that came in on the
 *     wire can reach a run, and each player's run is the run it would be alone (its `.wsrun`
 *     verifies with no friend in it: `pnpm test:race-smoke`).
 *   - the visual water field (#595 C, `rendering/compute/waterField*`) is render
 *     state forced by the SWE, never read back: no layer the sim steps may import
 *     it, so gameplay is byte-identical with the field on or off (the replay
 *     smoke's `?waterField=0` replay checks the same at run time).
 *
 * Every edge counts — static, dynamic `import()`, `export … from` and
 * `import type` (a type import still couples the layers' contracts). Tests,
 * __tests__/ and __mocks__/ are exempt: a test may reach anywhere to stage a
 * scene. Exceptions go in LAYER_ALLOW with a reason, not around the script.
 *
 * The Node campaign harness (#556 B), src/sim/headless/, is a composition root like
 * experience/: it builds a run out of the sim, the vehicle step, the treadmill and
 * the water, so it may import any layer (and the Zustand store the sim's systems
 * still use) and is exempt from the sim rules below. The reverse is the rule: it
 * was built for Node (fs, the shipped wasm, Rapier -compat), so no module outside
 * it — app code, the sim, a component — may import it; only tests, itself and the
 * entries in HEADLESS_IMPORTERS (each with its reason).
 *
 * The league service (#660 B), server/, is outside src/ and runs the harness as it is. Of src/ it
 * may import src/sim/headless/ and src/systems/runRecord/ only (SERVER_ALLOW aside), so what a
 * verification means is decided in the harness and never re-made on the server. Its HTTP process
 * (server/src/) runs on Node's type stripping and holds no sim: what it loads of src/ at run time
 * is the leaf modules in SERVER_RUNTIME; the harness runs in the bundled worker. Nothing in src/
 * may import server/.
 *
 * Headless sim (#556 A, #577 A.1). The gameplay step must run in Node with no React app
 * (the headless campaign), so the modules SimCore steps — everything under
 * sim/, every `*SimSystem.ts`, the vehicle steps (`vehicles/<v>/hooks/*Step.ts`),
 * their runtimes (`vehicles/<v>/hooks/*Runtime.ts`) and the vehicles' plain state
 * and camera modules (`vehicles/<v>/*PhysicsState.ts`, `*CameraSync.ts`) — may not import React, the Zustand store (`systems/GameState`), hooks/,
 * components/ (a sibling in the file's own folder aside), ui/, a `.tsx` module
 * or audio playback. They read the run through `ctx.game` and emit cues on
 * `gameEvents` instead. Two checks:
 *   - direct: those files' own imports (every edge, as above);
 *   - runtime closure: from the SimCore entries below, every module Node would
 *     actually load (type-only edges are erased, so they do not count) — a
 *     helper two hops down that imports the store breaks a headless run as
 *     surely as the step itself. Known debts go in CLOSURE_ALLOW with a reason.
 *
 * Pilot observation (#577 C.1). A pilot's policy (every module in src/sim/headless/pilots/ but
 * the plumbing in PILOT_PLUMBING) decides from a `PilotView`: what a player perceives. So a
 * policy may import only the view's types and the pilots beside it, the input button bits, math/,
 * and the two perceivable shapes it reads (the centreline frames, the HUD's live hazards) — never
 * the solver, the world, the store, a vehicle step or the run itself (types included). A pilot
 * that reads the water grid or the hull's contacts would be a ruler no player could match.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = join(root, 'src');

const RULES = [
  { from: 'terrain', banned: ['components', 'vehicles', 'experience', 'hooks', 'ui', 'director', 'race', 'bench'] },
  { from: 'systems', banned: ['components', 'vehicles', 'director', 'race', 'bench'] },
  { from: 'physics', banned: ['components', 'vehicles', 'experience', 'director', 'race', 'bench'] },
  { from: 'sim', banned: ['components', 'vehicles', 'experience', 'director', 'race', 'bench'] },
  { from: 'vehicles', banned: ['director', 'race', 'bench'] },
  { from: 'assets', banned: ['components', 'vehicles', 'experience', 'ui'] },
  { from: 'math', onlyWithin: ['math'] },
  { from: 'constants', onlyWithin: ['constants', 'configs'] },
];

/** Targets any layer may import (repo-relative), each with its reason. */
const LAYER_ALLOW = new Set([
  // The one `VehicleKind` declaration (#656 D.2): a leaf with no imports of its own, so
  // importing it reaches no vehicle code.
  'src/vehicles/vehicleKind.ts',
  // The vehicle table (#659 A): data only, its two imports are types.
  'src/vehicles/registry.ts',
]);

/** Files the headless-sim rule covers (repo-relative). */
const HEADLESS_DIR = 'src/sim/headless/';
const isSimFile = (rel) =>
  (rel.startsWith('src/sim/') && !rel.startsWith(HEADLESS_DIR)) ||
  /SimSystem\.ts$/.test(rel) ||
  /^src\/vehicles\/[^/]+\/hooks\/[^/]*(Step|Runtime)\.ts$/.test(rel) ||
  /^src\/vehicles\/[^/]+\/[^/]*(PhysicsState|CameraSync)\.ts$/.test(rel);

/** Runtime-closure entries: the modules a headless run steps. */
const SIM_CLOSURE_ENTRIES = [
  'src/sim/core/SimCore.ts',
  'src/physics/rapierWorldSimSystem.ts',
  'src/vehicles/RunnerVehicle/runnerSimSystem.ts',
  'src/vehicles/RunnerVehicle/runnerCameraSync.ts',
  'src/vehicles/RaftVehicle/raftSimSystem.ts',
  'src/vehicles/RaftVehicle/raftCameraSync.ts',
  'src/systems/vehicle/vehicleTunerSimSystem.ts',
  'src/systems/water/vortexSimSystem.ts',
  // Not waterSimSystem.ts yet: sweHostRouting.ts reads the player's segment from the store, not ctx.
  'src/systems/water/splashSimSystem.ts',
  'src/experience/outOfBoundsSimSystem.ts',
  'src/systems/weather/weatherSimSystem.ts',
  'src/systems/sky/skySimSystem.ts',
  'src/systems/map/chunkBiomeSystem.ts',
  'src/systems/gameplay/gameplaySimSystem.ts',
  'src/systems/journey/survivalSystem.ts',
  'src/systems/hazards/hazardSimSystem.ts',
];

/** Closure edges allowed for now: `from → to` (repo-relative), each with its reason. */
const CLOSURE_ALLOW = new Map([
  [
    'src/input/InputHub.ts -> zustand',
    'hazardSimSystem → hazardLog → ghost/GhostRecorder → InputHub, whose device-status store is a zustand hook; ' +
      '#556 B gives the ghost recorder the frame through ctx instead',
  ],
]);

/**
 * Pilot policies: src/sim/headless/pilots/ minus the plumbing that builds the view and drives the
 * run. `forkSight.ts` is part of the view: it bends the pool a pilot sees toward the gate the run's
 * own list names, and gives the policy nothing of the channels behind either (#684).
 */
const PILOTS_DIR = 'src/sim/headless/pilots/';
const PILOT_PLUMBING = new Set(['pilot.ts', 'forkSight.ts', 'runUntil.ts', 'ghost.ts', 'registry.ts']);
/** What a policy may import (repo-relative prefixes or files). */
const PILOT_ALLOWED = [
  PILOTS_DIR,
  'src/sim/headless/createHeadlessRun.ts', // `import type { HeadlessRun }`: a factory's argument, handed to createPilot unread
  'src/input/InputFrame.ts',
  'src/math/',
  'src/systems/map/segmentFrames.ts',
  'src/systems/hazards/hazardLive.ts',
];

const BANNED_SIM_PACKAGES = /^(react|react-dom|zustand)$|^@react-three\//;

/** Why a target (repo-relative path) is off-limits to sim code, or null. */
function simBan(fromRel, targetRel) {
  if (targetRel === 'src/systems/GameState.ts') return 'the Zustand store (read ctx.game)';
  if (targetRel.startsWith('src/hooks/')) return 'hooks/ (React)';
  if (targetRel.startsWith('src/ui/')) return 'ui/';
  if (targetRel === 'src/systems/audio/AudioSystem.ts' || /^src\/vehicles\/[^/]+\/audio\.ts$/.test(targetRel)) {
    return 'audio playback (emit a vehicle cue)';
  }
  if (targetRel.startsWith('src/components/') && dirname(targetRel) !== dirname(fromRel)) return 'components/';
  if (targetRel.endsWith('.tsx')) return 'a .tsx module (React)';
  return null;
}

const IMPORT_RE =
  /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

/** Value (runtime) edges only: `import type` / `export type` are erased. */
const RUNTIME_IMPORT_RE =
  /(?:import|export)\s+(?!type\s)(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

const isExempt = (rel) =>
  /\.(test|spec)\.tsx?$/.test(rel) || rel.includes('/__tests__/') || rel.includes('/__mocks__/');

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, acc);
    else if (/\.tsx?$/.test(name) && !name.endsWith('.d.ts')) acc.push(full);
  }
  return acc;
}

function resolveSpec(fromFile, spec) {
  if (!spec.startsWith('.')) return null; // packages are not layers
  return resolveRelative(fromFile, spec);
}

function resolveRelative(fromFile, spec) {
  const base = resolve(dirname(fromFile), spec.split('?')[0]);
  for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
    if (existsSync(c) && statSync(c).isFile()) return c;
  }
  return base;
}

/** First path segment under src/ ('' for a root module like src/App.tsx). */
const layerOf = (abs) => {
  const rel = relative(srcDir, abs).split('\\').join('/');
  if (rel.startsWith('..')) return null;
  return rel.includes('/') ? rel.slice(0, rel.indexOf('/')) : '';
};

const violations = [];
for (const file of walk(srcDir)) {
  const rel = relative(root, file).split('\\').join('/');
  if (isExempt(rel)) continue;
  const layer = layerOf(file);
  // The campaign harness may import any layer (see the header); who imports it is checked below.
  const rules = rel.startsWith(HEADLESS_DIR) ? [] : RULES.filter((r) => r.from === layer);
  if (rules.length === 0) continue;
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(IMPORT_RE)) {
    const spec = m[1] ?? m[2];
    const target = resolveSpec(file, spec);
    if (!target) continue;
    const targetLayer = layerOf(target);
    if (targetLayer === null) continue;
    if (LAYER_ALLOW.has(relative(root, target).split('\\').join('/'))) continue;
    for (const rule of rules) {
      const bad = rule.banned
        ? rule.banned.includes(targetLayer)
        : !rule.onlyWithin.includes(targetLayer);
      if (bad) violations.push(`${rel}: '${spec}' (${layer}/ → ${targetLayer || 'src root'}/)`);
    }
  }
}

const relOf = (abs) => relative(root, abs).split('\\').join('/');

/** The visual water field's modules (#595 C): render-only, never imported by a layer the sim steps. */
const WATER_FIELD_MODULE = /^src\/rendering\/compute\/waterField[^/]*\.ts$/;
const SIM_LAYERS = ['systems', 'physics', 'sim', 'vehicles', 'terrain'];
for (const file of walk(srcDir)) {
  const rel = relOf(file);
  if (isExempt(rel) || !SIM_LAYERS.includes(layerOf(file) ?? '')) continue;
  for (const m of readFileSync(file, 'utf8').matchAll(IMPORT_RE)) {
    const spec = m[1] ?? m[2];
    if (!spec.startsWith('.')) continue;
    if (WATER_FIELD_MODULE.test(relOf(resolveRelative(file, spec)))) {
      violations.push(`${rel}: '${spec}' (the visual water field is render-only: no sim layer may import it)`);
    }
  }
}

/**
 * App modules allowed to import the harness, and why. Each runs it off the main thread and
 * hands it what Node would read from disk (the WASM module); nativeNode.ts stays Node-only.
 */
const HEADLESS_IMPORTERS = new Map([
  [
    'src/workshop/verify/verifyRiver.worker.ts',
    "Verify river (#611 B): the novice pilot over the Workshop's draft in a worker, on the WASM the worker loads itself",
  ],
  [
    'src/sim/thread/simThreadHost.ts',
    'the one-sim-thread spike (#661 A, `?simThread=1`): the whole run on the sim worker, on the WASM that worker holds',
  ],
  [
    'src/sim/thread/simThreadProtocol.ts',
    "type only: the page sends the sim thread the headless entry's own options",
  ],
]);

// The Node-only campaign harness is imported by tests alone (any layer, every edge kind).
for (const file of walk(srcDir)) {
  const rel = relOf(file);
  if (isExempt(rel) || rel.startsWith(HEADLESS_DIR) || HEADLESS_IMPORTERS.has(rel)) continue;
  for (const m of readFileSync(file, 'utf8').matchAll(IMPORT_RE)) {
    const spec = m[1] ?? m[2];
    if (!spec.startsWith('.')) continue;
    if (relOf(resolveRelative(file, spec)).startsWith(HEADLESS_DIR)) {
      violations.push(`${rel}: '${spec}' (the Node-only campaign harness, src/sim/headless/, is imported by tests alone)`);
    }
  }
}

// The league service: what server/ may reach, and that nothing in src/ reaches it.
const SERVER_DIR = join(root, 'server');
const SERVER_REACH = [HEADLESS_DIR, 'src/systems/runRecord/'];
/** Other src/ modules the service may import, each with its reason. */
const SERVER_ALLOW = new Set([
  // Generated from run.schema.json: a function with no imports, the league's one payload validator.
  'src/formats/run.validate.ts',
]);
/** What the HTTP process loads of src/ at run time: leaves whose own imports are types. */
const SERVER_RUNTIME = new Set(['src/formats/run.validate.ts', 'src/systems/runRecord/leagueContract.ts']);
const serverFiles = ['src', 'verifier', 'scripts']
  .map((dir) => join(SERVER_DIR, dir))
  .filter((dir) => existsSync(dir))
  .flatMap((dir) => walk(dir));
for (const file of serverFiles) {
  const rel = relOf(file);
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(IMPORT_RE)) {
    const spec = m[1] ?? m[2];
    if (!spec.startsWith('.')) continue;
    const target = relOf(resolveRelative(file, spec));
    if (!target.startsWith('src/') || SERVER_ALLOW.has(target) || SERVER_REACH.some((ok) => target.startsWith(ok))) continue;
    violations.push(`${rel}: '${spec}' (server/ reaches src/sim/headless/ and src/systems/runRecord/ only)`);
  }
  if (!rel.startsWith('server/src/')) continue;
  for (const m of text.matchAll(RUNTIME_IMPORT_RE)) {
    const spec = m[1] ?? m[2];
    if (!spec.startsWith('.')) continue;
    const target = relOf(resolveRelative(file, spec));
    if (target.startsWith('src/') && !SERVER_RUNTIME.has(target)) {
      violations.push(`${rel}: '${spec}' (the league's HTTP process loads no sim code: import the type, or run it in the verifier worker)`);
    }
  }
}
for (const rel of SERVER_RUNTIME) {
  const file = join(root, rel);
  for (const m of readFileSync(file, 'utf8').matchAll(RUNTIME_IMPORT_RE)) {
    violations.push(`${rel}: '${m[1] ?? m[2]}' (Node runs this file as it is for the league service: it may import types only)`);
  }
}
for (const file of walk(srcDir)) {
  for (const m of readFileSync(file, 'utf8').matchAll(IMPORT_RE)) {
    const spec = m[1] ?? m[2];
    if (spec.startsWith('.') && relOf(resolveRelative(file, spec)).startsWith('server/')) {
      violations.push(`${relOf(file)}: '${spec}' (src/ never imports the league service; shared shapes live in runRecord/leagueContract.ts)`);
    }
  }
}

// Headless sim, direct imports.
const simDirect = [];
for (const file of walk(srcDir)) {
  const rel = relOf(file);
  if (isExempt(rel) || !isSimFile(rel)) continue;
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(IMPORT_RE)) {
    const spec = m[1] ?? m[2];
    if (!spec.startsWith('.')) {
      if (BANNED_SIM_PACKAGES.test(spec)) simDirect.push(`${rel}: '${spec}' (React / the store's zustand)`);
      continue;
    }
    const why = simBan(rel, relOf(resolveRelative(file, spec)));
    if (why) simDirect.push(`${rel}: '${spec}' (${why})`);
  }
}

// Pilot observation: a policy imports only what a player perceives (#577 C.1).
const pilotLeaks = [];
for (const file of walk(join(root, PILOTS_DIR))) {
  const rel = relOf(file);
  if (isExempt(rel) || PILOT_PLUMBING.has(rel.slice(PILOTS_DIR.length))) continue;
  for (const m of readFileSync(file, 'utf8').matchAll(IMPORT_RE)) {
    const spec = m[1] ?? m[2];
    if (!spec.startsWith('.')) {
      pilotLeaks.push(`${rel}: '${spec}' (a package)`);
      continue;
    }
    const targetRel = relOf(resolveRelative(file, spec));
    if (!PILOT_ALLOWED.some((ok) => targetRel === ok || (ok.endsWith('/') && targetRel.startsWith(ok)))) {
      pilotLeaks.push(`${rel}: '${spec}' (${targetRel})`);
    }
  }
}
// The run handle a factory takes must stay unread: it is for createPilot alone.
for (const file of walk(join(root, PILOTS_DIR))) {
  const rel = relOf(file);
  if (isExempt(rel) || PILOT_PLUMBING.has(rel.slice(PILOTS_DIR.length))) continue;
  const text = readFileSync(file, 'utf8');
  if (/\brun\.(?!ctx\b)[a-zA-Z_]/.test(text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''))) {
    pilotLeaks.push(`${rel}: reads the run (\`run.<field>\`); decide from the PilotView`);
  }
}

// Headless sim, runtime closure from the entries.
const simClosure = [];
const usedAllow = new Set();
const seen = new Map(); // abs → parent abs (for the chain)
const queue = [];
for (const entry of SIM_CLOSURE_ENTRIES) {
  const abs = join(root, entry);
  if (!existsSync(abs)) {
    simClosure.push(`${entry}: listed in SIM_CLOSURE_ENTRIES but missing`);
    continue;
  }
  if (!seen.has(abs)) {
    seen.set(abs, null);
    queue.push(abs);
  }
}
const chainOf = (abs) => {
  const chain = [];
  for (let at = abs; at; at = seen.get(at)) chain.unshift(relOf(at).replace(/^src\//, ''));
  return chain.join(' -> ');
};
while (queue.length > 0) {
  const file = queue.shift();
  const rel = relOf(file);
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(RUNTIME_IMPORT_RE)) {
    const spec = m[1] ?? m[2];
    if (!spec.startsWith('.')) {
      if (!BANNED_SIM_PACKAGES.test(spec)) continue;
      const key = `${rel} -> ${spec}`;
      if (CLOSURE_ALLOW.has(key)) usedAllow.add(key);
      else simClosure.push(`${chainOf(file)} -> '${spec}'`);
      continue;
    }
    const target = resolveRelative(file, spec);
    const targetRel = relOf(target);
    const why = simBan(rel, targetRel);
    if (why) {
      const key = `${rel} -> ${targetRel}`;
      if (CLOSURE_ALLOW.has(key)) usedAllow.add(key);
      else simClosure.push(`${chainOf(file)} -> ${targetRel.replace(/^src\//, '')} (${why})`);
      continue;
    }
    if (!existsSync(target) || seen.has(target)) continue;
    seen.set(target, file);
    queue.push(target);
  }
}
for (const key of CLOSURE_ALLOW.keys()) {
  if (!usedAllow.has(key)) simClosure.push(`CLOSURE_ALLOW entry no longer needed (remove it): ${key}`);
}

let failed = false;
if (violations.length > 0) {
  failed = true;
  console.error('[dependency-direction] Imports that point up the layer stack:');
  for (const v of violations) console.error(`  - ${v}`);
  console.error('  See the rules at the top of scripts/check-dependency-direction.mjs.');
}
if (simDirect.length > 0 || simClosure.length > 0) {
  failed = true;
  console.error('[dependency-direction] Sim code that a headless run could not load (#556 A):');
  for (const v of simDirect) console.error(`  - ${v}`);
  for (const v of simClosure) console.error(`  - closure: ${v}`);
  console.error('  Read the run through ctx.game, emit a gameEvents cue for presentation;');
  console.error('  see "Headless sim" at the top of scripts/check-dependency-direction.mjs.');
}
if (pilotLeaks.length > 0) {
  failed = true;
  console.error('[dependency-direction] Pilot policies that see more than a player (#577 C.1):');
  for (const v of pilotLeaks) console.error(`  - ${v}`);
  console.error('  Add what the pilot needs to PilotView (pilots/pilot.ts), from what a player perceives;');
  console.error('  see "Pilot observation" at the top of scripts/check-dependency-direction.mjs.');
}
if (failed) process.exit(1);
console.log(
  `[dependency-direction] ok — ${RULES.length} layer rules, no upward imports; ` +
    `league service: ${serverFiles.length} files within its reach; ` +
    `headless sim: ${seen.size} modules from ${SIM_CLOSURE_ENTRIES.length} entries, none React / store / audio.`,
);
