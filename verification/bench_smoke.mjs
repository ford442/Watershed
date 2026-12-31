/**
 * bench_smoke.mjs — the graphics benchmark (#683 A) from the Options button's page to its report.
 *
 * `?bench=quick` walks the real matrix (every pose at every preset, on both maps) in a few frames
 * per cell: a software renderer cannot say how fast anything is, but it can say that
 *   - the run starts by itself, reaches every pose and ends with a report of all 16 cells;
 *   - the report names the adapter and nothing else of the machine (no user agent);
 *   - accepting the recommendation is the one thing the device keeps: no best, no last map;
 *   - leaving reloads the game with the menu, without `?bench`, on the map it came from;
 *   - the result screen has no serious or critical axe violation;
 *   - nothing left the page's origin, and the console has no errors.
 * A picture of each pose goes to verification/output/bench/ to look at.
 *
 * Usage:
 *   pnpm build && pnpm preview --host 127.0.0.1 --port 4173
 *   WATERSHED_URL=http://127.0.0.1:4173 pnpm test:bench-smoke
 *
 * Env: WATERSHED_URL, BENCH_SMOKE_SIZE (default 480x270; larger to look at the poses), BENCH_SMOKE_TIMEOUT_S (default 600),
 *      PUPPETEER_EXECUTABLE_PATH
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AxePuppeteer } from '@axe-core/puppeteer';
import puppeteer from 'puppeteer';

const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'output', 'bench');
const BASE_URL = (process.env.WATERSHED_URL ?? 'http://127.0.0.1:4173').replace(/\/$/, '');
const [WIDTH, HEIGHT] = (process.env.BENCH_SMOKE_SIZE ?? '480x270').split('x').map(Number);
const TIMEOUT_MS = Number(process.env.BENCH_SMOKE_TIMEOUT_S ?? '600') * 1000;
const POSES = ['Waterfall', 'Storm rain', 'Slot canyon', 'Delta water'];
const PRESETS = ['Low', 'Medium', 'High', 'Ultra'];

const CHROME_ARGS = [
  '--no-sandbox',
  '--headless=new',
  '--enable-unsafe-swiftshader',
  '--use-angle=swiftshader',
  '--use-gl=angle',
  '--ignore-gpu-blocklist',
  '--disable-dev-shm-usage',
  '--disable-gpu-sandbox',
  '--hide-scrollbars',
  `--window-size=${WIDTH},${HEIGHT}`,
];

function chromePath() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return process.env.PUPPETEER_EXECUTABLE_PATH;
  const found = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) =>
    fs.existsSync(p),
  );
  return found ?? puppeteer.executablePath();
}

/** Everything the device holds, as the next visit would read it. */
const readStore = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('watershed');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const rows = {};
          const cursor = open.result.transaction('kv').objectStore('kv').openCursor();
          cursor.onsuccess = () => {
            if (!cursor.result) {
              open.result.close();
              resolve(rows);
              return;
            }
            rows[cursor.result.key] = cursor.result.value;
            cursor.result.continue();
          };
        };
      }),
  );

const clickButton = (page, text) =>
  page.evaluate((label) => {
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
    if (!button) throw new Error(`no button "${label}"`);
    button.click();
  }, text);

const started = Date.now();
const since = () => `${((Date.now() - started) / 1000).toFixed(0)} s`;
fs.mkdirSync(OUT_DIR, { recursive: true });
const browser = await puppeteer.launch({ headless: 'new', ignoreDefaultArgs: ['--mute-audio'], executablePath: chromePath(), protocolTimeout: TIMEOUT_MS, args: CHROME_ARGS });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: WIDTH, height: HEIGHT, deviceScaleFactor: 1 });
  const errors = [];
  const foreign = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('request', (r) => {
    if (/^https?:/.test(r.url()) && !r.url().startsWith(BASE_URL)) foreign.push(r.url());
  });

  await page.goto(`${BASE_URL}/?map=glacial&bench=quick`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.bench-bar', { timeout: 120_000 });
  const before = await readStore(page);

  // A picture of each pose, at whichever preset the camera finds it.
  for (const pose of POSES) {
    const at = PRESETS.slice(1).map((p) => `${pose}, ${p}`);
    await page.waitForFunction(
      (wanted) => document.querySelector('.bench-result') || wanted.some((w) => document.querySelector('.bench-bar__text span')?.textContent.includes(w)),
      { timeout: TIMEOUT_MS, polling: 200 },
      at,
    );
    // The scene alone, without the HUD and the bar over it.
    const bare = await page.addStyleTag({ content: 'body * { visibility: hidden !important } canvas { visibility: visible !important }' });
    await page.screenshot({ path: path.join(OUT_DIR, `${pose.toLowerCase().replace(' ', '-')}.png`) });
    await bare.evaluate((el) => el.remove());
    console.log(`  ${pose} (${since()})`);
  }
  await page.waitForSelector('.bench-result', { timeout: TIMEOUT_MS });
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  await page.screenshot({ path: path.join(OUT_DIR, 'result.png') });

  const found = await new AxePuppeteer(page).include('.bench-result').analyze();
  const violations = found.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes[0]?.html}`);
  assert.deepEqual(violations, [], 'axe');

  const report = await page.evaluate(() => document.querySelector('.bench-result textarea')?.value ?? '');
  console.log(`\n${report}\n`);
  for (const pose of POSES) {
    for (const preset of PRESETS) assert.match(report, new RegExp(`^${pose}\\s+${preset}\\s+\\d`, 'm'), `no row for ${pose}, ${preset}`);
  }
  assert.match(report, /^Adapter: +\S/m);
  assert.match(report, /^Recommended: +(Low|Medium|High)/m);
  const agent = await page.evaluate(() => navigator.userAgent);
  assert.ok(!report.includes(agent) && !/Mozilla|Linux|Windows|Mac OS/.test(report), 'the report names the browser or the OS');

  assert.deepEqual(await readStore(page), before, 'the benchmark saved something before a click');
  const use = await page.evaluate(() => document.querySelector('.bench-primary')?.textContent ?? null);
  if (use) {
    await clickButton(page, use);
    await page.waitForFunction(() => !document.querySelector('.bench-primary'), { timeout: 10_000 });
  }
  await Promise.all([page.waitForNavigation({ timeout: 60_000 }), clickButton(page, 'Back to menu')]);
  await page.waitForSelector('.start-menu-overlay', { timeout: 120_000 });
  const url = new URL(page.url());
  assert.equal(url.searchParams.get('bench'), null, '?bench is still there');
  assert.equal(url.searchParams.get('map'), 'glacial', 'not back on the map it came from');
  const after = await readStore(page);
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => before[k] !== after[k] && typeof after[k] !== 'object');
  console.log(`  saved: ${changed.join(', ') || 'nothing'}`);
  assert.ok(use, 'a software renderer was not offered another preset than High');
  assert.ok(changed.some((k) => k.includes('settings')), 'the accepted preset was not saved');
  assert.deepEqual(foreign, [], 'requests left the origin');
  assert.deepEqual(errors, [], 'console errors');
  console.log(`\n[bench-smoke] PASS (${since()})`);
} finally {
  await browser.close();
}
