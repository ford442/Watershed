/**
 * perf_trace_waterfall.mjs — the waterfall pose of `pnpm test:perf-trace` (#668 B; #595's
 * remainder). Segment 14 of the meander is the waterfall, where CLAUDE.md asks 55 FPS with 400
 * particles. One page teleports there and draws DRAWS frames one at a time.
 *
 * SwiftShader says nothing about GPU time, so this gates what holds on any box:
 *   - the run is on segment 14 and the spray flies at least `minDroplets`
 *     (the `waterfall droplets` counter);
 *   - no frame makes more than `maxDrawCalls` draw calls (a count: a ratchet);
 *   - no page error.
 * The limits are `suites.meander.waterfallPose` in perf-baselines/tolerance.json.
 * The main thread's frame times are printed and written to `waterfall.json`, never gated: under
 * SwiftShader the thread waits on software rasterising. The 55 FPS promise needs a real GPU.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASELINE_DIR, quantile, readJson } from './perfBaseline.mjs';
import { BASE_URL, clickStart, launch, queryFor, serveFixtures, sleep, spanDurations } from './perf_trace_smoke.mjs';

const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'output', 'perf-trace');
const SEGMENT = 14;
const DRAWS = 60;
/** Mount measures unchanged for this long, ms: the teleport's appends are all in. */
const SETTLE_MS = 3_000;
const SETTLE_TIMEOUT_MS = 180_000;

async function settleMounts(page) {
  const mounts = () => page.evaluate(() => performance.getEntriesByName('segment-mount').length);
  const deadline = Date.now() + SETTLE_TIMEOUT_MS;
  let seen = await mounts();
  let since = Date.now();
  while (Date.now() - since < SETTLE_MS) {
    if (Date.now() > deadline) throw new Error('segments were still mounting after the teleport');
    await sleep(250);
    const now = await mounts();
    if (now !== seen) {
      seen = now;
      since = Date.now();
    }
  }
}

async function drawPose(page) {
  await page.goto(`${BASE_URL}/?${queryFor('meander')}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await clickStart(page);
  await page.waitForFunction(() => !!window.__watershedScreenshot?.stepScripted, { timeout: 60_000 });
  await page.waitForFunction(() => window.__watershedScreenshot.isScriptedReady(), { timeout: 120_000, polling: 250 });
  // A teleport moves the body, not the treadmill: build as far as the segment after it first.
  for (let a = 0; a <= SEGMENT + 1; a += 1) {
    if (await page.evaluate((i) => !!window.__watershedScreenshot.getSpawnPoints()[i + 1], SEGMENT)) break;
    if (!(await page.evaluate(() => window.__watershedScreenshot.advanceTreadmill()))) throw new Error('the treadmill would not advance');
    await sleep(250);
  }
  await settleMounts(page);
  const moved = await page.evaluate((i) => window.__watershedScreenshot.teleportToSegment(i), SEGMENT);
  if (!moved) throw new Error(`teleport to segment ${SEGMENT} did not land`);
  await settleMounts(page);
  // One frame to draw what just mounted: its first-draw cost is not the pose's.
  await page.evaluate(() => window.__watershedScreenshot.stepScripted(1));
  const fromMs = await page.evaluate(() => performance.now());
  for (let i = 0; i < DRAWS; i += 1) await page.evaluate(() => window.__watershedScreenshot.stepScripted(1));
  const toMs = await page.evaluate(() => performance.now());
  const telemetry = await page.evaluate(() => window.__watershedScreenshot.getScriptedTelemetry());
  const trace = JSON.parse(await page.evaluate(async () => JSON.stringify(await window.__watershed.trace.stop())));
  return { trace, fromUs: fromMs * 1000, toUs: toMs * 1000, segmentIndex: telemetry.segmentIndex };
}

/** The pose's numbers over the drawn window. */
function measure({ trace, fromUs, toUs, segmentIndex }) {
  const counter = (name) =>
    trace.traceEvents
      .filter((e) => e.ph === 'C' && e.name === name && e.ts >= fromUs && e.ts <= toUs)
      .map((e) => Number(e.args?.value));
  const frames = (spanDurations(trace, fromUs).get('main/frame') ?? []).slice(0, DRAWS);
  const droplets = counter('waterfall droplets');
  const drawCalls = counter('renderer draw calls');
  return {
    segmentIndex,
    droplets: droplets.length ? Math.max(...droplets) : 0,
    drawCalls: drawCalls.length ? Math.max(...drawCalls) : null,
    frameP50Ms: quantile(frames, 0.5),
    frameP95Ms: quantile(frames, 0.95),
  };
}

export async function traceWaterfall() {
  const limits = readJson(path.join(BASELINE_DIR, 'tolerance.json')).suites.meander.waterfallPose;
  const pageErrors = [];
  const browser = await launch();
  let pose;
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    page.on('pageerror', (e) => pageErrors.push(e.message || String(e)));
    await serveFixtures(page);
    console.log(`\n[waterfall] ${BASE_URL}/?${queryFor('meander')}, segment ${SEGMENT}`);
    pose = measure(await drawPose(page));
  } catch (err) {
    return [`waterfall pose: ${String(err?.message || err)}`, ...pageErrors.slice(0, 20)];
  } finally {
    await browser.close().catch(() => {});
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'waterfall.json'), JSON.stringify({ ...pose, limits }, null, 2));
  console.log(`  ${JSON.stringify(pose)}`);

  const failures = [];
  if (pose.segmentIndex !== SEGMENT) failures.push(`waterfall pose: on segment ${pose.segmentIndex}, not ${SEGMENT}`);
  if (!(pose.droplets >= limits.minDroplets)) failures.push(`waterfall pose: ${pose.droplets} droplets (< ${limits.minDroplets})`);
  if (pose.drawCalls === null || pose.drawCalls > limits.maxDrawCalls) {
    failures.push(`waterfall pose: ${pose.drawCalls} draw calls (max ${limits.maxDrawCalls})`);
  }
  if (pageErrors.length) failures.push(`waterfall pose: ${pageErrors.length} page errors, first: ${pageErrors[0]}`);
  return failures;
}
