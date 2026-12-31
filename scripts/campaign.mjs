#!/usr/bin/env node
/**
 * pnpm campaign — the balance lab (#577 E).
 *
 * Runs headless runs (src/sim/headless/report/runReport.ts) over a matrix of maps × pilots ×
 * launch hours × seeds, fanned out over `worker_threads`, and prints a table: finish rate,
 * median / best time, deaths and the deadliest segments. Every run is deterministic, so a table
 * before and after a gameplay change is the change's measured effect.
 *
 *   pnpm campaign --map all --pilot racer,novice
 *   pnpm campaign --map hydro --pilot cautious --sweep hour=0..23
 *   pnpm campaign --map meander --pilot racer --set MOVEMENT.SLIDE_SPEED_BOOST=1.2 --seeds 3
 *   pnpm campaign --baselines            # every committed baseline, compared, and the balance rules
 *                                        # (exit 1 on a diff or a broken rule; BALANCE.md, "Acceptance")
 *   pnpm campaign --baselines --write    # re-record them: every map × vehicle × pilot at 06, 14, 18
 *                                        # (a deliberate act in a gameplay PR)
 *   pnpm campaign --verify run.wsrun     # re-simulate a recorded run from its inputs and check its claim:
 *                                        # finish, splits, SWE checksums, final pose (exit 1 unless verified;
 *                                        # docs/reference/RUN_RECORD.md)
 *   pnpm campaign --verify run.wsrun --river my.wsriver   # the same, for a run on a player's river
 *   pnpm campaign --sim-fingerprint --write  # refresh the gameplay tables' fingerprint a page's .wsrun
 *                                        # claims (src/experience/simFingerprint.generated.ts; --baselines
 *                                        # --write refreshes it too)
 *   pnpm campaign --record-route --write # re-record verification/fixtures/runs/*.wsrun, the runs the
 *                                        # cross-arch CI job verifies (--baselines --write does it too)
 *   pnpm campaign --expedition --seeds 200  # every reach an expedition can draw, on N seeds: the validators over
 *                                        # all of them, then the novice down one per seed and depth, against the
 *                                        # finish-rate floors (exit 1 under one; docs/reference/EXPEDITION.md)
 *   pnpm campaign --expedition --script run.json  # twenty minutes of one, as an input script the page plays
 *                                        # (verification/perf_trace_expedition.mjs)
 *   pnpm campaign --expedition --whole --seeds 4  # whole expeditions until warmth or time is gone: how deep they get
 *
 * Options:
 *   --map <ids|all>         maps (default all)
 *   --pilot <names|all>     cautious, centreline, racer, novice (default cautious,racer,novice); on a boat
 *                           the same names are paddlers (src/sim/headless/pilots/raft.ts, kayak.ts)
 *   --vehicle <v|all>       runner, raft, kayak, or all (default: each map's own — the raft on the delta,
 *                           the runner elsewhere; all = every vehicle the baselines cover on the map)
 *   --hour <n>              launch hour (default 18); --sweep hour=A..B runs each hour in A..B
 *   --seeds <n>             seed indices 0..n-1 per cell for a seeded pilot (the novice's noise; default 1);
 *                           a deterministic pilot runs once per cell whatever --seeds says
 *   --set KEY=VALUE         override a tunable for every run (repeatable; report/tunables.ts)
 *   --max-frames <n>        per-run cap (default 60000)
 *   --workers <n>           worker threads (default: available cores, capped by the job count)
 *   --json                  print the reports as JSON instead of the table
 *   --out <dir>             write every report (and summary.md / summary.json) there
 *   --ghosts                with --out: also write each run's .wsghost (plays in the browser with ?replay=)
 *   --baselines [--write]   run / re-record verification/campaign-baselines/
 *   --verify <file.wsrun>   verify one run record (with --json: the verification as JSON); no workers
 *   --river <file.wsriver>  with --verify: the player's river the record names (it holds only the river's hash)
 *   --expedition            --seeds, --pilot (one; default novice), --vehicle (default all, in turn), --workers, --json, --out
 *   --from-seed <n>         with --expedition: the first seed (default 0), to run a wide sweep in parts
 *   --depths <A..B>         with --expedition: the depths to run (default 1..10)
 *   --whole                 with --expedition: whole runs from the launch, one per seed and vehicle
 *   --script <file>         with --expedition: record the racer's run for the page; --seconds <n> of it (default 1200)
 *   --sim-fingerprint       print the gameplay tables' fingerprint; with --write, write it for the page
 *
 * TypeScript is loaded with vite-node over the repo's vite config — the loader vitest uses for
 * `pnpm test:campaign` — so a campaign run and a campaign test run the same modules.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const JOB_MODULE = 'src/sim/headless/campaign/campaignJob.ts';
const BASELINE_DIR = join(root, 'verification/campaign-baselines');
const SIM_FINGERPRINT_FILE = join(root, 'src/experience/simFingerprint.generated.ts');
const ROUTE_SCRIPTS = join(root, 'verification/fixtures/input');
const ROUTE_RECORDS = join(root, 'verification/fixtures/runs');

/** vite-node over the repo's vite config: `import('<ts>')` in plain Node. */
async function loadTs(path) {
  const { createServer } = await import('vite');
  const { ViteNodeServer } = await import('vite-node/server');
  const { ViteNodeRunner } = await import('vite-node/client');
  process.env.WATERSHED_NODE_RUN = '1'; // vite.config.ts's rapierWasmPlugin: read the wasm from disk
  const server = await createServer({
    root,
    configFile: join(root, 'vite.config.ts'),
    logLevel: 'error',
    server: { hmr: false, watch: null, preTransformRequests: false },
    optimizeDeps: { noDiscovery: true, include: [] },
    clearScreen: false,
  });
  await server.pluginContainer.buildStart({});
  // As vitest.config.ts: the emscripten glue loads as Node loads it (its own `new URL(…, import.meta.url)`).
  // Rapier's package is bundler-only ESM: it goes through the config's rapierWasmPlugin.
  const node = new ViteNodeServer(server, {
    deps: { inline: [/rapier3d-deterministic/], external: [/watershed_native\.js$/, /node_modules/] },
  });
  const runner = new ViteNodeRunner({
    root: server.config.root,
    base: server.config.base,
    fetchModule: (id) => node.fetchModule(id),
    resolveId: (id, importer) => node.resolveId(id, importer),
  });
  const mod = await runner.executeFile(join(root, path));
  return { mod, close: () => server.close() };
}

// ─── Worker ────────────────────────────────────────────────────────────────
if (!isMainThread) {
  const { mod } = await loadTs(JOB_MODULE);
  parentPort.on('message', async (msg) => {
    if (msg.type === 'stop') process.exit(0);
    try {
      const report = await mod.runJob(msg.spec);
      parentPort.postMessage({ type: 'report', id: msg.id, report });
    } catch (error) {
      parentPort.postMessage({ type: 'error', id: msg.id, error: String(error?.stack ?? error) });
    }
  });
  parentPort.postMessage({ type: 'ready' });
} else {
  await main();
}

function parseArgs(argv) {
  const opts = { set: {}, map: 'all', pilot: 'cautious,racer,novice', hour: 18, seeds: 1, json: false, write: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    switch (a) {
      case '--map': opts.map = next(); break;
      case '--vehicle': opts.vehicle = next(); break;
      case '--pilot': opts.pilot = opts.pilotGiven = next(); break;
      case '--hour': opts.hour = Number(next()); break;
      case '--seeds': opts.seeds = Math.max(1, Math.floor(Number(next()))); break;
      case '--max-frames': opts.maxFrames = Math.floor(Number(next())); break;
      case '--workers': opts.workers = Math.max(1, Math.floor(Number(next()))); break;
      case '--out': opts.out = resolve(next()); break;
      case '--json': opts.json = true; break;
      case '--ghosts': opts.ghosts = true; break;
      case '--baselines': opts.baselines = true; break;
      case '--write': opts.write = true; break;
      case '--verify': opts.verify = resolve(next()); break;
      case '--river': opts.river = resolve(next()); break;
      case '--record-route': opts.recordRoute = true; break;
      case '--sim-fingerprint': opts.simFingerprint = true; break;
      case '--expedition': opts.expedition = true; break;
      case '--whole': opts.whole = true; break;
      case '--script': opts.script = resolve(next()); break;
      case '--seconds': opts.seconds = Math.max(60, Math.floor(Number(next()))); break;
      case '--from-seed': opts.fromSeed = Math.max(0, Math.floor(Number(next()))); break;
      case '--depths': {
        const m = /^(\d+)(?:\.\.(\d+))?$/.exec(next());
        if (!m) throw new Error('--depths takes A or A..B');
        opts.depths = [Number(m[1]), Number(m[2] ?? m[1])];
        break;
      }
      case '--sweep': {
        const m = /^hour=(\d+)\.\.(\d+)$/.exec(next());
        if (!m) throw new Error('--sweep takes hour=A..B');
        opts.sweep = [Number(m[1]), Number(m[2])];
        break;
      }
      case '--set': {
        const [key, value] = next().split('=');
        if (!key || value === undefined || !Number.isFinite(Number(value))) throw new Error(`--set KEY=NUMBER, got '${argv[i]}'`);
        opts.set[key] = Number(value);
        break;
      }
      case '-h':
      case '--help':
        opts.help = true;
        break;
      default:
        throw new Error(`unknown option ${a} (--help)`);
    }
  }
  return opts;
}

function readBaselines() {
  if (!existsSync(BASELINE_DIR)) return [];
  return readdirSync(BASELINE_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => ({ file: f, baseline: JSON.parse(readFileSync(join(BASELINE_DIR, f), 'utf8')) }));
}

/** The default baseline matrix: every map × its vehicles × the three reference pilots × the baseline hours (06, 14, 18). */
function baselineMatrix(job) {
  const specs = [];
  for (const map of job.campaignMaps()) {
    for (const vehicle of job.campaignVehicles(map)) {
      for (const pilot of ['cautious', 'racer', 'novice']) for (const launchHour of job.BASELINE_HOURS) specs.push({ map, vehicle, pilot, launchHour });
    }
  }
  return specs;
}

/** The balance rules over a baseline set (#617 C.2 / D.3); sets the exit code on a break. */
function checkBalance(job, baselines) {
  const broken = job.balanceRules(baselines);
  if (broken.length) {
    console.error(`\n[campaign] ${broken.length} balance rule(s) broken (docs/reference/BALANCE.md, "Acceptance"):`);
    for (const line of broken) console.error(`  - ${line}`);
    process.exitCode = 1;
  } else {
    console.error(`[campaign] balance rules hold over ${baselines.length} baselines`);
  }
  return broken;
}

/** The vehicles `--vehicle` asks for on `map`. */
function vehiclesFor(job, map, flag) {
  if (flag === undefined) return [job.defaultHeadlessVehicle(map)];
  if (flag === 'all') return job.campaignVehicles(map);
  const list = flag.split(',');
  const kinds = job.vehicleKinds();
  for (const v of list) if (!kinds.includes(v)) throw new Error(`unknown vehicle '${v}' (${kinds.join(', ')}, all)`);
  return list;
}

async function runPool(specs, workers, onDone) {
  const reports = new Array(specs.length);
  let next = 0;
  let failed = null;
  const url = pathToFileURL(fileURLToPath(import.meta.url));
  await Promise.all(
    Array.from({ length: workers }, () => new Promise((resolveWorker, rejectWorker) => {
      const worker = new Worker(url);
      const feed = () => {
        if (failed || next >= specs.length) {
          worker.postMessage({ type: 'stop' });
          return;
        }
        const id = next++;
        worker.postMessage({ type: 'run', id, spec: specs[id] });
      };
      worker.on('message', (msg) => {
        if (msg.type === 'ready') return feed();
        if (msg.type === 'error') {
          failed = new Error(`${JSON.stringify(specs[msg.id])}\n${msg.error}`);
          worker.postMessage({ type: 'stop' });
          return;
        }
        reports[msg.id] = msg.report;
        onDone(msg.report);
        feed();
      });
      worker.on('error', rejectWorker);
      worker.on('exit', () => (failed ? rejectWorker(failed) : resolveWorker()));
    })),
  );
  return reports;
}

/** The fingerprint a page's `.wsrun` claims, rewritten from the live tables (simTunables.test.ts checks it). */
function writeSimFingerprint(job) {
  const value = job.simFingerprint();
  const before = existsSync(SIM_FINGERPRINT_FILE) ? readFileSync(SIM_FINGERPRINT_FILE, 'utf8') : '';
  const text = before.replace(/SIM_FINGERPRINT = '[0-9a-f]{8}'/, `SIM_FINGERPRINT = '${value}'`);
  if (!/SIM_FINGERPRINT = '[0-9a-f]{8}'/.test(before)) throw new Error(`${SIM_FINGERPRINT_FILE} has no SIM_FINGERPRINT line to rewrite`);
  if (text !== before) writeFileSync(SIM_FINGERPRINT_FILE, text);
  console.error(`[campaign] SIM_FINGERPRINT ${value}${text === before ? ' (unchanged)' : ' (written)'}`);
}

function recordRouteText(job, { name, script }) {
  return job.recordRouteJob(name, JSON.parse(readFileSync(join(ROUTE_SCRIPTS, `${script}.json`), 'utf8')));
}

/** The routes' records (#657 D.3, #684): the committed runs every CPU must re-simulate to the bit. */
async function writeRoutes(job) {
  mkdirSync(ROUTE_RECORDS, { recursive: true });
  for (const route of job.recordedRoutes()) {
    const text = await recordRouteText(job, route);
    const file = join(ROUTE_RECORDS, `${route.record}.wsrun`);
    writeFileSync(file, text.endsWith('\n') ? text : `${text}\n`);
    console.error(`[campaign] wrote ${file}`);
  }
}

/** `--expedition --script`: a long run the page can play, on the first river its pilot lasts that long on. */
async function expeditionScript(job, opts) {
  const seconds = opts.seconds ?? 1200;
  for (let seed = 1; ; seed += 1) {
    try {
      const recorded = await job.expeditionScriptJob(seed, seconds);
      writeFileSync(opts.script, `${JSON.stringify(recorded)}\n`);
      console.error(`[campaign] river ${seed}: ${seconds} s to depth ${recorded.depth}, ${recorded.wipeouts} wipeouts → ${opts.script}`);
      return;
    } catch (error) {
      if (seed >= 8) throw error;
      console.error(`[campaign] ${error.message}`);
    }
  }
}

/** `--expedition`: the sweep over what the generator draws; exit 1 on an invalid reach or a missed floor. */
async function expedition(job, opts) {
  const vehicles = opts.vehicle === undefined || opts.vehicle === 'all' ? job.vehicleKinds() : opts.vehicle.split(',');
  for (const v of vehicles) if (!job.vehicleKinds().includes(v)) throw new Error(`unknown vehicle '${v}' (${job.vehicleKinds().join(', ')}, all)`);
  const pilot = opts.pilotGiven ?? 'novice';
  if (!job.isPilotName(pilot)) throw new Error(`--expedition runs one pilot, not '${pilot}'`);
  const sweep = { seeds: opts.seeds, fromSeed: opts.fromSeed ?? 0, depths: opts.depths ?? [1, 10], vehicles, pilot, whole: opts.whole === true };
  const { reaches, problems } = job.invalidReaches(sweep);
  console.error(`[campaign] ${reaches} reaches of ${sweep.seeds} seeds: ${problems.length ? `${problems.length} validator finding(s)` : 'all valid'}`);
  for (const line of problems) console.error(`  - ${line}`);
  if (problems.length) process.exitCode = 1;

  const specs = job.expeditionSpecs(sweep);
  const workers = Math.min(opts.workers ?? availableParallelism(), specs.length);
  const started = Date.now();
  let done = 0;
  const reports = await runPool(specs, workers, (r) => {
    done += 1;
    const [first] = r.expedition.reaches;
    const what = sweep.whole ? `depth ${r.expedition.depth}, ${r.expedition.over ?? r.stop} after ${Math.round(r.steps / 60)}s` : `d${first.depth} ${first.character} ${r.expedition.over ?? r.stop} ${Math.round(r.steps / 60)}s`;
    console.error(`[campaign] ${done}/${specs.length} s${r.seedIndex} ${r.vehicle} ${what}, ${r.deaths.length} deaths (${r.simPerWall}× real time)`);
  });
  const table = sweep.whole ? job.wholeTable(reports, vehicles) : job.expeditionTable(reports, vehicles);
  const unfinished = sweep.whole ? [] : job.unfinishedReaches(reports);
  const broken = sweep.whole ? [] : job.brokenFloors(reports);
  if (opts.out) {
    mkdirSync(opts.out, { recursive: true });
    writeFileSync(join(opts.out, 'expedition.json'), `${JSON.stringify(reports, null, 1)}\n`);
    writeFileSync(join(opts.out, 'summary.md'), `${table}\n`);
  }
  if (opts.json) console.log(JSON.stringify(reports, null, 2));
  else console.log(`\n${table}\n${unfinished.length ? `\nNot finished:\n${unfinished.map((l) => `  - ${l}`).join('\n')}\n` : ''}\n${specs.length} runs in ${((Date.now() - started) / 1000).toFixed(1)} s wall`);
  for (const line of broken) console.error(`[campaign] ${line}`);
  if (broken.length) process.exitCode = 1;
}

/** `--verify`: one record, re-simulated on this thread; exit 1 unless the claim is reproduced. */
async function verify(job, opts) {
  if (!existsSync(opts.verify)) throw new Error(`no such run record: ${opts.verify}`);
  if (opts.river && !existsSync(opts.river)) throw new Error(`no such river: ${opts.river}`);
  const verification = await job.verifyJob(readFileSync(opts.verify, 'utf8'), opts.river ? readFileSync(opts.river, 'utf8') : null);
  if (opts.json) console.log(JSON.stringify(verification, null, 2));
  else console.log(job.verificationReport(verification));
  if (verification.verdict !== 'verified') process.exitCode = 1;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    const text = readFileSync(fileURLToPath(import.meta.url), 'utf8');
    console.log(text.slice(text.indexOf('/**') + 3, text.indexOf('*/')).replace(/^ \* ?/gm, ''));
    return;
  }
  const { mod: job, close } = await loadTs(JOB_MODULE);
  try {
    if (opts.verify) {
      await verify(job, opts);
      return;
    }
    if (opts.expedition) {
      if (opts.script) await expeditionScript(job, opts);
      else await expedition(job, opts);
      return;
    }
    if (opts.simFingerprint) {
      if (opts.write) writeSimFingerprint(job);
      else console.log(job.simFingerprint());
      return;
    }
    if (opts.recordRoute) {
      if (opts.write) await writeRoutes(job);
      else for (const route of job.recordedRoutes()) console.log(await recordRouteText(job, route));
      return;
    }
    // A gameplay PR re-records the baselines; the page's claimed fingerprint and the cross-arch route go with them.
    if (opts.baselines && opts.write) {
      writeSimFingerprint(job);
      await writeRoutes(job);
    }
    let specs;
    let baselines = null;
    if (opts.baselines) {
      baselines = opts.write ? null : readBaselines();
      specs = opts.write ? baselineMatrix(job) : baselines.map((b) => b.baseline.spec);
      if (specs.length === 0) throw new Error(`no baselines in ${BASELINE_DIR} (record them with --baselines --write)`);
    } else {
      job.checkOverrides(opts.set);
      const maps = opts.map === 'all' ? job.campaignMaps() : opts.map.split(',');
      for (const m of maps) if (!job.knownMaps().includes(m)) throw new Error(`unknown map '${m}' (${job.knownMaps().join(', ')})`);
      const pilots = opts.pilot === 'all' ? job.campaignPilots() : opts.pilot.split(',');
      for (const p of pilots) if (!job.isPilotName(p)) throw new Error(`unknown pilot '${p}' (${job.campaignPilots().join(', ')})`);
      const hours = opts.sweep ? Array.from({ length: opts.sweep[1] - opts.sweep[0] + 1 }, (_, k) => opts.sweep[0] + k) : [opts.hour];
      specs = [];
      for (const map of maps) for (const vehicle of vehiclesFor(job, map, opts.vehicle)) for (const pilot of pilots) for (const launchHour of hours) for (let s = 0; s < (job.isSeededPilot(pilot) ? opts.seeds : 1); s += 1) {
        specs.push({
          map,
          vehicle,
          pilot,
          launchHour,
          seedIndex: s,
          ...(Object.keys(opts.set).length ? { overrides: opts.set } : {}),
          ...(opts.maxFrames ? { maxFrames: opts.maxFrames } : {}),
          ...(opts.ghosts ? { exportGhost: true } : {}),
        });
      }
    }

    const workers = Math.min(opts.workers ?? availableParallelism(), specs.length);
    const started = Date.now();
    let done = 0;
    if (!opts.json) console.error(`[campaign] ${specs.length} runs on ${workers} workers`);
    const reports = await runPool(specs, workers, (r) => {
      done += 1;
      if (!opts.json) {
        const what = r.finished ? `finished ${r.timeSec}s` : `${r.stop} at segment ${r.furthestSegment}`;
        console.error(`[campaign] ${String(done).padStart(String(specs.length).length)}/${specs.length} ${r.map}/${r.vehicle}/${r.pilot} h${r.launchHour} s${r.seedIndex}: ${what}, ${r.deaths.length} deaths (${r.simPerWall}× real time)`);
      }
    });
    const wallSec = (Date.now() - started) / 1000;
    const rows = job.summarize(reports);
    const table = job.summaryTable(rows);

    if (opts.out) {
      mkdirSync(opts.out, { recursive: true });
      for (const r of reports) {
        const stem = `${r.map}-${r.vehicle}-${r.pilot}-h${String(r.launchHour).padStart(2, '0')}-s${r.seedIndex}`;
        const { ghost, ...report } = r;
        if (ghost) writeFileSync(join(opts.out, `${stem}.wsghost`), ghost);
        writeFileSync(join(opts.out, `${stem}.json`), `${JSON.stringify(report, null, 2)}\n`);
      }
      writeFileSync(join(opts.out, 'summary.json'), `${JSON.stringify(rows, null, 2)}\n`);
      writeFileSync(join(opts.out, 'summary.md'), `${table}\n`);
    }

    if (opts.ghosts && !opts.out) console.error('[campaign] --ghosts needs --out <dir>; no ghost written');
    if (opts.json) console.log(JSON.stringify(reports.map(({ ghost: _ghost, ...r }) => r), null, 2));
    else console.log(`\n${table}\n\n${specs.length} runs in ${wallSec.toFixed(1)} s wall`);

    if (opts.baselines && opts.write) {
      mkdirSync(BASELINE_DIR, { recursive: true });
      // The matrix is the whole set: a file it no longer names (an old name, a dropped cell) goes.
      for (const stale of readBaselines()) rmSync(join(BASELINE_DIR, stale.file));
      const written = [];
      for (let i = 0; i < specs.length; i += 1) {
        const file = join(BASELINE_DIR, job.baselineName(specs[i]));
        const baseline = job.baselineOf(specs[i], reports[i]);
        written.push(baseline);
        writeFileSync(file, `${JSON.stringify(baseline, null, 2)}\n`);
      }
      console.error(`[campaign] wrote ${specs.length} baselines to ${BASELINE_DIR}`);
      const broken = checkBalance(job, written);
      if (opts.out) writeFileSync(join(opts.out, 'balance-rules.md'), broken.length ? `${broken.map((d) => `- ${d}`).join('\n')}\n` : 'Every balance rule holds.\n');
    } else if (baselines) {
      const broken = checkBalance(job, baselines.map((b) => b.baseline));
      if (opts.out) writeFileSync(join(opts.out, 'balance-rules.md'), broken.length ? `${broken.map((d) => `- ${d}`).join('\n')}\n` : 'Every balance rule holds.\n');
      const diffs = baselines.flatMap((b, i) => job.compareToBaseline(b.baseline, reports[i]));
      if (opts.out) writeFileSync(join(opts.out, 'baseline-diff.md'), diffs.length ? `${diffs.map((d) => `- ${d}`).join('\n')}\n` : 'No change against the committed baselines.\n');
      if (diffs.length) {
        console.error(`\n[campaign] ${diffs.length} change(s) against verification/campaign-baselines/:`);
        for (const d of diffs) console.error(`  - ${d}`);
        console.error('  A deliberate change re-records them in the same PR: pnpm campaign --baselines --write');
        process.exitCode = 1;
      } else {
        console.error(`[campaign] all ${baselines.length} baselines match`);
      }
    }
  } finally {
    await close();
  }
}
