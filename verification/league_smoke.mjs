#!/usr/bin/env node
/**
 * league_smoke.mjs — the Ghost League end to end (#660): a player's page, the real service.
 *
 *   node server/scripts/build-verifier.mjs
 *   VITE_LEAGUE_URL=http://127.0.0.1:8787 pnpm build
 *   LEAGUE_TEST_DATABASE_URL=postgres://… pnpm test:league-smoke
 *
 * Creates a database of its own on that server (dropped at the end), starts the service on it and
 * a `vite preview` of build/, then in headless Chrome:
 *   1. a visit that has not joined makes no request to the league;
 *   2. Options → General → join;
 *   3. a real-time league run down a small player river (fixtures/league/straight_run.json) with
 *      the forward key held, a pause in the middle of it, and the service down at the finish: the
 *      run waits in the queue and says so;
 *   4. the service comes back: the run is sent, re-simulated and ranked, and the results say so.
 *      This is what the league clock claims (RUN_RECORD.md): what a player's page played in real
 *      time is, bit for bit, what the verifier steps;
 *   5. the boards show it, under Player rivers; axe-core over them;
 *   6. leaving erases it.
 *
 * The page's GL draw calls are stubbed out: a software rasterizer draws one or two frames a
 * second, and the league clock (which takes at most five steps a frame) would play the run in
 * slow motion. Nothing the sim reads comes back from the GPU.
 * Writes verification/output/league-smoke/ (a screenshot a step, the record it submitted, the
 * service's log).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AxePuppeteer } from '@axe-core/puppeteer';
import puppeteer from 'puppeteer';
import { preview } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The service's own driver: the site has no Postgres dependency. */
const { default: postgres } = await import(pathToFileURL(createRequire(path.join(ROOT, 'server/package.json')).resolve('postgres')).href);
const OUT_DIR = path.join(ROOT, 'verification/output/league-smoke');
const LEAGUE_PORT = 8787;
const LEAGUE = `http://127.0.0.1:${LEAGUE_PORT}`;
const PAGE_PORT = Number(process.env.LEAGUE_SMOKE_PORT ?? 4182);
const PAGE = `http://127.0.0.1:${PAGE_PORT}`;
const VEHICLE = process.env.LEAGUE_SMOKE_VEHICLE ?? 'runner';
const RUN_MS = Number(process.env.LEAGUE_SMOKE_RUN_SECONDS ?? 240) * 1000;

const serverUrl = process.env.LEAGUE_TEST_DATABASE_URL;
if (!serverUrl) throw new Error('LEAGUE_TEST_DATABASE_URL is not set: a Postgres server this may create a database on');
const builds = path.join(ROOT, 'server/builds');
if (!fs.existsSync(builds)) throw new Error('server/builds/ is missing: run `pnpm league:build` first');

const river = JSON.parse(fs.readFileSync(path.join(ROOT, 'verification/fixtures/league/straight_run.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const pass = (step, detail = '') => console.log(`  ✓ ${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s ${step}${detail ? `  (${detail})` : ''}`);
const check = (ok, step, detail = '') => {
  if (!ok) throw new Error(`${step}${detail ? `: ${detail}` : ''}`);
  pass(step, detail);
};

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });
const dataDir = fs.mkdtempSync(path.join(tmpdir(), 'league-smoke-'));
const database = `league_smoke_${process.pid}`;
const databaseUrl = Object.assign(new URL(serverUrl), { pathname: `/${database}` }).href;

/** The service, as a deploy runs it. */
async function startService() {
  const log = fs.openSync(path.join(OUT_DIR, 'service.log'), 'a');
  const child = spawn(process.execPath, ['server/src/main.ts'], {
    cwd: ROOT,
    stdio: ['ignore', log, log],
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      HOST: '127.0.0.1',
      PORT: String(LEAGUE_PORT),
      LEAGUE_ORIGINS: PAGE,
      LEAGUE_DATA_DIR: dataDir,
      LEAGUE_SHIPPED_BUILDS: builds,
    },
  });
  for (let i = 0; i < 100; i += 1) {
    if (child.exitCode !== null) throw new Error(`the service stopped (${child.exitCode}): ${path.join(OUT_DIR, 'service.log')}`);
    const health = await fetch(`${LEAGUE}/healthz`).then((r) => r.json(), () => null);
    if (health?.ok) return child;
    await sleep(200);
  }
  child.kill();
  throw new Error('the service did not come up in 20 s');
}

async function stopService(child) {
  if (!child || child.exitCode !== null) return;
  const gone = new Promise((done) => child.once('exit', done));
  child.kill('SIGTERM');
  await gone;
}

function chromePath() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return process.env.PUPPETEER_EXECUTABLE_PATH;
  return ['/opt/pw-browsers/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(
    (file) => fs.existsSync(file) && fs.statSync(file).isFile(),
  );
}

const clickButton = (page, text, scope = 'body') =>
  page.evaluate(
    ([s, t]) => {
      const button = [...document.querySelectorAll(`${s} button`)].find((b) => b.textContent.trim() === t || b.getAttribute('aria-label') === t);
      if (!button || button.disabled) return false;
      button.click();
      return true;
    },
    [scope, text],
  );

async function until(what, ask, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
    const answer = await ask().catch(() => null);
    if (answer) return answer;
  }
  throw new Error(`timed out waiting for: ${what}`);
}

const resultsLine = (page) => page.evaluate(() => document.querySelector('[data-testid="results-league"]')?.textContent ?? '');

async function play(page) {
  await until('the race button on the river', () => clickButton(page, `Race ${river.metadata.name} for the board`));
  await until('the run', () => page.evaluate(() => !document.querySelector('.start-menu-overlay')), 60_000);
  await page.keyboard.down('KeyW');
  pass('a league run started', VEHICLE);
}

async function main() {
  const admin = postgres(serverUrl, { max: 1, onnotice: () => {} });
  let service = null;
  let web = null;
  let browser = null;
  let page = null;
  try {
    if (await fetch(`${LEAGUE}/healthz`).then(() => true, () => false)) throw new Error(`port ${LEAGUE_PORT} is taken: stop the service that is on it`);
    await admin.unsafe(`create database ${database}`);
    service = await startService();
    pass('service up');
    web = await preview({ root: ROOT, preview: { port: PAGE_PORT, strictPort: true, host: '127.0.0.1' }, logLevel: 'error' });

    browser = await puppeteer.launch({
      headless: true,
      executablePath: chromePath(),
      protocolTimeout: 120_000,
      args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--disable-dev-shm-usage'],
    });
    page = await browser.newPage();
    await page.setViewport({ width: 960, height: 600 });
    const errors = [];
    const league = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => {
      if (!request.url().startsWith(LEAGUE)) return;
      const call = `${request.method()} ${request.url().slice(LEAGUE.length)}`;
      league.push(call);
      // What a rejected run is debugged with: `pnpm campaign --verify`.
      const sent = call === 'POST /v1/submissions' && request.postData();
      if (sent) fs.writeFileSync(path.join(OUT_DIR, 'submitted.wsrun'), sent.slice(sent.indexOf('"run":') + 6, sent.lastIndexOf(',"river":')));
    });
    await page.evaluateOnNewDocument((saved) => {
      for (const call of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced', 'drawRangeElements']) {
        WebGL2RenderingContext.prototype[call] = () => {};
      }
      if (!localStorage.getItem('league-smoke')) {
        localStorage.setItem('league-smoke', '1');
        localStorage.setItem('watershed.userLevels', saved);
      }
    }, JSON.stringify([{ id: 'straight-run', savedAt: 1, level: river }]));

    // As a player: `?no-pointer-lock=1` would put the harness's camera in, and the treadmill reads the camera.
    const openMenu = async () => {
      await page.goto(`${PAGE}/?renderer=webgl&quality=medium&vehicle=${VEHICLE}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await until('the start menu', () => page.evaluate(() => document.querySelector('.start-menu-start-btn')?.disabled === false), 90_000);
    };
    await openMenu();
    await until('the boards button', () => page.evaluate(() => !!document.querySelector('.start-menu-league-btn')));
    await sleep(2_000);
    check(league.length === 0, 'nothing is sent before joining', league.join(', '));

    const options = () => page.evaluate(() => [...document.querySelectorAll('.start-menu-settings-btn:not(.start-menu-install-btn)')].at(-1).click());
    await options();
    await page.waitForSelector('#league-name', { timeout: 30_000 });
    await page.type('#league-name', 'Smoke');
    await clickButton(page, 'Join');
    await until('the join', () => page.evaluate(() => document.body.innerText.includes('In the league as Smoke')));
    await page.screenshot({ path: path.join(OUT_DIR, '1-joined.png') });
    pass('joined');
    await page.evaluate(() => [...document.querySelectorAll('.settings-panel-close-btn')].at(-1).click());

    await play(page);
    await sleep(6_000);
    await page.evaluate(() => {
      if (document.pointerLockElement) document.exitPointerLock();
      else window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape' }));
    });
    await page.waitForSelector('.pause-menu-resume-btn', { timeout: 15_000 });
    await sleep(1_500);
    await page.evaluate(() => document.querySelector('.pause-menu-resume-btn').click());
    await page.keyboard.up('KeyW');
    await page.keyboard.down('KeyW');
    pass('paused and resumed');
    await stopService(service);
    service = null;

    const waiting = await until('the finish', async () => (await resultsLine(page)).includes('waiting to be sent'), RUN_MS);
    await page.screenshot({ path: path.join(OUT_DIR, '2-finished-offline.png') });
    check(waiting, 'finished with the league out of reach: the run waits');
    await page.keyboard.up('KeyW');

    service = await startService();
    const verdict = await until('the verdict', async () => {
      const line = await resultsLine(page);
      return /waiting to be sent|being checked/.test(line) ? null : line;
    }, 90_000);
    await page.screenshot({ path: path.join(OUT_DIR, '3-verdict.png') });
    check(verdict.includes('verified, rank 1'), 'the service re-simulated the run and ranked it', verdict.trim());

    await openMenu();
    await until('the boards', () => page.evaluate(() => (document.querySelector('.start-menu-league-btn')?.click(), !!document.querySelector('.league-panel'))));
    await until('the rivers', () => clickButton(page, 'Player rivers', '.league-panel').then(() => page.$('.league-rivers button')));
    await page.click('.league-rivers button');
    const row = await until('the entry', () => page.evaluate(() => document.querySelector('.league-table .is-mine')?.innerText ?? ''));
    await page.screenshot({ path: path.join(OUT_DIR, '4-board.png') });
    check(row.includes('Smoke (you)'), 'the board has the run', row.replace(/\s+/g, ' ').trim());
    const axe = await new AxePuppeteer(page).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).include('.league-panel').analyze();
    const bad = axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    check(bad.length === 0, 'axe over the boards', bad.map((v) => v.id).join(', ') || `${axe.passes.length} rules pass`);
    await clickButton(page, 'Back', '.league-panel');

    await until('the menu', () => page.evaluate(() => !document.querySelector('.league-panel')));
    await options();
    await until('Leave', () => clickButton(page, 'Leave the league'));
    await until('Leave and erase', () => clickButton(page, 'Leave and erase'));
    await until('the erasure', () => page.evaluate(() => document.body.innerText.includes('You have left. Everything')));
    const { rivers } = await fetch(`${LEAGUE}/v1/rivers`).then((r) => r.json());
    check(rivers.length === 0, 'leaving erased the entry');
    check(errors.length === 0, 'no page errors', errors.slice(0, 3).join(' | '));
    console.log('\nleague smoke passed.');
  } catch (error) {
    await page?.screenshot({ path: path.join(OUT_DIR, 'failed.png') }).catch(() => {});
    console.error(`  ✗ ${error.message}`);
    const log = path.join(OUT_DIR, 'service.log');
    if (fs.existsSync(log)) console.error(fs.readFileSync(log, 'utf8').split('\n').slice(-6).join('\n'));
    process.exitCode = 1;
  } finally {
    await browser?.close().catch(() => {});
    await web?.close();
    await stopService(service);
    await admin.unsafe(`drop database if exists ${database} with (force)`).catch(() => {});
    await admin.end();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

await main();
process.exit();
