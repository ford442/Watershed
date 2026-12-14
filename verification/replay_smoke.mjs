/**
 * replay_smoke.mjs — `?replay=<ghost>` reproduces a run: same splits, same water.
 *
 * Each run is recorded once and replayed: by default the runner on the meander (the input-smoke
 * fixture, gate segment 3 in 40 s). `REPLAY_SMOKE_RUNS=delta-raft` (or `meander,delta-raft`) adds
 * the raft on the delta (#617 A.3: `delta_raft_run.json`, gate segment 1 in 60 s, the main-thread
 * raft) — opt-in, because its browser replay is not yet deterministic (RUN_CASES).
 *
 * 1. Record: a scripted run (`?input=script:<fixture>`) until the gate segment's split lands; the run is
 *    saved as a `.wsghost` through the test API (`getGhostFile()` — the same
 *    file the results panel exports: poses, the v4 input track, launch hour,
 *    seed, vehicle and the day's conditions).
 * 2. Replay that ghost REPLAYS times, each in a fresh browser: `?replay=` boots
 *    straight into the ghost's river (no menu click) and its input track drives
 *    the runner on the fixed scripted clock.
 *
 * Gates (replay vs replay — the determinism contract):
 *   - identical split segments and tMs
 *   - identical hazard logs (#522 A: every hazard phase change and hit, on the
 *     ghost clock; empty on a map that authors no hazards)
 *   - identical vehicle-mode logs (#624 C: capsize, swim, reboard, portage on the SimCore step
 *     clock; empty on a runner run and on a raft run that stays aboard)
 *   - identical SWE state checksums at every split (and non-null: the run uses
 *     `quality=medium` so the field is on; a scripted or replay run always
 *     steps it on the main thread, in frame order — sweBackend `scripted-run`)
 *   - the gate segment's split exists
 *   - one more replay with the visual water field off (`?waterField=0`, #595 C A.2) agrees with
 *     replay 1 on all of the above: the field is render-only, so turning it off moves no split,
 *     no SWE checksum and no hazard (`REPLAY_SMOKE_FIELD_OFF=0` skips it)
 * The recorded run's own splits print beside them, advisory: the ghost stores
 * input per 10 Hz window, so a replay of a run need only be close to it, and
 * must be exact to every other replay.
 *
 * Usage:
 *   pnpm build && pnpm preview --host 127.0.0.1 --port 4173
 *   WATERSHED_URL=http://127.0.0.1:4173 pnpm test:replay-smoke
 *
 * Env:
 *   WATERSHED_URL               Base URL (default http://127.0.0.1:4173)
 *   REPLAY_SMOKE_RUNS           Runs, comma-separated (default meander; delta-raft is opt-in, below)
 *   INPUT_SCRIPT                The meander's recording script (default /verification/fixtures/input/meander_run.json)
 *   REPLAY_SMOKE_SECONDS        The meander's sim seconds per run (default 40)
 *   REPLAY_SMOKE_SPLIT_SEGMENT  The meander's gate segment (default 3)
 *   REPLAY_SMOKE_REPLAYS        Replays compared (default 2)
 *   REPLAY_SMOKE_QUALITY        `?quality=` for every run (default medium; SWE is off at low)
 *   REPLAY_SMOKE_FIELD_OFF      1 (default): add the `?waterField=0` replay; 0 skips it
 *   PUPPETEER_EXECUTABLE_PATH   Optional Chrome binary override
 */

import puppeteer from 'puppeteer';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(__dirname, 'output', 'replay-smoke');
const BASE_URL = (process.env.WATERSHED_URL ?? 'http://127.0.0.1:4173').replace(/\/$/, '');
/** The runs: where each records, with what script, how long, and which split it must reach. */
const RUN_CASES = {
  meander: {
    map: 'meander',
    script: process.env.INPUT_SCRIPT ?? '/verification/fixtures/input/meander_run.json',
    seconds: Math.max(1, Number(process.env.REPLAY_SMOKE_SECONDS ?? '40')),
    splitSegment: Number(process.env.REPLAY_SMOKE_SPLIT_SEGMENT ?? '3'),
  },
  // The raft (#617 A.3), opt-in: NOT YET DETERMINISTIC in the browser. Two replays of one raft
  // ghost agree bit for bit for 12 s, then part by a fraction of a millimetre that grows to metres,
  // and on some runs the segment-1 split moves (40.2 s vs 44.1 s); the headless raft is exact. The
  // source is not found: not the raft's turbulence clock (its own sim clock), not the Rapier
  // worker (off here), not the sim worker's force arrival (off here).
  // The script: the headless cautious paddler's own inputs down the delta's first reach
  // (strokes, one-sided turns, A / D), deciding on the ghost's 100 ms windows (every 6th frame) and
  // holding each decision for the window, strokes too: the ghost keeps one time-weighted input row
  // per window, so a one-frame stroke would replay as a sixth of a stroke held for six frames. On
  // the main-thread raft (`physicsWorker=0`), the one the scripted clock steps: the Rapier worker's
  // raft takes one step per round trip, so a `stepScripted(60)` batch gives it a step or two.
  'delta-raft': {
    map: 'delta',
    script: '/verification/fixtures/input/delta_raft_run.json',
    seconds: 60,
    splitSegment: 1,
    query: 'physicsWorker=0&simWorker=0',
  },
};
// `delta-raft` is opt-in until the raft's browser replay is deterministic (BALANCE.md, #617 A.3).
const RUNS = (process.env.REPLAY_SMOKE_RUNS ?? 'meander').split(',').map((s) => s.trim()).filter(Boolean);
for (const name of RUNS) if (!RUN_CASES[name]) throw new Error(`unknown REPLAY_SMOKE_RUNS entry '${name}' (${Object.keys(RUN_CASES).join(', ')})`);
const REPLAYS = Math.max(2, Number(process.env.REPLAY_SMOKE_REPLAYS ?? '2'));
const QUALITY = process.env.REPLAY_SMOKE_QUALITY ?? 'medium';
/** The visual water field is on at medium; one replay runs with it off and must agree. */
const FIELD_OFF = process.env.REPLAY_SMOKE_FIELD_OFF !== '0';
const FRAMES_PER_SECOND = 60;
/** Where the page fetches the recorded ghost; served from OUT_DIR by interception. */
const GHOST_URL_PATH = '/__replay_smoke__/recorded.wsghost';
/** Extra query on every page, e.g. `simWorker=0`. */
const EXTRA_QUERY = (process.env.REPLAY_SMOKE_EXTRA_QUERY ?? '').replace(/^[?&]/, '');
const COMMON = `cleanTest=1&renderer=webgl&screenshot=1&quality=${QUALITY}${EXTRA_QUERY ? `&${EXTRA_QUERY}` : ''}`;

const CHROME_ARGS = [
  '--no-sandbox',
  '--headless=new',
  '--enable-unsafe-swiftshader',
  '--use-angle=swiftshader',
  '--use-gl=angle',
  '--ignore-gpu-blocklist',
  '--disable-dev-shm-usage',
  '--disable-gpu-sandbox',
  '--window-size=1280,720',
  '--hide-scrollbars',
];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function resolveChromePath() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return process.env.PUPPETEER_EXECUTABLE_PATH;
  for (const candidate of [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  try {
    return puppeteer.executablePath();
  } catch {
    return undefined;
  }
}

/** Serve the input fixtures and the recorded ghost from disk; everything else goes to the preview server. */
async function serveLocal(page, ghostJson) {
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.origin !== new URL(BASE_URL).origin) {
      req.continue();
      return;
    }
    if (url.pathname === GHOST_URL_PATH) {
      if (ghostJson === null) req.respond({ status: 404, body: 'not found' });
      else req.respond({ status: 200, contentType: 'application/json', body: ghostJson });
      return;
    }
    if (url.pathname.startsWith('/verification/fixtures/')) {
      const file = path.join(REPO_ROOT, decodeURIComponent(url.pathname));
      if (!file.startsWith(path.join(REPO_ROOT, 'verification', 'fixtures')) || !fs.existsSync(file)) {
        req.respond({ status: 404, body: 'not found' });
        return;
      }
      req.respond({ status: 200, contentType: 'application/json', body: fs.readFileSync(file) });
      return;
    }
    req.continue();
  });
}

async function runOnce(label, query, { clickStart, ghostJson, seconds, splitSegment }) {
  const pageErrors = [];
  const browser = await puppeteer.launch({
    headless: 'new',
    ignoreDefaultArgs: true,
    executablePath: resolveChromePath(),
    protocolTimeout: 180_000,
    args: CHROME_ARGS,
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    page.on('pageerror', (e) => pageErrors.push(e.message || String(e)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') pageErrors.push(`console: ${msg.text()}`);
    });
    await serveLocal(page, ghostJson);

    console.log(`\n[${label}] ${BASE_URL}/?${query}`);
    await page.goto(`${BASE_URL}/?${query}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    if (clickStart) {
      await page.waitForFunction(
        () => {
          const btn = document.querySelector('.start-menu-start-btn');
          return !!btn && !btn.disabled;
        },
        { timeout: 90_000 },
      );
      await page.evaluate(() => document.querySelector('.start-menu-start-btn').click());
    }
    await page.waitForFunction(() => !!window.__watershedScreenshot?.stepScripted, { timeout: 120_000 });
    const readyDeadline = Date.now() + 120_000;
    while (!(await page.evaluate(() => window.__watershedScreenshot.isScriptedReady()))) {
      if (Date.now() > readyDeadline) {
        const parts = await page.evaluate(() => window.__watershedScreenshot.getScriptedReadiness?.() ?? null);
        throw new Error(`run never went live (ghost / script load, vehicle mount) — readiness ${JSON.stringify(parts)}`);
      }
      await sleep(250);
    }

    let splits = [];
    let checksums = [];
    let hazards = [];
    let vehicleEvents = [];
    let telemetry = null;
    for (let s = 1; s <= seconds; s += 1) {
      const stepped = await page.evaluate((n) => window.__watershedScreenshot.stepScripted(n), FRAMES_PER_SECOND);
      if (stepped !== FRAMES_PER_SECOND) throw new Error(`stepScripted advanced ${stepped}/${FRAMES_PER_SECOND} frames`);
      ({ splits, checksums, hazards, vehicleEvents, telemetry } = await page.evaluate(() => ({
        splits: window.__watershedScreenshot.getSplits(),
        checksums: window.__watershedScreenshot.getSplitChecksums(),
        hazards: window.__watershedScreenshot.getHazardLog?.() ?? [],
        vehicleEvents: window.__watershedScreenshot.getVehicleEvents?.() ?? [],
        telemetry: window.__watershedScreenshot.getScriptedTelemetry(),
      })));
      if (splits.some((sp) => sp.segmentIndex >= splitSegment)) break;
    }
    const ghostFile = await page.evaluate(() => window.__watershedScreenshot.getGhostFile());
    console.log(
      `  ${splits.length} splits by sim ${telemetry.simTimeSec.toFixed(1)} s; seg ${telemetry.segmentIndex}; ` +
        `checksums ${checksums.map((c) => c ?? '—').join(' ')}; ${hazards.length} hazard events; ` +
        `${vehicleEvents.length} vehicle-mode events`,
    );
    return { ok: true, splits, checksums, hazards, vehicleEvents, ghostFile, pageErrors };
  } catch (err) {
    return { ok: false, reason: String(err?.message || err), pageErrors };
  } finally {
    await browser.close().catch(() => {});
  }
}

function table(splits, checksums) {
  return splits.map((s, i) => `seg ${String(s.segmentIndex).padStart(3)}  ${String(s.tMs).padStart(6)} ms  swe ${checksums[i] ?? '—'}`);
}

/** Record `run` once, replay it REPLAYS times; returns the failures (empty: the replays agree). */
async function smoke(name) {
  const run = RUN_CASES[name];
  console.log(
    `[replay-smoke] ${name}: map=${run.map} script=${run.script} seconds=${run.seconds} gate=segment ${run.splitSegment} replays=${REPLAYS} quality=${QUALITY}`,
  );
  const common = run.query ? `${COMMON}&${run.query}` : COMMON;
  const recorded = await runOnce(`${name}: record`, `map=${run.map}&${common}&input=script:${run.script}`, {
    clickStart: true,
    ghostJson: null,
    seconds: run.seconds,
    splitSegment: run.splitSegment,
  });
  if (!recorded.ok || !recorded.ghostFile) {
    console.error(`[replay-smoke] ${name}: recording failed: ${recorded.reason ?? 'no ghost file'}`);
    for (const e of recorded.pageErrors.slice(0, 20)) console.error(`  page: ${e}`);
    return [`${name}: recording failed`];
  }
  fs.writeFileSync(path.join(OUT_DIR, `${name}.wsghost`), recorded.ghostFile);

  const replays = [];
  for (let i = 1; i <= REPLAYS; i += 1) {
    const r = await runOnce(`${name}: replay ${i}`, `replay=${GHOST_URL_PATH}&${common}`, {
      clickStart: false,
      ghostJson: recorded.ghostFile,
      seconds: run.seconds,
      splitSegment: run.splitSegment,
    });
    if (!r.ok) {
      console.error(`[replay-smoke] ${name}: replay ${i} failed: ${r.reason}`);
      for (const e of r.pageErrors.slice(0, 20)) console.error(`  page: ${e}`);
      return [`${name}: replay ${i} failed`];
    }
    replays.push(r);
  }
  let fieldOff = null;
  if (FIELD_OFF) {
    fieldOff = await runOnce(`${name}: replay, water field off`, `replay=${GHOST_URL_PATH}&${common}&waterField=0`, {
      clickStart: false,
      ghostJson: recorded.ghostFile,
      seconds: run.seconds,
      splitSegment: run.splitSegment,
    });
    if (!fieldOff.ok) {
      console.error(`[replay-smoke] ${name}: the water-field-off replay failed: ${fieldOff.reason}`);
      for (const e of fieldOff.pageErrors.slice(0, 20)) console.error(`  page: ${e}`);
      return [`${name}: water-field-off replay failed`];
    }
  }

  const failures = [];
  const first = replays[0];
  if (!first.splits.some((s) => s.segmentIndex === run.splitSegment)) failures.push(`${name}: no replay split for segment ${run.splitSegment}`);
  if (first.checksums.some((c) => c === null)) {
    failures.push(`${name}: a split has no SWE checksum (the field was off — check ?quality)`);
  }
  const key = (r) => r.splits.map((s, i) => `${s.segmentIndex}:${s.tMs}:${r.checksums[i]}`).join(',');
  for (let i = 1; i < replays.length; i += 1) {
    if (key(replays[i]) !== key(first)) failures.push(`${name}: replay ${i + 1} differs from replay 1 (splits or SWE state)`);
  }
  const hazardKey = (r) => r.hazards.map((h) => `${h.hazardId}:${h.event}:${h.tMs}`).join(',');
  for (let i = 1; i < replays.length; i += 1) {
    if (hazardKey(replays[i]) !== hazardKey(first)) failures.push(`${name}: replay ${i + 1} differs from replay 1 (hazard log)`);
  }
  const modeKey = (r) => r.vehicleEvents.map((e) => `${e.step}:${e.mode}`).join(',');
  for (let i = 1; i < replays.length; i += 1) {
    if (modeKey(replays[i]) !== modeKey(first)) failures.push(`${name}: replay ${i + 1} differs from replay 1 (vehicle-mode log)`);
  }
  if (fieldOff) {
    if (key(fieldOff) !== key(first)) failures.push(`${name}: the water field changed gameplay (splits or SWE state differ with ?waterField=0)`);
    if (hazardKey(fieldOff) !== hazardKey(first)) failures.push(`${name}: the water field changed gameplay (hazard log differs with ?waterField=0)`);
    if (modeKey(fieldOff) !== modeKey(first)) failures.push(`${name}: the water field changed gameplay (vehicle-mode log differs with ?waterField=0)`);
  }

  console.log(`\n[replay-smoke] ${name}: recorded run (advisory):`);
  for (const line of table(recorded.splits, recorded.checksums)) console.log(`  ${line}`);
  for (const [i, r] of replays.entries()) {
    console.log(`[replay-smoke] ${name}: replay ${i + 1}:`);
    for (const line of table(r.splits, r.checksums)) console.log(`  ${line}`);
    for (const h of r.hazards) console.log(`  hazard ${h.hazardId} ${h.event} @ ${h.tMs} ms`);
    for (const e of r.vehicleEvents) console.log(`  vehicle ${e.mode} @ step ${e.step}`);
  }
  if (fieldOff) {
    console.log(`[replay-smoke] ${name}: replay, water field off:`);
    for (const line of table(fieldOff.splits, fieldOff.checksums)) console.log(`  ${line}`);
  }
  return failures;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const failures = [];
  for (const name of RUNS) failures.push(...(await smoke(name)));
  if (failures.length > 0) {
    for (const f of failures) console.error(`  ✗ ${f}`);
    process.exit(1);
  }
  console.log(
    `[replay-smoke] ✓ pass (${RUNS.join(', ')}) — replays agree split for split, SWE state and hazard log included` +
      (FIELD_OFF ? ', with the visual water field on and off' : ''),
  );
}

main().catch((err) => {
  console.error('[replay-smoke] fatal:', err);
  process.exit(1);
});
