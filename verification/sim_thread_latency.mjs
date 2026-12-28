/**
 * sim_thread_latency.mjs — the one-sim-thread spike measured against today's page (#661 A).
 *
 * Drives a live meander run (real frames, real key events: W/S/A/D held in turn) under
 * `?trace=1` once per variant, and prints for each: input-to-photon latency
 * (simThreadLatency.mjs), the main thread's frame / sim-core / physics times and the sim
 * thread's row and mount times. Variants: `off` is today's page, the others are
 * `?simThread=<name>` (src/sim/thread/posePresenter.ts). Rounds alternate between the variants
 * and pool their samples: one round's p95 is mostly the box's.
 *
 * WebGL draw calls are dropped once the run has settled, for every variant alike: a software
 * GPU draws this scene at ~17 fps, and at that rate a frame of latency says nothing about
 * the threads. Everything on the CPU still runs, at the display's 60 Hz.
 *
 * It ends with one scripted `?simThread=1` run, stepped as the input smoke steps it: the
 * worker's splits and SWE checksums must be the ones headless.campaign.test.ts pins.
 *
 * Reported, not gated (a spike's numbers are for its ADR), except the scripted run.
 *
 *   pnpm build && pnpm preview --host 127.0.0.1 --port 4173
 *   WATERSHED_URL=http://127.0.0.1:4173 node verification/sim_thread_latency.mjs
 *
 * Env: SIM_THREAD_VARIANTS (default off,extrapolate; also interpolate, latest), SIM_THREAD_ROUNDS
 * (default 1), SIM_THREAD_MS (measured per run, default 6000), SIM_THREAD_HZ=30 (draw every other
 * refresh, as a page that cannot hold 60 does), PUPPETEER_EXECUTABLE_PATH.
 * Writes output/sim-thread/.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { BASE_URL, clickStart, launch, sleep, spanDurations } from './perf_trace_smoke.mjs';
import { quantile, round } from './perfBaseline.mjs';
import { framesOf, inputLatencies } from './simThreadLatency.mjs';

const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'output', 'sim-thread');
const VARIANTS = (process.env.SIM_THREAD_VARIANTS ?? 'off,extrapolate').split(',').map((v) => v.trim());
const ROUNDS = Math.max(1, Number(process.env.SIM_THREAD_ROUNDS ?? '1'));
const RUN_MS = Math.max(2000, Number(process.env.SIM_THREAD_MS ?? '6000'));
/** Driven before the window opens: the first strides compile most of what a run draws. */
const LEAD_IN_MS = 4500;
const HALF_RATE = process.env.SIM_THREAD_HZ === '30';
/** A frame that fits its 60 Hz slot. Longer ones are the software GPU compiling, on both pages alike. */
const STEADY_FRAME_MS = 1000 / 60;
const STEADY_FRAMES = '  over steady frames (frames)';
// Medium, not Low: Low turns the shallow-water step off, the largest thing on the sim thread.
const QUERY = 'map=meander&vehicle=runner&quality=medium&renderer=webgl&cleanTest=1&screenshot=1&trace=1';
const SCRIPT = '/verification/fixtures/input/meander_run.json';
const SCRIPT_JSON = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/input/meander_run.json'), 'utf8');
/** headless.campaign.test.ts: the committed meander run, wherever it is stepped. */
const PINNED = {
  splits: [[0, 11400], [1, 15400], [2, 19500], [3, 23500]],
  checksums: ['65fcb57e', '118b1329', '6280ddeb', 'a4da233b'],
};

const WATER_STEP = 'sim worker/STEP';
const SPANS = [
  'main/frame',
  'main/sim-core',
  'main/sim:physics-world',
  'main/sim:vehicle-runner',
  WATER_STEP,
  'sim worker/BUILD_TILE',
  'sim thread/sim-thread row',
  'sim thread/sim-step',
  'sim thread/sim-thread mount',
];

async function openPage(browser, query, errors) {
  const page = await browser.newPage();
  await page.setViewport({ width: 320, height: 180 });
  page.on('pageerror', (e) => errors.push(e.message || String(e)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
  });
  // Not request interception, which the other smokes serve fixtures by: it holds some of the sim
  // worker's own fetches for good (3 boots in 6), and this run's Rapier is one of them.
  await page.evaluateOnNewDocument(
    (url, json) => {
      const fetchFromServer = window.fetch;
      window.fetch = (input, init) =>
        String(input?.url ?? input).endsWith(url) ? Promise.resolve(new Response(json)) : fetchFromServer(input, init);
    },
    SCRIPT,
    SCRIPT_JSON,
  );
  if (HALF_RATE) {
    await page.evaluateOnNewDocument(() => {
      const nextFrame = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (callback) => nextFrame(() => nextFrame(callback));
    });
  }
  await page.evaluateOnNewDocument(() => {
    for (const name of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) {
      const draw = WebGL2RenderingContext.prototype[name];
      WebGL2RenderingContext.prototype[name] = function (...args) {
        if (!window.__dropDraws) draw.apply(this, args);
      };
    }
  });
  await page.goto(`${BASE_URL}/?${query}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  return page;
}

/** Downstream (the spawn camera looks up it), weaving. */
async function drive(page, ms) {
  await page.keyboard.down('KeyS');
  const end = Date.now() + ms;
  const weave = ['KeyA', 'KeyD'];
  for (let i = 0; Date.now() < end; i += 1) {
    await page.keyboard.down(weave[i % 2]);
    await sleep(500);
    await page.keyboard.up(weave[i % 2]);
    await sleep(250);
  }
  await page.keyboard.up('KeyS');
}

/** `0: 12% · 1: 80% · 2: 8%`, and the mean: a p95 that can only be 1 or 2 says too little. */
function shares(list) {
  const counts = new Map();
  for (const n of list) counts.set(n, (counts.get(n) ?? 0) + 1);
  const mean = list.reduce((sum, n) => sum + n, 0) / list.length;
  const parts = [...counts].sort(([a], [b]) => a - b).map(([n, c]) => `${n}: ${round((100 * c) / list.length, 1)}%`);
  return `${parts.join(' · ')} (mean ${round(mean, 2)})`;
}

const summary = (list) => ({
  n: list.length,
  p50: round(quantile(list, 0.5), 2),
  p95: round(quantile(list, 0.95), 2),
  max: round(Math.max(...list), 2),
});

/** One live run: its samples, unreduced. */
async function measure(variant) {
  const errors = [];
  const browser = await launch();
  try {
    const page = await openPage(browser, variant === 'off' ? QUERY : `${QUERY}&simThread=${variant}`, errors);
    await clickStart(page);
    // The runner is up: today's page has published its first physics step, or the sim thread its run.
    await page.waitForFunction(
      (off) => Boolean(off ? window.__watershed.physicsDebug : window.__watershed.simThread),
      { polling: 100, timeout: 90_000 },
      variant === 'off',
    );
    await page.evaluate(() => {
      window.__dropDraws = true;
    });
    await drive(page, LEAD_IN_MS);
    const from = (await page.evaluate(() => performance.now())) * 1000;
    await drive(page, RUN_MS);
    const to = (await page.evaluate(() => performance.now())) * 1000;
    const folded = await page.evaluate(() => window.__watershed.simThread?.folded() ?? null);
    const trace = JSON.parse(await page.evaluate(async () => JSON.stringify(await window.__watershed.trace.stop())));
    fs.writeFileSync(path.join(OUT_DIR, `${variant}.trace.json`), JSON.stringify(trace));
    const frames = framesOf(trace, from, to);
    const latency = inputLatencies(frames, variant !== 'off');
    const steady = latency.filter((l) => l.longestFrameMs <= STEADY_FRAME_MS);
    const durations = spanDurations(trace, from);
    if (!durations.has(WATER_STEP)) errors.push('the water never stepped: this is not the game');
    return {
      samples: {
        'input to photon (frames)': latency.map((l) => l.frames),
        'input to photon (ms)': latency.map((l) => l.ms),
        [STEADY_FRAMES]: steady.map((l) => l.frames),
        '  over steady frames (ms)': steady.map((l) => l.ms),
        'frame interval (ms)': frames.slice(1).map((f, i) => (f.start - frames[i].start) / 1000),
        ...Object.fromEntries(SPANS.filter((s) => durations.has(s)).map((s) => [`${s} (ms)`, durations.get(s)])),
      },
      folded: folded ?? 0,
      errors,
    };
  } finally {
    await browser.close().catch(() => {});
  }
}

/** The scripted meander on the sim thread: its own splits and checksums, from the worker. */
async function scripted() {
  const errors = [];
  const browser = await launch();
  try {
    const page = await openPage(browser, `${QUERY}&simThread=1&input=script:${SCRIPT}`, errors);
    await clickStart(page);
    await page.waitForFunction(() => window.__watershedScreenshot?.isScriptedReady?.() && window.__watershed.simThread, {
      polling: 250,
      timeout: 90_000,
    });
    await page.evaluate(() => {
      window.__dropDraws = true;
    });
    for (let s = 0; s < 40; s += 1) {
      const snapshot = await page.evaluate(async () => {
        window.__watershedScreenshot.stepScripted(60);
        return window.__watershed.simThread.snapshot();
      });
      if (snapshot.splits.some(([segment]) => segment >= 3)) return { snapshot, errors };
    }
    throw new Error('the scripted run never reached segment 3 on the sim thread');
  } finally {
    await browser.close().catch(() => {});
  }
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const failures = [];
const report = {};
const runs = new Map(VARIANTS.map((v) => [v, []]));
for (let round = 0; round < ROUNDS; round += 1) {
  for (const variant of VARIANTS) runs.get(variant).push(await measure(variant));
}
for (const [variant, list] of runs) {
  const pooled = {};
  for (const { samples } of list) {
    for (const [name, values] of Object.entries(samples)) (pooled[name] ??= []).push(...values);
  }
  const folded = list.reduce((sum, r) => sum + r.folded, 0);
  const steadyShares = shares(pooled[STEADY_FRAMES]);
  report[variant] = { rounds: ROUNDS, folded, steadyShares, ...Object.fromEntries(Object.entries(pooled).map(([k, v]) => [k, summary(v)])) };
  console.log(`\n[${variant}] ${ROUNDS} round(s)${variant === 'off' ? '' : `, ${folded} frame(s) folded`}`);
  for (const name of Object.keys(pooled)) {
    const s = report[variant][name];
    console.log(
      `  ${name.padEnd(31)} p50 ${String(s.p50).padStart(6)}  p95 ${String(s.p95).padStart(6)}  max ${String(s.max).padStart(7)}  n ${s.n}`,
    );
  }
  console.log(`  steady inputs by frames waited: ${steadyShares}`);
  for (const r of list) if (r.errors.length > 0) failures.push(`${variant}: ${r.errors[0]}`);
}
const { snapshot, errors } = await scripted();
report.scripted = snapshot;
console.log(`\n[scripted] ${JSON.stringify(snapshot)}`);
if (errors.length > 0) failures.push(`scripted: ${errors[0]}`);
for (const key of ['splits', 'checksums']) {
  if (JSON.stringify(snapshot[key]) !== JSON.stringify(PINNED[key])) {
    failures.push(`scripted: ${key} ${JSON.stringify(snapshot[key])} ≠ the pinned ${JSON.stringify(PINNED[key])}`);
  }
}
fs.writeFileSync(path.join(OUT_DIR, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
if (failures.length > 0) {
  console.error(`\nFAIL\n  - ${failures.join('\n  - ')}`);
  process.exit(1);
}
console.log('\nPASS — the scripted run is the pinned one on the sim thread');
