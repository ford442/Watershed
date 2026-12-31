/**
 * perf_trace_expedition.mjs — the `expedition` suite of `pnpm test:perf-trace` (#684): twenty
 * minutes down a river with no end cost what the second minute did.
 *
 * The run is the racer's, recorded headless for this check (`pnpm campaign --expedition --script`),
 * and the page plays it a second at a time, respawning as the recording did. A treadmill keeps
 * seven segments however long a river is, so what a long run could grow is what is kept per reach:
 * the route, its level, the pools, the textures and geometries a new biome brings.
 *
 * Gates, the first run against itself, so they hold on any box:
 *   - the JS heap after a forced GC, at two minutes and at the end, within PERF_TRACE_HEAP_GROWTH
 *     (25 %, as the maps' run → end), and under PERF_TRACE_HEAP_MAX_MB;
 *   - what goes up and down with the biome, over the biomes' own spread: the most of the last quarter
 *     against the most of the first (the campaign's biomes are all behind by then). The typed arrays,
 *     which the heap does not count, within PERF_TRACE_HEAP_GROWTH (a megabyte or so of them is this
 *     harness's log of the run); the renderer's textures and geometries within
 *     PERF_TRACE_RESOURCE_GROWTH (10 %);
 *   - the wall time of a simulated second, median of the last two minutes against the second and
 *     third, within PERF_TRACE_FRAME_GROWTH (30 %: another biome, another difficulty);
 *   - the page is where the recording was after every minute, to the bit, and at the same depth at the
 *     end: it is still the same run that far out;
 *   - the HUD is over the canvas out there, and there is no page error.
 *
 * Writes verification/output/perf-trace/expedition.resources.json (every sample). Env, beyond
 * perf_trace_smoke.mjs's: PERF_TRACE_EXPEDITION_SECONDS (default 1200), PERF_TRACE_EXPEDITION_SCRIPT
 * (a recording to play instead of making one).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { quantile, round } from './perfBaseline.mjs';
import { BASE_URL, launch, sampleMemory, sleep } from './perf_trace_smoke.mjs';

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(REPO_ROOT, 'verification', 'output', 'perf-trace');
const SECONDS = Math.max(360, Number(process.env.PERF_TRACE_EXPEDITION_SECONDS ?? '1200'));
const HEAP_MAX_MB = Number(process.env.PERF_TRACE_HEAP_MAX_MB ?? '300');
const HEAP_GROWTH = Number(process.env.PERF_TRACE_HEAP_GROWTH ?? '0.25');
const RESOURCE_GROWTH = Number(process.env.PERF_TRACE_RESOURCE_GROWTH ?? '0.10');
const FRAME_GROWTH = Number(process.env.PERF_TRACE_FRAME_GROWTH ?? '0.30');
/** Where a sample is "two minutes in", and how often one is taken after it. */
const EARLY_SEC = 120;
const SAMPLE_SEC = 60;

/** The run to play: this check's own recording, on this checkout's sim. */
function recording() {
  const given = process.env.PERF_TRACE_EXPEDITION_SCRIPT;
  const file = given ?? path.join(OUT_DIR, 'expedition-script.json');
  if (!given) {
    execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts/campaign.mjs'), '--expedition', '--script', file, '--seconds', String(SECONDS)], { cwd: REPO_ROOT, stdio: 'inherit' });
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

async function play(run) {
  const pageErrors = [];
  const browser = await launch();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 480, height: 270 });
    page.on('pageerror', (e) => pageErrors.push(e.message || String(e)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') pageErrors.push(`console: ${msg.text()}`);
    });
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/expedition-script.json') req.respond({ status: 200, contentType: 'application/json', body: run.script });
      else req.continue();
    });
    const cdp = await page.createCDPSession();
    const query = `map=expedition&seed=${run.seed}&vehicle=runner&quality=${run.quality}&cleanTest=1&renderer=webgl&screenshot=1&input=script:/expedition-script.json`;
    console.log(`\n[expedition] ${BASE_URL}/?${query}\n  ${run.seconds} sim s to depth ${run.depth}, ${run.wipeouts} wipeouts`);
    await page.goto(`${BASE_URL}/?${query}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForFunction(() => document.querySelector('.start-menu-start-btn')?.disabled === false, { timeout: 90_000 });
    await page.evaluate(() => document.querySelector('.start-menu-start-btn').click());
    await page.waitForFunction(() => window.__watershedScreenshot?.isScriptedReady?.(), { timeout: 120_000, polling: 250 });

    /** Wall ms of each simulated second, and what is held every SAMPLE_SEC. */
    const wall = [];
    const samples = [];
    let wipeouts = 0;
    for (let s = 1; s <= run.seconds; s += 1) {
      const { ms, pos, wipeout, settled } = await page.evaluate(async () => {
        const api = window.__watershedScreenshot;
        const t0 = performance.now();
        api.stepScripted(60);
        const took = performance.now() - t0;
        // The second's segments are mounted before the next one is stepped, as the recording's were.
        while (!api.isTreadmillSettled() && performance.now() - t0 < 30_000) await new Promise((r) => setTimeout(r, 0));
        const { pos: at, isWipeout } = api.getScriptedTelemetry();
        return { ms: took, pos: at, wipeout: isWipeout, settled: api.isTreadmillSettled() };
      });
      if (!settled) throw new Error(`expedition: the segments of second ${s} never mounted`);
      wall.push(ms);
      const mark = run.marks.find((m) => m.s === s);
      if (mark && (mark.x !== pos.x || mark.y !== pos.y || mark.z !== pos.z)) {
        throw new Error(`expedition: after ${s} s the page is at ${pos.x}, ${pos.y}, ${pos.z}, the recording at ${mark.x}, ${mark.y}, ${mark.z}`);
      }
      if (wipeout) {
        await page.waitForSelector('.hud-overlay .hud-btn--primary', { timeout: 30_000 });
        await page.evaluate(() => document.querySelector('.hud-overlay .hud-btn--primary').click());
        wipeouts += 1;
      }
      if (s >= EARLY_SEC && s % SAMPLE_SEC === 0) {
        // React lands the second's mounts before the count.
        await sleep(100);
        samples.push({ s, ...(await sampleMemory(page, cdp, `${s} s`)), stepMs: round(quantile(wall.slice(-SAMPLE_SEC), 0.5), 1) });
        const m = samples.at(-1);
        console.log(`  ${s} s: heap ${m.heapMB} MB + ${m.arraysMB} MB of arrays, ${m.programs} prog / ${m.textures} tex / ${m.geometries} geo; a sim second ${m.stepMs} ms`);
      }
    }
    const end = await page.evaluate(() => {
      let hudZ = null;
      for (let el = document.querySelector('[data-testid="expedition-hud"]'); el && el !== document.body; el = el.parentElement) {
        const own = getComputedStyle(el).zIndex;
        if (own !== 'auto') hudZ = Number(own);
      }
      return { z: window.__watershedScreenshot.getScriptedTelemetry().pos.z, hudZ, depth: document.querySelector('.xp-hud__depth')?.textContent ?? '' };
    });
    return { wall, samples, wipeouts, end, pageErrors };
  } finally {
    await browser.close().catch(() => {});
  }
}

const pct = (v) => `${(v * 100).toFixed(1)} %`;

/** Runs the suite; returns its failures. */
export async function traceExpedition() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const run = recording();
  const { wall, samples, wipeouts, end, pageErrors } = await play(run);
  const failures = pageErrors.slice(0, 10).map((e) => `expedition: page error: ${e}`);
  const first = samples[0];
  const last = samples.at(-1);
  const quarter = Math.max(1, Math.floor(samples.length / 4));
  const most = (list, field) => Math.max(...list.map((m) => m[field]));

  const heap = last.heapMB / first.heapMB - 1;
  const step = quantile(wall.slice(-EARLY_SEC), 0.5) / quantile(wall.slice(SAMPLE_SEC, SAMPLE_SEC + EARLY_SEC), 0.5) - 1;
  const grown = { arraysMB: 0, textures: 0, geometries: 0 };
  for (const field of Object.keys(grown)) grown[field] = most(samples.slice(-quarter), field) / most(samples.slice(0, quarter), field) - 1;
  console.log(
    `[perf-trace expedition] ${first.s} s → ${last.s} s: heap ${first.heapMB} → ${last.heapMB} MB (${pct(heap)}, max ${pct(HEAP_GROWTH)} and ${HEAP_MAX_MB} MB), typed arrays ${pct(grown.arraysMB)}; ` +
      `a sim second ${pct(step)} (max ${pct(FRAME_GROWTH)}); textures ${pct(grown.textures)}, geometries ${pct(grown.geometries)} (max ${pct(RESOURCE_GROWTH)}); ` +
      `${end.depth} at ${Math.round(-end.z)} m`,
  );
  if (heap > HEAP_GROWTH) failures.push(`expedition: the heap grew ${pct(heap)} from ${first.s} s to ${last.s} s (max ${pct(HEAP_GROWTH)})`);
  if (last.heapMB > HEAP_MAX_MB) failures.push(`expedition: heap ${last.heapMB} MB at the end (max ${HEAP_MAX_MB})`);
  if (step > FRAME_GROWTH) failures.push(`expedition: a simulated second costs ${pct(step)} more at the end (max ${pct(FRAME_GROWTH)})`);
  for (const [field, by] of Object.entries(grown)) {
    const max = field === 'arraysMB' ? HEAP_GROWTH : RESOURCE_GROWTH;
    if (by > max) failures.push(`expedition: ${field} grew ${pct(by)} (max ${pct(max)})`);
  }
  if (wipeouts !== run.wipeouts) failures.push(`expedition: ${wipeouts} wipeouts on the page, ${run.wipeouts} in the recording`);
  if (end.depth !== `Depth ${run.depth}`) failures.push(`expedition: the page is at '${end.depth}', the recording at ${run.depth}`);
  if (!(end.hudZ > 0)) failures.push(`expedition: the HUD is under the canvas (z-index ${end.hudZ})`);
  fs.writeFileSync(path.join(OUT_DIR, 'expedition.resources.json'), `${JSON.stringify({ seed: run.seed, depth: run.depth, heapGrowth: heap, stepGrowth: step, ...grown, samples }, null, 2)}\n`);
  return failures;
}
