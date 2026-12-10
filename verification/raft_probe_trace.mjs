/**
 * raft_probe_trace.mjs — record the page's delta raft, for the headless raft pin (#577 B.1, #617 A).
 *
 * `src/sim/headless/raft.campaign.test.ts` holds the headless raft to the page's main-thread raft
 * (`?physicsWorker=0`) under a fixed script: within a centimetre, second by second. This is how the
 * page's side was recorded, and how it is re-recorded when the raft's gameplay legitimately changes:
 *
 *   pnpm build && pnpm preview --host 127.0.0.1 --port 4173
 *   WATERSHED_URL=http://127.0.0.1:4173 node verification/raft_probe_trace.mjs
 *
 * It keeps the script already in verification/fixtures/headless/delta_raft_probe.json, runs it
 * through `__watershedScreenshot.stepScripted(60)` per second at the page's default launch hour,
 * and rewrites the fixture's `page` rows (segment, body translation).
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
const FIXTURE = path.join(__dirname, 'fixtures', 'headless', 'delta_raft_probe.json');
const SCRIPT_URL = '/verification/__raft_probe_script.json';
const probe = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
// The free water before the bank (raft.campaign.test.ts): the fixture keeps its row count.
const SECONDS = probe.page.length;
const QUERY = `map=delta&cleanTest=1&renderer=webgl&screenshot=1&quality=medium&physicsWorker=0&input=script:${SCRIPT_URL}`;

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
    if (url.origin === new URL(BASE_URL).origin && url.pathname === SCRIPT_URL) {
      req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(probe.script) });
      return;
    }
    req.continue();
  });
  await page.goto(`${BASE_URL}/?${QUERY}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForSelector('.start-menu-start-btn', { timeout: 60_000 });
  await page.waitForFunction(() => {
    const btn = document.querySelector('.start-menu-start-btn');
    return !!btn && !btn.disabled;
  }, { timeout: 90_000 });
  await page.evaluate(() => document.querySelector('.start-menu-start-btn').click());
  await page.waitForFunction(() => !!window.__watershedScreenshot?.stepScripted, { timeout: 60_000 });
  const deadline = Date.now() + 120_000;
  while (!(await page.evaluate(() => window.__watershedScreenshot.isScriptedReady()))) {
    if (Date.now() > deadline) throw new Error('scripted run never went live');
    await sleep(250);
  }

  const rows = [];
  for (let sec = 1; sec <= SECONDS; sec += 1) {
    const stepped = await page.evaluate(() => window.__watershedScreenshot.stepScripted(60));
    if (stepped !== 60) throw new Error(`stepScripted advanced ${stepped}/60 frames`);
    const t = await page.evaluate(() => window.__watershedScreenshot.getScriptedTelemetry());
    const round = (v) => Math.round(v * 1000) / 1000;
    rows.push({ sec, segmentIndex: t.segmentIndex, pos: [round(t.pos.x), round(t.pos.y), round(t.pos.z)] });
  }
  probe.page = rows;
  fs.writeFileSync(FIXTURE, `${JSON.stringify(probe, null, 1)}\n`);
  const last = rows[rows.length - 1];
  console.log(`[raft-probe-trace] wrote ${path.relative(REPO_ROOT, FIXTURE)}: ${rows.length} rows, last segment ${last.segmentIndex} at ${last.pos.join(', ')}`);
} finally {
  await browser.close().catch(() => {});
}
