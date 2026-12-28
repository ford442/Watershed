/**
 * shader_warmup_report.mjs — the boot shader warm-up, measured on the node
 * renderer (#555 Phase A.3, #576 C.4).
 *
 * This boots the scripted meander run with `?warmup=1` — scripted pages skip the
 * warm-up otherwise — waits at the menu for the warm-up to land (the compile,
 * then the warm frame), clicks Start, steps 3 s of sim time at the fixed 1/60 s,
 * and reads the `shaderWarmup` debug tap (`src/experience/ShaderWarmup.tsx`):
 *
 *   warm      objects / programs the warm-up compiled, and how long it took
 *   warmFrame programs the warm frame added (post chain, shadow depth, scene
 *             targets, sky)
 *   firstRun  programs the first 3 s after Start still had to compile — the
 *             number the warm-up exists to drive down
 *
 * Program counts are node pipelines (`src/rendering/programCount.ts`), one
 * linked program each on the WebGL2 backend. Frames are drawn every STEP_BATCH
 * sim frames, so an object that is only in view between two drawn frames is not
 * counted.
 *
 * The boot is repeated WARMUP_RUNS times and the gate reads the worst run: a
 * single SwiftShader sample is noisy.
 *
 * Gate: every run must report `warm` and `firstRun`, `firstRun` must be at most
 * MAX_FIRST_RUN programs, and the compile step must land within MAX_WARM_MS.
 * The numbers are also printed and written to
 * verification/output/shader-warmup/report.json.
 *
 * `warm ms` on a driver without KHR_parallel_shader_compile (SwiftShader)
 * includes every program link, because the node WebGL2 backend reads
 * LINK_STATUS inside `compileAsync`. MAX_WARM_MS is where that measures on CI's
 * runner with headroom, not a target for hardware: see the default below.
 *
 * Why 2000 and not the 1000 ms #576 A.2 asked for: measured on the one node
 * backend over 3 boots under SwiftShader (no GPU), the compile step took
 * 1177 / 1225 / 1232 ms (30 objects, 27 programs). 1000 ms is below what a CPU
 * rasteriser can link, so a 1000 gate would be permanently red here. 2000 is
 * ~1.6x the worst measured run; the old 5000 had 4x slack and would not have
 * noticed a doubling. A hardware GPU runs it faster: tighten with
 * WARMUP_MAX_WARM_MS=1000 on such a machine.
 *
 * Usage:
 *   pnpm build && pnpm preview --host 127.0.0.1 --port 4173
 *   WATERSHED_URL=http://127.0.0.1:4173 pnpm test:warmup-report
 *
 * Env:
 *   WATERSHED_URL              Base URL (default http://127.0.0.1:4173)
 *   WARMUP_RUNS                Boots to measure (default 3)
 *   WARMUP_STEP_BATCH          Sim frames per drawn frame (default 6)
 *   WARMUP_MAX_FIRST_RUN       Programs allowed in the first 3 s (default 80)
 *   WARMUP_MAX_WARM_MS         The compile step's ceiling in ms (default 2000)
 *   PUPPETEER_EXECUTABLE_PATH  Optional Chrome binary override
 */

import puppeteer from 'puppeteer';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(__dirname, 'output', 'shader-warmup');
const BASE_URL = (process.env.WATERSHED_URL ?? 'http://127.0.0.1:4173').replace(/\/$/, '');
const SCRIPT_PATH = '/verification/fixtures/input/meander_run.json';
const RUNS = Math.max(1, Number(process.env.WARMUP_RUNS ?? '3'));
const STEP_BATCH = Math.max(1, Number(process.env.WARMUP_STEP_BATCH ?? '6'));
const MAX_FIRST_RUN = Number(process.env.WARMUP_MAX_FIRST_RUN ?? '80');
const MAX_WARM_MS = Number(process.env.WARMUP_MAX_WARM_MS ?? '2000');
/** Sim frames stepped before giving up on the 3 s window (it closes at 180). */
const MAX_FRAMES = 240;

// SwiftShader is no longer an automatic fallback: ask for it explicitly.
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
  for (const candidate of ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (fs.existsSync(candidate)) return candidate;
  }
  try {
    return puppeteer.executablePath();
  } catch {
    return undefined;
  }
}

/** Serve /verification/fixtures/** from disk; everything else goes to the preview server. */
async function serveFixtures(page) {
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.origin === new URL(BASE_URL).origin && url.pathname.startsWith('/verification/fixtures/')) {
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

/** Poll `fn` in the page until it returns truthy; a plain loop (SwiftShader frames starve waitForFunction). */
async function until(page, fn, timeoutMs, what, arg) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await page.evaluate(fn, arg);
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(250);
  }
}

/**
 * Click Start once it is armed, and confirm the menu left. Start is gated on
 * the loading manager (`bootReady`), and the warm frame can start a load of its
 * own after the button first armed: a click in that window is ignored, which
 * reads as a run that never goes live.
 */
async function clickStart(page) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    if (await page.evaluate(() => document.querySelector('.start-menu-start-btn')?.disabled === true)) {
      console.log('  [warmup-report] Start is disarmed after the warm-up (a load in flight); waiting for it');
    }
    await until(
      page,
      () => {
        const btn = document.querySelector('.start-menu-start-btn');
        return !!btn && !btn.disabled;
      },
      120_000,
      'the start button to re-arm',
    );
    await page.evaluate(() => document.querySelector('.start-menu-start-btn').click());
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (!(await page.evaluate(() => !!document.querySelector('.start-menu-start-btn')))) return;
      await sleep(250);
    }
    console.log(`  [warmup-report] Start click ${attempt} did not leave the menu; retrying`);
  }
  throw new Error('Start never left the menu');
}

async function measure(run) {
  const query = `map=meander&cleanTest=1&renderer=webgl&screenshot=1&taa=1&warmup=1&input=script:${SCRIPT_PATH}`;
  const pageErrors = [];
  const browser = await puppeteer.launch({
    headless: 'new',
    ignoreDefaultArgs: true,
    executablePath: resolveChromePath(),
    protocolTimeout: 180_000,
    args: CHROME_ARGS,
  });
  const wallStart = Date.now();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    page.on('pageerror', (e) => pageErrors.push(e.message || String(e)));
    page.on('console', (msg) => {
      const text = msg.text();
      if (msg.type() === 'error') pageErrors.push(`console: ${text}`);
      if (text.startsWith('[ShaderWarmup]')) console.log(`  ${text}`);
    });
    await serveFixtures(page);

    console.log(`\n[run ${run}/${RUNS}] ${BASE_URL}/?${query}`);
    await page.goto(`${BASE_URL}/?${query}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForSelector('.start-menu-start-btn', { timeout: 60_000 });
    await until(
      page,
      () => {
        const btn = document.querySelector('.start-menu-start-btn');
        return !!btn && !btn.disabled;
      },
      120_000,
      'the start button to arm',
    );
    // The warm-up runs at the menu; Start before it lands would measure a cold run.
    // The warm frame is drawn right after (immediately, under frameloop="never").
    await until(
      page,
      () => {
        const t = window.__watershed?.shaderWarmup;
        if (!t?.warm) return null;
        if (t.warmFrame === null) return null;
        return JSON.parse(JSON.stringify(t));
      },
      180_000,
      'the warm-up to land',
    );
    const warmMs = Date.now() - wallStart;

    await clickStart(page);
    await until(page, () => !!window.__watershedScreenshot?.stepScripted, 60_000, 'the screenshot API');
    await until(page, () => window.__watershedScreenshot.isScriptedReady(), 120_000, 'the scripted run to go live');

    let frames = 0;
    let firstRun = null;
    while (frames < MAX_FRAMES) {
      const stepped = await page.evaluate((n) => window.__watershedScreenshot.stepScripted(n), STEP_BATCH);
      if (stepped !== STEP_BATCH) throw new Error(`stepScripted advanced ${stepped}/${STEP_BATCH} frames`);
      frames += stepped;
      firstRun = await page.evaluate(() => window.__watershed?.shaderWarmup?.firstRun ?? null);
      if (firstRun !== null) break;
    }
    if (firstRun === null) throw new Error(`the first-3-s window never closed in ${frames} sim frames`);
    const final = await page.evaluate(() => JSON.parse(JSON.stringify(window.__watershed.shaderWarmup)));
    return {
      ok: true,
      run,
      warm: final.warm,
      warmFrame: final.warmFrame,
      firstRun: final.firstRun,
      simFrames: frames,
      warmWallMs: warmMs,
      totalWallMs: Date.now() - wallStart,
      pageErrors,
    };
  } catch (err) {
    return { ok: false, run, reason: String(err?.message || err), pageErrors };
  } finally {
    await browser.close().catch(() => {});
  }
}

async function main() {
  console.log(`[warmup-report] runs=${RUNS} batch=${STEP_BATCH} sim frames per drawn frame`);
  const results = [];
  for (let run = 1; run <= RUNS; run += 1) results.push(await measure(run));

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify({ stepBatch: STEP_BATCH, results }, null, 2));

  console.log('\n── shader warm-up ──');
  console.log('run  warm objects  warm programs  warm ms  warm frame  first 3 s');
  for (const r of results) {
    if (!r.ok) {
      console.log(`${String(r.run).padEnd(4)} ✗ ${r.reason}`);
      for (const e of r.pageErrors.slice(0, 10)) console.log(`     page: ${e}`);
      continue;
    }
    const n = (v) => (v === null || v === undefined ? '—' : String(v));
    console.log(
      `${String(r.run).padEnd(4)} ${n(r.warm.objects).padStart(12)}  ${n(r.warm.programs).padStart(13)}  ` +
        `${String(Math.round(r.warm.ms)).padStart(7)}  ${n(r.warmFrame).padStart(10)}  ${n(r.firstRun).padStart(9)}` +
        (r.warm.failed.length ? `   (recipes skipped: ${r.warm.failed.join(', ')})` : ''),
    );
  }
  console.log(`Report: ${path.join(OUT_DIR, 'report.json')}`);

  const failed = results.filter((r) => !r.ok || r.firstRun === null || r.warm?.programs === null);
  if (failed.length > 0) {
    console.error(`[warmup-report] ✗ not measured on run(s): ${failed.map((r) => r.run).join(', ')}`);
    process.exit(1);
  }
  console.log('[warmup-report] ✓ measured on every run');

  const worstFirstRun = Math.max(...results.map((r) => r.firstRun));
  const worstWarmMs = Math.max(...results.map((r) => r.warm.ms));
  const over = [];
  if (worstFirstRun > MAX_FIRST_RUN) over.push(`${worstFirstRun} programs in the first 3 s (max ${MAX_FIRST_RUN})`);
  if (worstWarmMs > MAX_WARM_MS) over.push(`compile step ${Math.round(worstWarmMs)} ms (max ${MAX_WARM_MS})`);
  if (over.length > 0) {
    for (const line of over) console.error(`[warmup-report] ✗ ${line}`);
    process.exit(1);
  }
  console.log(
    `[warmup-report] ✓ within budget (worst of ${RUNS}: ${worstFirstRun} programs in the first 3 s <= ${MAX_FIRST_RUN}; ` +
      `compile ${Math.round(worstWarmMs)} ms <= ${MAX_WARM_MS})`,
  );
}

main().catch((err) => {
  console.error('[warmup-report] fatal:', err);
  process.exit(1);
});
