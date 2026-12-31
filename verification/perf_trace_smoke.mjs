/**
 * perf_trace_smoke.mjs — the scripted meander under `?trace=1`, per-span p95s
 * against a committed baseline (#559 E).
 *
 * Boots the same run as input_script_smoke.mjs (`?map=meander&input=script:…`,
 * frameloop "never", `stepScripted(60)` per sim second) with `?trace=1`, which
 * records every thread's spans from boot (src/debug/trace/). After the run it
 * stops the recording through `window.__watershed.trace.stop()`, keeps the spans
 * that start inside the stepped window (boot — shader compiles, the first
 * mounts — is not what a PR changes), and reduces each `<track>/<name>` to
 * n / p50 / p95. The run only reaches a few segments, so it then appends
 * PERF_TRACE_APPENDS more through `__watershedScreenshot.advanceTreadmill()`
 * (as spawn_profile.mjs does), one mount at a time, so segment build / mount
 * have enough samples for a p95.
 *
 * Gate (perfBaseline.mjs, verification/perf-baselines/tolerance.json, suite
 * `meander`): the stable spans — the sim step, segment mount, the sim worker's
 * STEP and BUILD_TILE — fail on a calibration-normalised p95 rise past their
 * tolerance (segment build is reported only: #639 B, perf-baselines/README.md). Render and post spans are reported only: SwiftShader numbers
 * are not GPU numbers. Each run also checks that every worker track landed
 * within 1 ms of where the threads' `performance.timeOrigin`s put it (the
 * handshake's offset against an independent one).
 *
 * RUNS runs; each metric keeps its smallest p95 (the run least disturbed by the
 * box), and the calibration likewise.
 *
 * Maps (#620 A.1): `PERF_TRACE_MAPS` (default `meander,workshop`) names the maps to
 * trace, one suite and one baseline file each (`perf-baselines/<map>.json`).
 * Runner maps reuse the meander input script; the delta is the raft with the
 * delta's own script (as replay_smoke.mjs). A map with no committed baseline is
 * reported only: its candidate is written for the CI artifact, nothing gates
 * until that candidate is committed as `<map>.json`
 * (`PERF_TRACE_REQUIRE_BASELINE=1` makes a missing one fail).
 *
 * Memory and renderer resources (#620 A.2), per run: after a forced GC (CDP
 * `HeapProfiler.collectGarbage`), the JS heap (`Runtime.getHeapUsage`) and the
 * renderer's programs / textures / geometries (`__watershed.rendererResources`)
 * at three points: `start` (run live), `run` (after the stepped seconds: boot +
 * 30 sim s) and `end` (after the appends). Gates, on the least-grown run: the
 * end heap under `PERF_TRACE_HEAP_MAX_MB` (300, CLAUDE.md's post-load target),
 * the heap flat from `run` to `end` within `PERF_TRACE_HEAP_GROWTH` (25 %: single
 * local runs moved 3–12 % on the meander, 10 % glacial, 18 % delta), and
 * textures / geometries flat within `PERF_TRACE_RESOURCE_GROWTH` (10 %) over
 * the same window (the treadmill recycles 10 slots, so 32 appends are three
 * pool turns). `performance.measureUserAgentSpecificMemory` needs cross-origin
 * isolation, which the web build does not have (public/.htaccess), and the GPU
 * holds no readable byte count: those are not measured. Written to
 * `<map>.resources.json`.
 *
 * The waterfall pose (#668 B), with the meander: perf_trace_waterfall.mjs draws segment 14 and
 * gates it by itself; see there.
 *
 * The Workshop (#658 B.4), suite `workshop`: perf_trace_workshop.mjs opens the River Workshop
 * with its live preview and edits a canyon width; see there for what it gates.
 *
 * The expedition (#684), suite `expedition`: perf_trace_expedition.mjs plays twenty minutes of one
 * and holds its memory and frame time to what they were at two; see there.
 *
 * Recompiles (#620 C.1), run 1 only, after the appends: the quality preset
 * walks PRESET_CYCLE twice (PRESET_DRAWS frames at each) and every program a
 * step adds is listed by label (`__watershed.rendererPrograms`, one number per
 * pipeline object, so a program released and compiled again counts). The first
 * walk may compile what a preset is the first to need; the second compiles
 * nothing, because each preset's post graph and GPU resources are kept
 * (#668 B; RENDERER.md, *Changing preset*). The gate is the suite's
 * `presetMaxCompiles` in tolerance.json. Both walks are written to
 * `<map>.resources.json`.
 *
 * A scripted run steps the SWE field on the main thread (sweBackend.ts: worker
 * replies would land at wall-clock time and break determinism), so it has no
 * worker tracks. A second, live phase records a free-running raft on the same
 * map (`?vehicle=raft&trace=1`, a small viewport) for PERF_TRACE_LIVE_MS and
 * gates the timeline itself: main and sim-worker tracks present,
 * each worker within 1 ms of where the threads' `performance.timeOrigin`s put it.
 * Its spans are reported, never gated. The phase waits for the menu's shader
 * warm-up and an armed Start, lets the run settle (renderer resources flat for
 * LIVE_SETTLE_FRAMES drawn frames) before the render-scale sweep, and hides the
 * tab before `stop()` so the closing handshake is measured on a quiet page (#623 A.2,
 * perf-baselines/README.md). The sweep gates the render targets: none first bound
 * and none resized while the scale moves. Its texture count is reported, never
 * gated: the raft keeps drifting through the sweep, and scenery drawn into a target
 * for the first time adds textures of its own (three's transmission copies for the
 * glacier's ice sheets, two per target), which read as growth the scale never caused.
 *
 * Usage:
 *   pnpm build && pnpm preview --host 127.0.0.1 --port 4173
 *   WATERSHED_URL=http://127.0.0.1:4173 pnpm test:perf-trace
 *   UPDATE_PERF_BASELINE=1 pnpm test:perf-trace     # rewrite perf-baselines/meander.json
 *   PERF_TRACE_MAPS=glacial,delta pnpm test:perf-trace   # other maps (live phase: meander only)
 *
 * Writes verification/output/perf-trace/: each map's run-1 `<map>-run1.trace.json` and `live-raft.trace.json`
 * (open them in ui.perfetto.dev), `<map>.candidate.json` — this box's numbers in the
 * baseline's shape, for refreshing the baseline from a CI artifact — and `<map>.resources.json`.
 *
 * Env:
 *   WATERSHED_URL            Base URL (default http://127.0.0.1:4173)
 *   PERF_TRACE_SECONDS       Sim seconds per run (default 30)
 *   PERF_TRACE_RUNS          Runs (default 3)
 *   PERF_TRACE_APPENDS       Treadmill segments appended after the run (default 32)
 *   PERF_TRACE_APPEND_FRAMES Sim frames stepped after each append's mount, the last drawn (default 1; 0 = none)
 *   PERF_TRACE_LIVE_MS       Wall ms of the live raft phase (default 30000; 0 skips it; meander only)
 *   PERF_TRACE_MAPS          Comma-separated maps (default meander; `all` = every map)
 *   PERF_TRACE_REQUIRE_BASELINE=1  A map without a committed baseline fails instead of reporting
 *   PERF_TRACE_HEAP_MAX_MB   End-of-run JS heap ceiling after GC (default 300)
 *   PERF_TRACE_HEAP_GROWTH   Allowed heap growth run → end (default 0.25)
 *   PERF_TRACE_PRESET_MAX_COMPILES  Override the suite's `presetMaxCompiles` (tolerance.json)
 *   PERF_TRACE_RESOURCE_GROWTH  Allowed texture / geometry growth run → end (default 0.10)
 *   UPDATE_PERF_BASELINE=1   Write the baseline instead of comparing
 *   PUPPETEER_EXECUTABLE_PATH
 */
import puppeteer from 'puppeteer';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { traceExpedition } from './perf_trace_expedition.mjs';
import { traceWaterfall } from './perf_trace_waterfall.mjs';
import { traceWorkshop } from './perf_trace_workshop.mjs';
import {
  CALIBRATE_SOURCE,
  baselinePath,
  compareToBaseline,
  quantile,
  readJson,
  reportComparison,
  round,
  writeBaseline,
  withWindows,
  BASELINE_DIR,
} from './perfBaseline.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(__dirname, 'output', 'perf-trace');
export const BASE_URL = (process.env.WATERSHED_URL ?? 'http://127.0.0.1:4173').replace(/\/$/, '');
/** #620 A.1: one suite per map. Runner maps reuse the meander script; the delta is the raft. */
const MAP_CASES = {
  glacial: { script: '/verification/fixtures/input/meander_run.json', query: '' },
  lumber: { script: '/verification/fixtures/input/meander_run.json', query: '' },
  meander: { script: '/verification/fixtures/input/meander_run.json', query: '' },
  hydro: { script: '/verification/fixtures/input/meander_run.json', query: '' },
  // The main-thread raft, the one the scripted clock steps (replay_smoke.mjs `delta-raft`).
  delta: { script: '/verification/fixtures/input/delta_raft_run.json', query: 'vehicle=raft' },
};
const MAPS = (() => {
  const raw = (process.env.PERF_TRACE_MAPS ?? 'meander,workshop').trim();
  const list = raw === 'all' ? Object.keys(MAP_CASES) : raw.split(',').map((m) => m.trim()).filter(Boolean);
  for (const m of list) if (!MAP_CASES[m] && m !== 'workshop' && m !== 'expedition') throw new Error(`unknown PERF_TRACE_MAPS entry '${m}' (${Object.keys(MAP_CASES).join(', ')}, workshop, expedition)`);
  return list;
})();
const REQUIRE_BASELINE = process.env.PERF_TRACE_REQUIRE_BASELINE === '1';
const HEAP_MAX_MB = Number(process.env.PERF_TRACE_HEAP_MAX_MB ?? '300');
const HEAP_GROWTH = Number(process.env.PERF_TRACE_HEAP_GROWTH ?? '0.25');
const RESOURCE_GROWTH = Number(process.env.PERF_TRACE_RESOURCE_GROWTH ?? '0.10');
/** #620 C.1: walked twice after the appends; the second walk must compile nothing. */
const PRESET_CYCLE = ['medium', 'low', 'ultra', 'high'];
/** The anti-aliasing tier each preset must have committed when its programs are counted (postFrameParams `aaTierFor`). */
const PRESET_AA = { low: 'none', medium: 'smaa', high: 'traa', ultra: 'traa' };
/**
 * Frames drawn at each preset, one at a time. Two, because three finishes some node materials on a
 * graph's second frame (BloomNode's high-pass and composite). No more, so the camera barely moves
 * and scenery scrolling into view is not counted as a preset compile.
 */
const PRESET_DRAWS = 2;
/** Wall ms after a preset change, for the React commit and any lazy chunk it asks for. */
const PRESET_SETTLE_MS = 250;
/** The ratchet on the second walk: the suite's `presetMaxCompiles` (tolerance.json) unless overridden; the target is 0. */
const PRESET_MAX_OVERRIDE = process.env.PERF_TRACE_PRESET_MAX_COMPILES;
function presetMaxCompiles(map) {
  if (PRESET_MAX_OVERRIDE !== undefined) return Number(PRESET_MAX_OVERRIDE);
  const value = readJson(path.join(BASELINE_DIR, 'tolerance.json')).suites?.[map]?.presetMaxCompiles;
  return typeof value === 'number' ? value : 0;
}
const SECONDS = Math.max(5, Number(process.env.PERF_TRACE_SECONDS ?? '30'));
const RUNS = Math.max(1, Number(process.env.PERF_TRACE_RUNS ?? '3'));
const UPDATE = process.env.UPDATE_PERF_BASELINE === '1';
const LIVE_MS = Math.max(0, Number(process.env.PERF_TRACE_LIVE_MS ?? '30000'));
const LIVE_QUERY =
  'map=meander&cleanTest=1&renderer=webgl&screenshot=1&taa=1&renderScaleSweep=1&vehicle=raft&trace=1';
const LIVE_TRACKS = ['main', 'sim worker'];
const RENDER_SCALE_SWEEP = [1, 0.5, 1];
const RENDER_SCALE_HOLD_MS = Math.max(500, Number(process.env.PERF_TRACE_SCALE_HOLD_MS ?? '1500'));
/** And at least this many drawn frames per scale, so a slow renderer still draws each one. */
const RENDER_SCALE_HOLD_FRAMES = 3;
/** Drawn frames with no new program / texture / geometry before the sweep starts. */
const LIVE_SETTLE_FRAMES = 8;
const LIVE_SETTLE_TIMEOUT_MS = 120_000;
const FRAMES_PER_SECOND = 60;
const MAX_ALIGN_ERROR_MS = 1;
// taa=1: a capture run accumulates no frames, and this gate measures the passes a player gets (#669 A).
// spawnProfile=1: segment-mount user-timing marks to wait on, and the boot preset held (no adaptive ladder).
export const queryFor = (map) => {
  const c = MAP_CASES[map];
  return `map=${map}&cleanTest=1&renderer=webgl&screenshot=1&taa=1&trace=1&spawnProfile=1${c.query ? `&${c.query}` : ''}&input=script:${c.script}`;
};
const APPENDS = Math.max(0, Number(process.env.PERF_TRACE_APPENDS ?? '32'));
/**
 * #620 B.1: sim frames stepped (and the last drawn) after each append's mount,
 * so `mount-first-frame` — the frame that first draws a segment — has a sample
 * per append. Counters are read from the stepped window only, so these frames
 * leave the draw-call gate's population as it was.
 */
const APPEND_FRAMES = Math.max(0, Number(process.env.PERF_TRACE_APPEND_FRAMES ?? '1'));
const MOUNT_TIMEOUT_MS = 30_000;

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

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

export async function serveFixtures(page) {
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

/** `<track label>/<span name>` → durations (ms), spans starting at or after `fromUs`. */
export function spanDurations(trace, fromUs = -Infinity) {
  const labels = new Map();
  for (const e of trace.traceEvents) if (e.ph === 'M' && e.name === 'thread_name') labels.set(e.tid, e.args.name);
  const out = new Map();
  for (const e of trace.traceEvents) {
    if (e.ph !== 'X' || e.ts < fromUs) continue;
    const key = `${labels.get(e.tid) ?? e.tid}/${e.name}`;
    if (!out.has(key)) out.set(key, []);
    out.get(key).push(e.dur / 1000);
  }
  return out;
}

export function metricsOf(durations, counters = new Map()) {
  const metrics = {};
  const rows = new Map([...durations, ...counters]);
  for (const [key, list] of [...rows].sort(([a], [b]) => a.localeCompare(b))) {
    metrics[key] = { n: list.length, p50: round(quantile(list, 0.5)), p95: round(quantile(list, 0.95)) };
  }
  return metrics;
}

function counterValues(trace, fromUs = -Infinity, toUs = Infinity) {
  const counters = new Map();
  for (const event of trace.traceEvents) {
    if (event.ph !== 'C' || event.ts < fromUs || event.ts > toUs) continue;
    const key = `main/${event.name}`;
    if (!counters.has(key)) counters.set(key, []);
    counters.get(key).push(Number(event.args?.value));
  }
  return counters;
}

function counterSamples(trace, name, fromUs, toUs = Infinity) {
  return trace.traceEvents
    .filter((event) => event.ph === 'C' && event.name === name && event.ts >= fromUs && event.ts <= toUs)
    .map((event) => ({ at: event.ts, value: Number(event.args?.value) }));
}

function renderScaleSweepMetrics(trace, fromUs, toUs, dimensions, bootDimensions) {
  const frames = trace.traceEvents
    .filter((event) => event.ph === 'X' && event.name === 'frame' && event.ts >= fromUs && event.ts <= toUs)
    .map((event) => event.dur / 1000);
  const textures = counterSamples(trace, 'renderer textures', fromUs, toUs).map((sample) => sample.value);
  const pixelRatios = counterSamples(trace, 'renderer pixel ratio', fromUs, toUs).map((sample) => sample.value);
  const dprCeiling = counterSamples(trace, 'renderer DPR ceiling', fromUs, toUs).map((sample) => sample.value);
  const firstBound = counterSamples(trace, 'render targets first bound', fromUs, toUs).map((sample) => sample.value);
  const resizes = counterSamples(trace, 'render target resizes', fromUs, toUs).map((sample) => sample.value);
  return {
    bootDimensions,
    dimensions,
    frameMs: {
      n: frames.length,
      p95: round(quantile(frames, 0.95)),
      worst: round(Math.max(...frames)),
    },
    textures: {
      first: textures[0] ?? null,
      last: textures.at(-1) ?? null,
      max: textures.length ? Math.max(...textures) : null,
    },
    pixelRatio: {
      first: pixelRatios[0] ?? null,
      last: pixelRatios.at(-1) ?? null,
      values: [...new Set(pixelRatios)],
    },
    dprCeiling: [...new Set(dprCeiling)],
    renderTargetsFirstBound: {
      first: firstBound[0] ?? null,
      last: firstBound.at(-1) ?? null,
    },
    renderTargetResizes: {
      first: resizes[0] ?? null,
      last: resizes.at(-1) ?? null,
    },
    // Textures are left out: scenery the drifting raft first draws adds its own.
    texturesGrew: textures.length > 0 && Math.max(...textures) !== textures[0],
    allocationsStable:
      firstBound.length > 0 &&
      resizes.length > 0 &&
      Math.max(...firstBound) === firstBound[0] &&
      Math.max(...resizes) === resizes[0],
    drawingBufferStable:
      bootDimensions.width > 0 &&
      bootDimensions.height > 0 &&
      dimensions.length > 0 &&
      dimensions.every(
        (entry) => entry.width === bootDimensions.width && entry.height === bootDimensions.height,
      ),
  };
}

/** Every worker track against the offset its thread's timeOrigin gives; returns failures. */
export function checkAlignment(label, trace) {
  const failures = [];
  for (const t of trace.metadata.threads) {
    if (t.thread === 'main') continue;
    const miss = t.originOffsetMs === null ? Infinity : Math.abs(t.offsetMs - t.originOffsetMs);
    console.log(`  ${t.thread}: handshake vs timeOrigin ${round(miss, 3)} ms (bound ±${t.alignErrorMs} ms)`);
    if (!(miss < MAX_ALIGN_ERROR_MS)) {
      failures.push(`${label}: ${t.thread} track misaligned by ${round(miss, 3)} ms (limit ${MAX_ALIGN_ERROR_MS} ms)`);
    }
  }
  return failures;
}

export async function launch() {
  return puppeteer.launch({
    headless: 'new',
    ignoreDefaultArgs: true,
    executablePath: resolveChromePath(),
    protocolTimeout: 300_000,
    args: CHROME_ARGS,
  });
}

/** Recording from boot, and the menu's Start armed. */
async function waitForMenu(page) {
  await page.waitForFunction(() => window.__watershed?.trace?.recording() === true, { timeout: 60_000 });
  await page.waitForFunction(
    () => {
      const btn = document.querySelector('.start-menu-start-btn');
      return !!btn && !btn.disabled;
    },
    { timeout: 90_000 },
  );
}

export async function clickStart(page) {
  await waitForMenu(page);
  await page.evaluate(() => document.querySelector('.start-menu-start-btn').click());
}

/**
 * The shader warm-up lands at the menu: its compile, then the warm frame on the
 * next menu frame (ShaderWarmup.tsx). Start before the warm frame and the run
 * pre-empts it (`warmFrameSkipped`), so wait here, at the menu, as
 * shader_warmup_report.mjs does. Under the TSL default the compile outlasts a
 * prompt Start on SwiftShader, which is how the live phase used to wait 120 s
 * for a warm frame that could no longer be drawn (#623 A.2).
 */
async function waitForWarmup(page) {
  const tap = await page.waitForFunction(
    () => {
      const t = window.__watershed?.shaderWarmup;
      if (!t?.warm) return null;
      if (t.warmFrameSkipped) return { skipped: true };
      return t.warmFrame === null ? null : { skipped: false };
    },
    { polling: 250, timeout: 120_000 },
  );
  if ((await tap.jsonValue()).skipped) throw new Error('the run started before the warm frame drew (warmFrameSkipped)');
}

/**
 * #620 A.2: the JS heap after a forced GC and what the renderer holds. The GC
 * makes two samples comparable (a run's garbage is not growth).
 */
export async function sampleMemory(page, cdp, label) {
  await cdp.send('HeapProfiler.collectGarbage');
  const heap = await cdp.send('Runtime.getHeapUsage');
  const resources = await page.evaluate(() => window.__watershed?.rendererResources ?? null);
  return {
    label,
    heapMB: round(heap.usedSize / 1_048_576, 2),
    // Typed arrays, which the heap does not count.
    arraysMB: round((heap.backingStorageSize ?? 0) / 1_048_576, 2),
    programs: resources?.programs ?? null,
    textures: resources?.textures ?? null,
    geometries: resources?.geometries ?? null,
  };
}

/**
 * #620 C.1: programs compiled by each of two walks through PRESET_CYCLE (the
 * boot preset last), and which: a label per program a step added.
 */
async function presetCycle(page) {
  const labels = () => page.evaluate(() => window.__watershed?.rendererPrograms ?? null);
  const walks = [];
  const wrongTier = [];
  // The game holds a changed AA tier for 90 frames; two drawn frames per preset would never switch it (#668 B).
  await page.evaluate(() => window.__watershedScreenshot.setAaTierHold(1));
  for (let walk = 0; walk < 2; walk += 1) {
    let before = await labels();
    const added = [];
    for (const preset of PRESET_CYCLE) {
      await page.evaluate((q) => window.__watershedScreenshot.setQuality(q), preset);
      await sleep(PRESET_SETTLE_MS);
      for (let draw = 0; draw < PRESET_DRAWS; draw += 1) {
        await page.evaluate(() => window.__watershedScreenshot.stepScripted(1));
      }
      const tier = await page.evaluate(() => window.__watershed?.postAaTier ?? null);
      if (tier !== PRESET_AA[preset]) wrongTier.push(`${preset} drew with ${tier}, not ${PRESET_AA[preset]}`);
      const after = await labels();
      if (before === null || after === null) {
        walks.push(null);
        break;
      }
      const seen = new Map();
      for (const l of before) seen.set(l, (seen.get(l) ?? 0) + 1);
      for (const l of after) {
        const left = seen.get(l) ?? 0;
        if (left > 0) seen.set(l, left - 1);
        else added.push(`${preset}: ${l}`);
      }
      before = after;
    }
    if (walks.length === walk) walks.push(added);
  }
  await page.evaluate(() => window.__watershedScreenshot.setAaTierHold(null));
  return {
    wrongTier,
    cycle: PRESET_CYCLE,
    firstWalk: walks[0]?.length ?? null,
    secondWalk: walks[1]?.length ?? null,
    firstWalkPrograms: walks[0],
    secondWalkPrograms: walks[1],
  };
}

/** Resolve after `n` frames the page has actually drawn (rAF), however slow they are. */
async function renderedFrames(page, n) {
  await page.evaluate(
    (count) =>
      new Promise((resolve) => {
        let seen = 0;
        const tick = () => (++seen >= count ? resolve() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      }),
    n,
  );
}

/**
 * The live run settled, counted in the run's own progress rather than wall
 * time (a fixed 10 s saw four frames under SwiftShader's TSL default, #623
 * A.2): the first-3-sim-s window closed (`shaderWarmup.firstRun`, which also
 * releases the warm frame's targets), then the renderer's programs / textures
 * / geometries unchanged for LIVE_SETTLE_FRAMES drawn frames in a row.
 */
async function settleRun(page) {
  await page.waitForFunction(() => window.__watershed?.shaderWarmup?.firstRun != null, {
    polling: 250,
    timeout: LIVE_SETTLE_TIMEOUT_MS,
  });
  await page.waitForFunction(
    (frames) =>
      new Promise((resolve) => {
        let still = 0;
        let last = '';
        const tick = () => {
          const r = window.__watershed?.rendererResources;
          const now = r ? `${r.programs}/${r.textures}/${r.geometries}` : '';
          still = now !== '' && now === last ? still + 1 : 0;
          last = now;
          if (still >= frames) resolve(true);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    { timeout: LIVE_SETTLE_TIMEOUT_MS },
    LIVE_SETTLE_FRAMES,
  );
}

/** The live phase: a free-running raft, so the sim worker steps. */
async function liveRun() {
  const browser = await launch();
  const pageErrors = [];
  try {
    const page = await browser.newPage();
    // At DPR 1 the high preset's ceiling of 2 still resolves to 1, so a
    // render-scale sweep would leave the drawing buffer unchanged.
    await page.setViewport({ width: 480, height: 270, deviceScaleFactor: 2 });
    page.on('pageerror', (e) => pageErrors.push(e.message || String(e)));
    console.log(`\n[live] ${BASE_URL}/?${LIVE_QUERY} for ${LIVE_MS / 1000} s`);
    await page.goto(`${BASE_URL}/?${LIVE_QUERY}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await waitForMenu(page);
    // Warm at the menu, then Start: the sweep measures a warmed run. The
    // recipes' textures (KTX2 + transcoder) re-arm the loading manager, so
    // Start reads "Preparing…" again until they land: clickStart re-waits.
    await waitForWarmup(page);
    await clickStart(page);
    await page.waitForFunction(
      () =>
        typeof window.__watershedScreenshot?.setRenderScale === 'function' &&
        typeof window.__watershedScreenshot?.getRenderScale === 'function',
      { timeout: 60_000 },
    );
    const settleStart = Date.now();
    await settleRun(page);
    const settledMs = Date.now() - settleStart;
    console.log(`  settled ${round(settledMs / 1000, 1)} s after Start`);
    const bootDimensions = await page.evaluate(() => {
      const canvas = document.querySelector('canvas');
      const context = canvas?.getContext('webgl2') ?? canvas?.getContext('webgl');
      return {
        width: context?.drawingBufferWidth ?? null,
        height: context?.drawingBufferHeight ?? null,
      };
    });
    const sweepStartUs = (await page.evaluate(() => performance.now())) * 1000;
    const dimensions = [];
    for (const scale of RENDER_SCALE_SWEEP) {
      await page.evaluate((value) => window.__watershedScreenshot.setRenderScale(value), scale);
      await sleep(RENDER_SCALE_HOLD_MS);
      await renderedFrames(page, RENDER_SCALE_HOLD_FRAMES);
      dimensions.push(
        await page.evaluate((value) => {
          const canvas = document.querySelector('canvas');
          const context = canvas?.getContext('webgl2') ?? canvas?.getContext('webgl');
          return {
            scale: value,
            actualScale: window.__watershedScreenshot.getRenderScale(),
            width: context?.drawingBufferWidth ?? null,
            height: context?.drawingBufferHeight ?? null,
          };
        }, scale),
      );
      if (scale === 0.5) {
        await page.screenshot({
          path: path.join(OUT_DIR, 'render-scale-0.5.png'),
          fullPage: false,
        });
      }
    }
    await sleep(Math.max(0, LIVE_MS - settledMs - RENDER_SCALE_SWEEP.length * RENDER_SCALE_HOLD_MS));
    const sweepEndUs = (await page.evaluate(() => performance.now())) * 1000;
    // stop() re-measures every worker's clock offset and keeps the shorter
    // round trip: on a page still drawing, every SYNC reply waits behind a
    // frame (seconds each under SwiftShader), so no round can bound the offset
    // to 1 ms. A blank tab in front hides this one: no rAF, an idle main
    // thread, the quiet page the handshake is written for (#623 A.2).
    const front = await browser.newPage();
    await front.bringToFront();
    await page.waitForFunction(() => document.visibilityState === 'hidden', { timeout: 10_000 });
    const trace = JSON.parse(await page.evaluate(async () => JSON.stringify(await window.__watershed.trace.stop())));
    return { ok: true, trace, pageErrors, sweepStartUs, sweepEndUs, bootDimensions, dimensions };
  } catch (err) {
    return { ok: false, reason: String(err?.message || err), pageErrors };
  } finally {
    await browser.close().catch(() => {});
  }
}

async function runOnce(map, runIdx) {
  const pageErrors = [];
  const browser = await launch();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    page.on('pageerror', (e) => pageErrors.push(e.message || String(e)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') pageErrors.push(`console: ${msg.text()}`);
    });
    await serveFixtures(page);
    const cdp = await page.createCDPSession();
    const query = queryFor(map);
    console.log(`\n[${map} run ${runIdx}] ${BASE_URL}/?${query}`);
    await page.goto(`${BASE_URL}/?${query}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await clickStart(page);
    await page.waitForFunction(() => !!window.__watershedScreenshot?.stepScripted, { timeout: 60_000 });
    const readyDeadline = Date.now() + 120_000;
    while (!(await page.evaluate(() => window.__watershedScreenshot.isScriptedReady()))) {
      if (Date.now() > readyDeadline) throw new Error('scripted run never went live');
      await sleep(250);
    }

    const memory = [await sampleMemory(page, cdp, 'start')];
    const calibrationMs = await page.evaluate(`(${CALIBRATE_SOURCE})(15).ms`);
    const fromMs = await page.evaluate(() => performance.now());
    for (let s = 1; s <= SECONDS; s += 1) {
      const stepped = await page.evaluate((n) => window.__watershedScreenshot.stepScripted(n), FRAMES_PER_SECOND);
      if (stepped !== FRAMES_PER_SECOND) throw new Error(`stepScripted advanced ${stepped}/${FRAMES_PER_SECOND} frames`);
    }
    const steppedToMs = await page.evaluate(() => performance.now());
    const telemetry = await page.evaluate(() => window.__watershedScreenshot.getScriptedTelemetry());
    memory.push(await sampleMemory(page, cdp, 'run'));
    let appended = 0;
    for (let a = 0; a < APPENDS; a += 1) {
      const before = await page.evaluate(() => performance.getEntriesByName('segment-mount').length);
      if (!(await page.evaluate(() => window.__watershedScreenshot.advanceTreadmill()))) break;
      appended += 1;
      await page
        .waitForFunction((n) => performance.getEntriesByName('segment-mount').length > n, { timeout: MOUNT_TIMEOUT_MS, polling: 50 }, before)
        .catch(() => {});
      if (APPEND_FRAMES > 0) await page.evaluate((n) => window.__watershedScreenshot.stepScripted(n), APPEND_FRAMES);
    }
    const json = await page.evaluate(async () => JSON.stringify(await window.__watershed.trace.stop()));
    const trace = JSON.parse(json);
    memory.push(await sampleMemory(page, cdp, 'end'));
    const presets = runIdx === 1 ? await presetCycle(page) : null;
    console.log(
      `  memory ${memory.map((m) => `${m.label} ${m.heapMB} MB / ${m.programs} prog / ${m.textures} tex / ${m.geometries} geo`).join('; ')}` +
        (presets ? `; preset walks compiled ${presets.firstWalk} then ${presets.secondWalk} programs` : ''),
    );
    console.log(
      `  calibration ${calibrationMs.toFixed(2)} ms; ${SECONDS} sim s to segment ${telemetry.segmentIndex}, ${appended} appends; ` +
        `${trace.traceEvents.length} events; threads ${trace.metadata.threads
          .map((t) => `${t.thread} (${t.events} ev, ${t.dropped} dropped, ±${t.alignErrorMs} ms)`)
          .join(', ')}`,
    );
    return { ok: true, trace, calibrationMs, fromUs: fromMs * 1000, steppedToUs: steppedToMs * 1000, pageErrors, memory, presets };
  } catch (err) {
    return { ok: false, reason: String(err?.message || err), pageErrors };
  } finally {
    await browser.close().catch(() => {});
  }
}

/** Growth from `a` to `b` as a fraction; null when either is missing or `a` is 0. */
const growth = (a, b) => (a === null || b === null || !(a > 0) ? null : b / a - 1);

/**
 * #620 A.2 / C.1 gates over one map's runs: each growth keeps its smallest
 * value across runs (the least disturbed), as the p95s do.
 */
function memoryGates(map, runs) {
  const failures = [];
  const presetMax = presetMaxCompiles(map);
  const at = (r, label) => r.memory.find((m) => m.label === label);
  const least = (field) => {
    const values = runs.map((r) => growth(at(r, 'run')?.[field] ?? null, at(r, 'end')?.[field] ?? null)).filter((v) => v !== null);
    return values.length ? Math.min(...values) : null;
  };
  const endHeap = Math.min(...runs.map((r) => at(r, 'end')?.heapMB ?? Infinity));
  const summary = {
    heapEndMB: Number.isFinite(endHeap) ? endHeap : null,
    heapGrowth: least('heapMB'),
    textureGrowth: least('textures'),
    geometryGrowth: least('geometries'),
    programGrowth: least('programs'),
    presets: runs[0].presets,
    perRun: runs.map((r) => r.memory),
  };
  const pct = (v) => (v === null ? 'n/a' : `${(v * 100).toFixed(1)} %`);
  console.log(
    `\n[perf-trace ${map}] memory (after GC): end heap ${summary.heapEndMB} MB (max ${HEAP_MAX_MB}); run → end heap ${pct(summary.heapGrowth)} ` +
      `(max ${pct(HEAP_GROWTH)}), textures ${pct(summary.textureGrowth)}, geometries ${pct(summary.geometryGrowth)} (max ${pct(RESOURCE_GROWTH)}), ` +
      `programs ${pct(summary.programGrowth)} (reported)`,
  );
  if (!(summary.heapEndMB !== null && summary.heapEndMB <= HEAP_MAX_MB)) failures.push(`${map}: end-of-run heap ${summary.heapEndMB} MB over ${HEAP_MAX_MB} MB`);
  if (summary.heapGrowth === null || summary.heapGrowth > HEAP_GROWTH) failures.push(`${map}: heap grew ${pct(summary.heapGrowth)} from run to end (max ${pct(HEAP_GROWTH)})`);
  for (const [name, value] of [['textures', summary.textureGrowth], ['geometries', summary.geometryGrowth]]) {
    if (value !== null && value > RESOURCE_GROWTH) failures.push(`${map}: ${name} grew ${pct(value)} from run to end (max ${pct(RESOURCE_GROWTH)})`);
  }
  const presets = summary.presets;
  if (presets) {
    console.log(
      `[perf-trace ${map}] preset walk ${presets.cycle.join(' → ')}: first ${presets.firstWalk} programs, ` +
        `second ${presets.secondWalk} (max ${presetMax}, target 0)${presets.secondWalk ? `: ${presets.secondWalkPrograms.join('; ')}` : ''}`,
    );
    if (presets.secondWalk === null) failures.push(`${map}: preset walk could not read the programs`);
    else if (presets.secondWalk > presetMax) {
      failures.push(`${map}: a second walk through the presets compiled ${presets.secondWalk} programs (max ${presetMax})`);
    }
    for (const wrong of new Set(presets.wrongTier)) failures.push(`${map}: preset walk: ${wrong}`);
  }
  return { summary, failures };
}

/** Maps go through `runOnce`; the Workshop suite (perf_trace_workshop.mjs) hands its runs in here too. */
export function gateMetrics(map, runs, note) {
  const failures = [];
  // Smallest p95 / p50 per metric across runs; the smallest calibration likewise.
  const perRun = runs.map((r) =>
    metricsOf(withWindows(spanDurations(r.trace, r.fromUs)), counterValues(r.trace, r.fromUs, r.steppedToUs)),
  );
  const metrics = {};
  for (const key of new Set(perRun.flatMap((m) => Object.keys(m)))) {
    const rows = perRun.map((m) => m[key]).filter(Boolean);
    metrics[key] = {
      n: Math.min(...rows.map((r) => r.n)),
      p50: Math.min(...rows.map((r) => r.p50)),
      p95: Math.min(...rows.map((r) => r.p95)),
    };
  }
  const current = { calibrationMs: Math.min(...runs.map((r) => r.calibrationMs)), metrics };
  writeBaseline(map, { ...current, note }, path.join(OUT_DIR, `${map}.candidate.json`));

  if (UPDATE) {
    const file = writeBaseline(map, { ...current, note });
    console.log(`[perf-trace] baseline written: ${path.relative(REPO_ROOT, file)}`);
  } else if (!fs.existsSync(baselinePath(map))) {
    const msg = `${map}: no committed baseline (perf-baselines/${map}.json); its candidate is in the artifact`;
    if (REQUIRE_BASELINE) failures.push(msg);
    else {
      console.warn(`[perf-trace] ${msg} — reported only:`);
      console.table(Object.entries(metrics).map(([key, m]) => ({ key, ...m })));
    }
  } else {
    const baseline = readJson(baselinePath(map));
    const tolerance = readJson(path.join(BASELINE_DIR, 'tolerance.json'));
    const result = compareToBaseline(map, current, baseline, tolerance);
    if (!reportComparison(`perf-trace ${map}`, result, current, baseline)) failures.push(`${map}: p95 regression past tolerance (above)`);
  }
  return failures;
}

async function traceMap(map) {
  const failures = [];
  const runs = [];
  for (let i = 1; i <= RUNS; i += 1) {
    const r = await runOnce(map, i);
    if (!r.ok) {
      console.error(`[perf-trace] ${map} run ${i} failed: ${r.reason}`);
      for (const e of r.pageErrors.slice(0, 20)) console.error(`  page: ${e}`);
      process.exit(1);
    }
    runs.push(r);
    if (i === 1) fs.writeFileSync(path.join(OUT_DIR, `${map}-run1.trace.json`), JSON.stringify(r.trace));
    failures.push(...checkAlignment(`${map} run ${i}`, r.trace));
  }

  failures.push(
    ...gateMetrics(map, runs, `scripted ${map}, ${SECONDS} sim s, min of ${RUNS} runs; SwiftShader (render spans are not GPU numbers)`),
  );

  const memory = memoryGates(map, runs);
  fs.writeFileSync(path.join(OUT_DIR, `${map}.resources.json`), `${JSON.stringify(memory.summary, null, 2)}\n`);
  failures.push(...memory.failures);
  return failures;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  console.log(`[perf-trace] ${SECONDS} sim s × ${RUNS} runs, maps ${MAPS.join(', ')}${UPDATE ? ' (updating baselines)' : ''}`);
  const failures = [];
  for (const map of MAPS) {
    failures.push(...(map === 'workshop' ? await traceWorkshop(RUNS) : map === 'expedition' ? await traceExpedition() : await traceMap(map)));
    if (map === 'meander') failures.push(...(await traceWaterfall()));
  }

  if (LIVE_MS > 0 && MAPS.includes('meander')) {
    const live = await liveRun();
    if (!live.ok) {
      failures.push(`live phase failed: ${live.reason}`);
      for (const e of live.pageErrors.slice(0, 20)) console.error(`  page: ${e}`);
    } else {
      fs.writeFileSync(path.join(OUT_DIR, 'live-raft.trace.json'), JSON.stringify(live.trace));
      const threads = live.trace.metadata.threads.map((t) => t.thread);
      const gpu = live.trace.traceEvents.some((e) => e.ph === 'C' && e.name === 'gpu frame ms');
      console.log(`  tracks: ${threads.join(', ')}; GPU counter ${gpu ? 'present' : 'absent (no timer query on this GPU)'}`);
      const sweep = renderScaleSweepMetrics(
        live.trace,
        live.sweepStartUs,
        live.sweepEndUs,
        live.dimensions,
        live.bootDimensions,
      );
      fs.writeFileSync(path.join(OUT_DIR, 'render-scale-sweep.json'), JSON.stringify(sweep, null, 2));
      console.log(`  render-scale sweep: ${JSON.stringify(sweep)}`);
      if (!sweep.allocationsStable) failures.push('render-scale sweep: render targets bound or resized after warm-up');
      if (sweep.texturesGrew) {
        console.log(
          `  render-scale sweep: textures ${sweep.textures.first} → ${sweep.textures.max} (reported only: scenery drawn during the sweep adds its own)`,
        );
      }
      if (!sweep.drawingBufferStable) failures.push('render-scale sweep: drawing buffer dimensions changed');
      for (const want of LIVE_TRACKS) {
        if (!threads.includes(want)) failures.push(`live phase: no ${want} track (raise PERF_TRACE_LIVE_MS on a slow box)`);
      }
      failures.push(...checkAlignment('live', live.trace));
      console.table(
        Object.entries(metricsOf(spanDurations(live.trace), counterValues(live.trace)))
          .filter(([key]) => !key.startsWith('main/'))
          .map(([key, m]) => ({ key, ...m })),
      );
    }
  }

  if (failures.length > 0) {
    for (const f of failures) console.error(`  ✗ ${f}`);
    process.exit(1);
  }
  console.log('[perf-trace] ✓ pass');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('[perf-trace] fatal:', err);
    process.exit(1);
  });
}
