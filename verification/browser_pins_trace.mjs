/**
 * browser_pins_trace.mjs — record the page's numbers for the headless browser pins (#577 B.2).
 *
 * `src/sim/headless/browserPins.campaign.test.ts` runs the input smoke's scripted meander input on
 * the other maps and holds the run to what the page read (verification/fixtures/headless/
 * browser_pins.json). This is how the page's side is (re-)recorded, when the page's gameplay
 * legitimately changes:
 *
 *   pnpm build && pnpm preview --host 127.0.0.1 --port 4173
 *   WATERSHED_URL=http://127.0.0.1:4173 node verification/browser_pins_trace.mjs
 *
 * Per pinned map (the fixture's keys; the delta with `&vehicle=runner`): `stepScripted(60)` until
 * the segment-3 split or 40 s, then the splits, their SWE checksums and the runner's pose. Each
 * pin keeps its `exact` flag; a non-exact pin keeps only x of the pose (the test's 10 cm check).
 *
 * Env: WATERSHED_URL (default http://127.0.0.1:4173) · PUPPETEER_EXECUTABLE_PATH
 */
import puppeteer from 'puppeteer';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(__dirname, '..');
const BASE_URL = (process.env.WATERSHED_URL ?? 'http://127.0.0.1:4173').replace(/\/$/, '');
const FIXTURE = path.join(__dirname, 'fixtures', 'headless', 'browser_pins.json');
const SCRIPT_PATH = '/verification/fixtures/input/meander_run.json';
const pins = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

async function record(map) {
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
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.origin === new URL(BASE_URL).origin && url.pathname === SCRIPT_PATH) {
        req.respond({ status: 200, contentType: 'application/json', body: fs.readFileSync(path.join(REPO_ROOT, SCRIPT_PATH)) });
        return;
      }
      req.continue();
    });
    const vehicle = map === 'delta' ? '&vehicle=runner' : '';
    const query = `map=${map}${vehicle}&cleanTest=1&renderer=webgl&screenshot=1&quality=medium&input=script:${SCRIPT_PATH}`;
    await page.goto(`${BASE_URL}/?${query}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForSelector('.start-menu-start-btn', { timeout: 60_000 });
    await page.waitForFunction(() => {
      const btn = document.querySelector('.start-menu-start-btn');
      return !!btn && !btn.disabled;
    }, { timeout: 90_000 });
    await page.evaluate(() => document.querySelector('.start-menu-start-btn').click());
    await page.waitForFunction(() => !!window.__watershedScreenshot?.stepScripted, { timeout: 60_000 });
    const deadline = Date.now() + 120_000;
    while (!(await page.evaluate(() => window.__watershedScreenshot.isScriptedReady()))) {
      if (Date.now() > deadline) throw new Error(`${map}: scripted run never went live`);
      await sleep(250);
    }
    for (let s = 0; s < 40; s += 1) {
      const stepped = await page.evaluate(() => window.__watershedScreenshot.stepScripted(60));
      if (stepped !== 60) throw new Error(`${map}: stepScripted advanced ${stepped}/60 frames`);
      const done = await page.evaluate(() => window.__watershedScreenshot.getSplits().some((split) => split.segmentIndex >= 3));
      if (done) break;
    }
    return await page.evaluate(() => ({
      splits: window.__watershedScreenshot.getSplits().map((s) => [s.segmentIndex, s.tMs]),
      checksums: window.__watershedScreenshot.getSplitChecksums(),
      pos: (() => {
        const t = window.__watershedScreenshot.getScriptedTelemetry().pos;
        return [t.x, t.y, t.z];
      })(),
    }));
  } finally {
    await browser.close().catch(() => {});
  }
}

for (const [map, pin] of Object.entries(pins.pins)) {
  const read = await record(map);
  pins.pins[map] = {
    exact: pin.exact,
    splits: read.splits,
    checksums: read.checksums,
    pos: pin.exact ? read.pos : [read.pos[0], null, null],
  };
  console.log(`[browser-pins] ${map}: splits ${read.splits.map(([s, t]) => `${s}@${t}`).join(' ')}, checksums ${read.checksums.join(' ')}`);
}
fs.writeFileSync(FIXTURE, `${JSON.stringify(pins)}\n`);
console.log(`[browser-pins] wrote ${path.relative(REPO_ROOT, FIXTURE)}`);
