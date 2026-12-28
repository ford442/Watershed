/**
 * perf_trace_workshop.mjs — the `workshop` suite of `pnpm test:perf-trace` (#658 B.4): the River
 * Workshop with its live preview running, while a canyon width is edited.
 *
 * Each run opens `?editor=1` on a blank river, waits for the preview's first water, then sets the
 * selected segment's Width EDITS times through the inspector, as a player would, and times each
 * from the input event to the flood line of the edited river (`.ws-preview-bar[data-revision]`
 * goes up when the readout is that river's).
 *
 * Gates that need no baseline, so they hold on any box:
 *   - edit → flood line within PERF_TRACE_EDIT_MAX_MS (1000: the issue's acceptance), every edit
 *     of the least-disturbed run;
 *   - the play run's slots (`runDigest`, src/sim/core/runDigest.ts) byte-identical from before the
 *     first edit to after the last: the preview is a run of its own;
 *   - the JS heap after a forced GC under PERF_TRACE_HEAP_MAX_MB;
 *   - no page error.
 * The preview's frame and worker spans go through the same baseline gate as the maps
 * (`perf-baselines/workshop.json`, reported only until one is committed from CI).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CALIBRATE_SOURCE } from './perfBaseline.mjs';
import { BASE_URL, checkAlignment, gateMetrics, launch, sleep } from './perf_trace_smoke.mjs';

const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'output', 'perf-trace');
const EDITS = [28, 44, 30, 46, 26, 40];
const EDIT_MAX_MS = Number(process.env.PERF_TRACE_EDIT_MAX_MS ?? '1000');
const HEAP_MAX_MB = Number(process.env.PERF_TRACE_HEAP_MAX_MB ?? '300');
const QUERY = 'editor=1&cleanTest=1&renderer=webgl&screenshot=1&no-pointer-lock=1&trace=1';

/** In the page: type a canyon width into the inspector; resolves with ms until its flood line is up. */
function editWidth(width, timeoutMs) {
  const bar = document.querySelector('.ws-preview-bar');
  const label = [...document.querySelectorAll('.ws-inspector label')].find((l) => l.textContent.trim() === 'Width');
  const input = label?.control ?? label?.parentElement?.querySelector('input');
  if (!bar || !input) return Promise.reject(new Error('no preview bar or Width field'));
  const before = Number(bar.dataset.revision);
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const seen = new MutationObserver(() => {
      if (Number(bar.dataset.revision) <= before) return;
      seen.disconnect();
      clearTimeout(late);
      resolve(performance.now() - t0);
    });
    const late = setTimeout(() => {
      seen.disconnect();
      reject(new Error(`no flood line ${timeoutMs} ms after a width edit`));
    }, timeoutMs);
    seen.observe(bar, { attributes: true, attributeFilter: ['data-revision'] });
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, String(width));
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function runOnce(i) {
  const pageErrors = [];
  const browser = await launch();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    page.on('pageerror', (e) => pageErrors.push(e.message || String(e)));
    const cdp = await page.createCDPSession();
    console.log(`\n[workshop run ${i}] ${BASE_URL}/?${QUERY}`);
    await page.goto(`${BASE_URL}/?${QUERY}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const blank = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Blank river');
    await page.waitForFunction(blank, { timeout: 90_000 });
    await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Blank river').click());
    await page.waitForFunction(() => Number(document.querySelector('.ws-preview-bar')?.dataset.revision) > 0, { timeout: 90_000 });
    await sleep(1_000);

    const digest = () => page.evaluate(() => JSON.stringify(window.__watershedScreenshot.getRunDigest()));
    const before = await digest();
    const calibrationMs = await page.evaluate(`(${CALIBRATE_SOURCE})(15).ms`);
    const fromMs = await page.evaluate(() => performance.now());
    const edits = [];
    for (const width of EDITS) {
      edits.push(Math.round(await page.evaluate(editWidth, width, 30_000)));
      await sleep(500);
    }
    const toMs = await page.evaluate(() => performance.now());
    const after = await digest();
    const trace = JSON.parse(await page.evaluate(async () => JSON.stringify(await window.__watershed.trace.stop())));
    await cdp.send('HeapProfiler.collectGarbage');
    const heapMB = Math.round((await cdp.send('Runtime.getHeapUsage')).usedSize / 1e5) / 10;
    console.log(`  edit → flood line ${edits.join(', ')} ms; heap ${heapMB} MB; calibration ${calibrationMs.toFixed(2)} ms`);
    return { trace, calibrationMs, fromUs: fromMs * 1000, steppedToUs: toMs * 1000, edits, heapMB, sameRun: before === after, slots: Object.keys(JSON.parse(before)).length, pageErrors };
  } finally {
    await browser.close().catch(() => {});
  }
}

export async function traceWorkshop(runCount) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const failures = [];
  const runs = [];
  for (let i = 1; i <= runCount; i += 1) {
    const r = await runOnce(i);
    runs.push(r);
    if (i === 1) fs.writeFileSync(path.join(OUT_DIR, 'workshop-run1.trace.json'), JSON.stringify(r.trace));
    failures.push(...checkAlignment(`workshop run ${i}`, r.trace));
    if (!r.sameRun) failures.push(`workshop run ${i}: the play run's state changed during an editing session`);
    if (r.slots === 0) failures.push(`workshop run ${i}: the run digest is empty`);
    for (const e of r.pageErrors) failures.push(`workshop run ${i}: page error ${e}`);
  }
  const worst = Math.min(...runs.map((r) => Math.max(...r.edits)));
  const heap = Math.min(...runs.map((r) => r.heapMB));
  console.log(`  workshop: slowest edit of the best run ${worst} ms (limit ${EDIT_MAX_MS}); heap ${heap} MB (limit ${HEAP_MAX_MB}); play run untouched over ${runs[0].slots} slots`);
  if (worst > EDIT_MAX_MS) failures.push(`workshop: a width edit took ${worst} ms to reach the flood line (limit ${EDIT_MAX_MS})`);
  if (heap > HEAP_MAX_MB) failures.push(`workshop: heap ${heap} MB after ${EDITS.length} edits (limit ${HEAP_MAX_MB})`);
  fs.writeFileSync(
    path.join(OUT_DIR, 'workshop.edits.json'),
    `${JSON.stringify(runs.map(({ edits, heapMB, sameRun }) => ({ edits, heapMB, sameRun })), null, 2)}\n`,
  );
  failures.push(...gateMetrics('workshop', runs, `${EDITS.length} width edits on a blank river, min of ${runCount} runs; SwiftShader`));
  return failures;
}
