#!/usr/bin/env node
/**
 * offline_smoke.mjs — the installable, offline shell (#597 E.2 / E.3), end to end.
 *
 *   pnpm build && pnpm test:offline-smoke
 *
 * Brings up its own `vite preview` of build/ (OFFLINE_SMOKE_PORT, default 4181) so it
 * can take the server away, then in headless Chrome:
 *   1. one online visit (`?sw=1`: a webdriver page never registers otherwise) — the
 *      worker installs, its scope is the game's directory, it controls the page, and
 *      the page is installable (Chrome's own check, `Page.getInstallabilityErrors`;
 *      Lighthouse dropped its PWA audit, this is the criterion it wrapped);
 *   2. the "plays offline" notice: axe-core over it, then dismissed;
 *   3. the server stops; a fresh tab opens the game: it must boot to an enabled
 *      start menu, then start a run (the first visit never did: the run's lazy
 *      chunks must come from the precache), with every same-origin request answered.
 *      "Started" means two things observed together (#639 C.2): the start menu has
 *      left the page, and the run is live: the vehicle body exists and moved, the
 *      InputHub ticked and the run clock (the ghost recorder: the frames' delta
 *      accumulated at 10 Hz while a run is recording) advanced, still true after
 *      the run's lazy chunks have settled.
 *      A run that does not come up is a FAILURE (exit 1), whatever the reason: there
 *      is no "skipped" outcome, because the old one hid a run that never began.
 *
 * Why the old check passed with the menu still up: `window.__watershedScreenshot` is
 * published when the scene mounts, before any run. And the click was swallowed: the START
 * button re-disables itself ("PREPARING…") for several seconds a moment after it first
 * arms (`bootReady` is `canvasReady && !useProgress().active`, and the world's assets
 * start loading), and `.click()` on a disabled button dispatches nothing. The menu is not
 * slow to leave: an enabled button's click takes it out within one frame.
 * Writes verification/output/offline-smoke/report.json and a screenshot of each step.
 */
import puppeteer from 'puppeteer';
import { AxePuppeteer } from '@axe-core/puppeteer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, strToU8 } from 'fflate';
import { preview } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(__dirname, 'output', 'offline-smoke');
const PORT = Number(process.env.OFFLINE_SMOKE_PORT ?? 4181);
const BASE_URL = `http://127.0.0.1:${PORT}/`;
const QUERY = '?sw=1&cleanTest=1&renderer=webgl&screenshot=1&no-pointer-lock=1';
const FAIL_IMPACTS = new Set(['serious', 'critical']);

const CHROME_ARGS = [
  '--no-sandbox',
  '--headless=new',
  '--enable-unsafe-swiftshader',
  '--use-gl=swiftshader',
  '--ignore-gpu-blocklist',
  '--disable-dev-shm-usage',
  '--disable-gpu-sandbox',
  '--hide-scrollbars',
];

function resolveChromePath() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return process.env.PUPPETEER_EXECUTABLE_PATH;
  for (const candidate of [
    '/opt/pw-browsers/chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  try {
    return puppeteer.executablePath();
  } catch {
    return undefined;
  }
}

const report = { url: BASE_URL, steps: [], failures: [] };

function pass(step, detail = '') {
  report.steps.push({ step, ok: true, detail });
  console.log(`  ✓ ${step}${detail ? `  (${detail})` : ''}`);
}

function failStep(step, detail) {
  report.steps.push({ step, ok: false, detail });
  report.failures.push(`${step}: ${detail}`);
  console.error(`  ✗ ${step}: ${detail}`);
}

async function shot(page, name) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(OUT_DIR, `${name}.png`) }).catch(() => {});
}

async function waitForMenu(page) {
  await page.waitForSelector('.start-menu-start-btn', { timeout: 90_000 });
  await page.waitForFunction(
    () => {
      const btn = document.querySelector('.start-menu-start-btn');
      return !!btn && !btn.disabled;
    },
    { timeout: 90_000 },
  );
}

/** Same-origin requests that failed or answered >= 400 from here on. */
function watchRequests(page) {
  const failed = [];
  let fromWorker = 0;
  page.on('requestfailed', (req) => {
    if (req.url().startsWith(BASE_URL)) failed.push(`${req.url().slice(BASE_URL.length)} (${req.failure()?.errorText ?? 'failed'})`);
  });
  page.on('response', (res) => {
    if (!res.url().startsWith(BASE_URL)) return;
    if (res.fromServiceWorker()) fromWorker += 1;
    if (res.status() >= 400) failed.push(`${res.url().slice(BASE_URL.length)} (HTTP ${res.status()})`);
  });
  return { failed, fromWorker: () => fromWorker };
}

async function onlineVisit(browser) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  await page.goto(`${BASE_URL}${QUERY}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await waitForMenu(page);
  pass('online: start menu');

  // Registration runs at idle once the game is up; installing precaches the boot path.
  const worker = await page.evaluate(async () => {
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((resolve) => setTimeout(() => resolve(null), 60_000)),
    ]);
    if (!reg) return null;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => {
        navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true });
        setTimeout(resolve, 10_000);
      });
    }
    return { scope: reg.scope, state: reg.active?.state ?? null, controlled: !!navigator.serviceWorker.controller };
  });
  if (!worker) {
    failStep('online: service worker', 'no registration became ready within 60 s');
    return page;
  }
  if (worker.scope !== BASE_URL) failStep('online: service worker scope', `${worker.scope}, expected ${BASE_URL}`);
  else pass('online: service worker scope', worker.scope);
  if (!worker.controlled) failStep('online: service worker', 'active but not controlling the page (clientsClaim)');
  else pass('online: service worker controls the page', `state ${worker.state}`);

  const cdp = await page.createCDPSession();
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  if (installabilityErrors.length) {
    failStep(
      'online: installable',
      installabilityErrors.map((e) => `${e.errorId}${e.errorArguments?.length ? `(${e.errorArguments.map((a) => a.value).join(', ')})` : ''}`).join('; '),
    );
  } else {
    pass('online: installable', 'Page.getInstallabilityErrors is empty');
  }

  // The first install's notice, then its a11y, then dismissed.
  try {
    await page.waitForSelector('.sw-toast', { timeout: 15_000 });
    await shot(page, '01_online_offline_ready');
    const result = await new AxePuppeteer(page)
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'])
      .include('.sw-toast')
      .analyze();
    const bad = result.violations.filter((v) => FAIL_IMPACTS.has(v.impact));
    if (bad.length) failStep('online: notice a11y', bad.map((v) => `[${v.impact}] ${v.id}`).join('; '));
    else pass('online: notice a11y', `${result.passes.length} axe rules pass`);
    await page.click('.sw-toast__button');
    await page.waitForFunction(() => !document.querySelector('.sw-toast'), { timeout: 5_000 });
    pass('online: "plays offline" notice shown and dismissed');
  } catch (err) {
    failStep('online: "plays offline" notice', err instanceof Error ? err.message : String(err));
  }

  // The worker caches what the visit fetched before it took control (WATERSHED_CACHE_URLS):
  // wait for the caches to stop growing. The message goes out when the install reports ready
  // and the worker then fetches every URL, so the media cache can appear a second after the
  // precache is complete: it takes three equal polls in a row, not one.
  let last = -1;
  let stable = 0;
  let caches = {};
  for (let i = 0; i < 40; i += 1) {
    caches = await page.evaluate(async () => {
      const out = {};
      for (const name of await globalThis.caches.keys()) out[name] = (await (await globalThis.caches.open(name)).keys()).length;
      return out;
    });
    const total = Object.values(caches).reduce((a, b) => a + b, 0);
    stable = total === last ? stable + 1 : 0;
    if (stable >= 3) break;
    last = total;
    await new Promise((r) => setTimeout(r, 1_000));
  }
  report.caches = caches;
  report.cachedUrls = await page.evaluate(async () => {
    const out = {};
    for (const name of await globalThis.caches.keys()) {
      out[name] = (await (await globalThis.caches.open(name)).keys()).map((r) => r.url.replace(location.origin, ''));
    }
    return out;
  });
  pass('online: caches settled', Object.entries(caches).map(([name, n]) => `${name}: ${n}`).join(', '));
  return page;
}

/**
 * A `#challenge=` link (#578 D.2) opened with the server gone: the fragment rides the cached page,
 * so the card must decode, validate and offer the race with no request. Built here as a game
 * client would (deflate + base64url of the challenge JSON): a river-and-hour challenge, no ghost.
 */
async function offlineChallengeVisit(browser) {
  const challenge = {
    map: 'meander',
    launchHour: 14,
    vehicle: 'runner',
    name: 'Offline smoke',
    conditions: {
      weatherScript: [{ atReachFraction: 0, weather: 'rain', intensity: 0.6, rampSeconds: 0 }],
      temperature: 12,
      snowpackIndex: 0.5,
    },
  };
  const payload = Buffer.from(deflateSync(strToU8(JSON.stringify(challenge)), { level: 9 })).toString('base64url');
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const requests = watchRequests(page);
  try {
    await page.goto(`${BASE_URL}${QUERY}#challenge=${payload}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await waitForMenu(page);
    await page.waitForFunction(
      () => [...document.querySelectorAll('.start-menu-challenge button')].some((b) => b.textContent?.includes('RACE THIS CHALLENGE')),
      { timeout: 30_000 },
    );
    const title = await page.evaluate(() => document.querySelector('.start-menu-challenge .start-menu-daily-title')?.textContent ?? '');
    if (!title.includes('H14:00')) throw new Error(`the challenge card shows "${title}", not its launch hour`);
    await shot(page, '04_offline_challenge');
    pass('offline: #challenge= link opens its card', title);
  } catch (err) {
    await shot(page, '04_offline_challenge_failed');
    failStep('offline: #challenge= link', err instanceof Error ? err.message : String(err));
  }
  if (requests.failed.length) failStep('offline: challenge link, every request answered', requests.failed.join('; '));
  await page.close();
}

const START_TIMEOUT_MS = 90_000;
const LIVE_TIMEOUT_MS = 90_000;
/**
 * A live run, as deltas from the first reading with a body (a slow runner only waits longer):
 * the InputHub ticked at least this many sim frames, the run clock reached this many ms (the
 * ghost recorder's: frame delta accumulated at 10 Hz, only while a run is recording), and the
 * body moved this many metres.
 */
const LIVE = { hubTicks: 5, ghostMs: 500, movedM: 1 };
/** After "live", the run's own lazy chunks, segment builds and audio get this long, then it must still be live. */
const SETTLE_MS = 8_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Press START the way a player can: only while it is enabled, checked and clicked in one
 * evaluate so it cannot re-disable in between (see the header: `.click()` on a disabled
 * button is a silent no-op). Done when the menu has left the page; a click that landed on an
 * enabled button and did not take the menu away within 10 s is retried.
 */
async function pressStart(page) {
  const began = Date.now();
  const result = { ok: false, clicks: 0, disabledPolls: 0, waitedMs: 0, reason: '' };
  while (Date.now() - began < START_TIMEOUT_MS) {
    const state = await page.evaluate(() => {
      const button = document.querySelector('.start-menu-start-btn');
      if (!button) return 'gone';
      if (button.disabled) return 'disabled';
      button.click();
      return 'clicked';
    });
    if (state === 'gone') {
      result.ok = result.clicks > 0;
      result.reason = result.ok ? '' : 'the start button vanished before any click';
      break;
    }
    if (state === 'clicked') {
      result.clicks += 1;
      const left = await page
        .waitForFunction(() => !document.querySelector('.start-menu-start-btn'), { timeout: 10_000, polling: 250 })
        .then(() => true, () => false);
      if (left) {
        result.ok = true;
        break;
      }
    } else {
      result.disabledPolls += 1;
    }
    await sleep(250);
  }
  result.waitedMs = Date.now() - began;
  if (!result.ok && !result.reason) {
    result.reason = `the start menu was still up after ${result.clicks} click(s) in ${Math.round(result.waitedMs / 1000)} s (START was disabled on ${result.disabledPolls} poll(s))`;
  }
  return result;
}

/** One reading of the page: the error boundary, the menu, and the harness telemetry's body / clocks. */
function sampleRun(page) {
  return page.evaluate(() => {
    const telemetry = window.__watershedScreenshot?.getScriptedTelemetry?.() ?? null;
    return {
      error: /Application Error/i.test(document.body.innerText),
      menuUp: !!document.querySelector('.start-menu-start-btn'),
      harness: !!window.__watershedScreenshot,
      pos: telemetry?.pos ?? null,
      hubTicks: telemetry?.hubTicks ?? 0,
      ghostMs: telemetry?.ghostElapsedMs ?? 0,
      segment: telemetry?.segmentIndex ?? 0,
    };
  });
}

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Wait for the run to be live (see LIVE); `timeout` carries the first and last readings for the failure message. */
async function waitForLiveRun(page) {
  const began = Date.now();
  let first = null;
  let last = null;
  while (Date.now() - began < LIVE_TIMEOUT_MS) {
    last = await sampleRun(page);
    if (last.error) return { outcome: 'error', last };
    if (!last.menuUp && last.pos) {
      first ??= last;
      const evidence = {
        hubTicks: last.hubTicks - first.hubTicks,
        ghostMs: last.ghostMs,
        movedM: Number(distance(last.pos, first.pos).toFixed(2)),
        segment: last.segment,
      };
      if (evidence.hubTicks >= LIVE.hubTicks && evidence.ghostMs >= LIVE.ghostMs && evidence.movedM >= LIVE.movedM) {
        return { outcome: 'live', evidence, last, seconds: Math.round((Date.now() - began) / 1000) };
      }
    }
    await sleep(500);
  }
  return { outcome: 'timeout', first, last };
}

const brief = (r) => (r ? JSON.stringify({ menuUp: r.menuUp, harness: r.harness, body: !!r.pos, hubTicks: r.hubTicks, ghostMs: r.ghostMs }) : 'no reading');

async function offlineVisit(browser) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const requests = watchRequests(page);
  const consoleProblems = [];
  page.on('pageerror', (err) => consoleProblems.push(`pageerror: ${String(err.message ?? err).slice(0, 200)}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleProblems.push(`console.error: ${msg.text().slice(0, 200)}`);
  });
  let menuUp = false;
  try {
    await page.goto(`${BASE_URL}${QUERY}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await waitForMenu(page);
    await shot(page, '02_offline_menu');
    pass('offline: start menu', `${requests.fromWorker()} same-origin responses from the service worker`);
    menuUp = true;
  } catch (err) {
    await shot(page, '02_offline_failed');
    failStep('offline: start menu', err instanceof Error ? err.message : String(err));
  }
  // A run, which the online visit never started.
  if (!menuUp) {
    failStep('offline: run', 'not attempted: the start menu never came up');
  } else {
    try {
      const press = await pressStart(page);
      report.start = press;
      if (!press.ok) {
        await shot(page, '03_offline_run_failed');
        failStep('offline: start menu left', press.reason);
      } else {
        pass('offline: start menu left', `${press.clicks} click(s) after ${Math.round(press.waitedMs / 1000)} s; START was disabled on ${press.disabledPolls} poll(s) first`);
        const live = await waitForLiveRun(page);
        report.run = live;
        if (live.outcome === 'error') {
          await shot(page, '03_offline_run_failed');
          failStep('offline: run', `the error boundary caught: ${(await page.evaluate(() => document.body.innerText)).slice(0, 240)}`);
        } else if (live.outcome === 'timeout') {
          await shot(page, '03_offline_run_failed');
          failStep(
            'offline: run live',
            `the menu left but no live run within ${LIVE_TIMEOUT_MS / 1000} s (needs a body that moved ${LIVE.movedM} m, ${LIVE.hubTicks} hub ticks, ${LIVE.ghostMs} ms on the run clock); first ${brief(live.first)}, last ${brief(live.last)}`,
          );
        } else {
          await sleep(SETTLE_MS);
          const settled = await sampleRun(page);
          report.run.settled = settled;
          await shot(page, '03_offline_run');
          const e = live.evidence;
          if (settled.error) {
            failStep('offline: run', `the error boundary caught the run after it went live: ${(await page.evaluate(() => document.body.innerText)).slice(0, 240)}`);
          } else if (settled.menuUp || !settled.pos || settled.ghostMs <= live.last.ghostMs) {
            failStep('offline: run', `went live, then stopped: ${brief(live.last)} -> ${brief(settled)}`);
          } else {
            pass('offline: run live', `menu gone; body moved ${e.movedM} m, ${e.hubTicks} hub ticks, run clock ${live.last.ghostMs} -> ${settled.ghostMs} ms, in ${live.seconds} s`);
          }
        }
      }
    } catch (err) {
      failStep('offline: run', err instanceof Error ? err.message : String(err));
    }
  }
  report.offlineFailedRequests = requests.failed;
  report.consoleProblems = consoleProblems;
  if (requests.failed.length) failStep('offline: every request answered', requests.failed.join('; '));
  else pass('offline: every request answered');
  if (consoleProblems.length) console.warn(`  … ${consoleProblems.length} console error(s) in the offline visit (listed in report.json), first: ${consoleProblems[0]}`);
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'build', 'sw.js'))) {
    console.error('offline smoke: build/sw.js missing — run `pnpm build` first');
    process.exit(1);
  }
  console.log(`offline smoke against ${BASE_URL} (vite preview of build/)`);
  let server = await preview({ root: ROOT, logLevel: 'warn', preview: { host: '127.0.0.1', port: PORT, strictPort: true, open: false } });
  const browser = await puppeteer.launch({
    headless: 'new',
    ignoreDefaultArgs: true,
    executablePath: resolveChromePath(),
    protocolTimeout: 120_000,
    timeout: 120_000,
    args: CHROME_ARGS,
  });
  try {
    console.log('\n[online visit]');
    const first = await onlineVisit(browser);
    await first.close();
    console.log('\n[server stopped]');
    await server.close();
    server = null;
    await offlineChallengeVisit(browser);
    await offlineVisit(browser);
  } finally {
    await browser.close().catch(() => {});
    if (server) await server.close().catch(() => {});
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
  if (report.failures.length) {
    console.error(`\noffline smoke FAILED: ${report.failures.length} problem(s) — ${path.join(OUT_DIR, 'report.json')}`);
    process.exit(1);
  }
  console.log('\noffline smoke passed: installable; boots offline after one visit; and a run went live offline (the menu left, the body moved, the run clock advanced).');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
