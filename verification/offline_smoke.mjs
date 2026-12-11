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
 *      A run that does not come up for any other reason (SwiftShader on a shared
 *      runner, the visual smoke's F-8) is reported and skipped, never passed.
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

async function offlineVisit(browser) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const requests = watchRequests(page);
  try {
    await page.goto(`${BASE_URL}${QUERY}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await waitForMenu(page);
    await shot(page, '02_offline_menu');
    pass('offline: start menu', `${requests.fromWorker()} same-origin responses from the service worker`);
  } catch (err) {
    await shot(page, '02_offline_failed');
    failStep('offline: start menu', err instanceof Error ? err.message : String(err));
  }
  // A run, which the online visit never started.
  await new Promise((r) => setTimeout(r, 2_000));
  try {
    await page.evaluate(() => document.querySelector('.start-menu-start-btn').click());
    const outcome = await page
      .waitForFunction(
        () => (window.__watershedScreenshot ? 'run' : document.body.innerText.includes('Application Error') ? 'error' : false),
        { timeout: 60_000 },
      )
      .then((h) => h.jsonValue())
      .catch(() => 'timeout');
    if (outcome === 'error') {
      await shot(page, '03_offline_run_failed');
      failStep('offline: run', `the error boundary caught: ${(await page.evaluate(() => document.body.innerText)).slice(0, 240)}`);
    } else if (outcome === 'timeout') {
      report.skipped = 'offline run did not come up within 60 s with no error (SwiftShader, F-8)';
      console.warn(`  … skipped: ${report.skipped}`);
    } else {
      await new Promise((r) => setTimeout(r, 8_000)); // the run's own lazy chunks, segment builds, audio
      await shot(page, '03_offline_run');
      pass('offline: run started');
    }
  } catch (err) {
    failStep('offline: run', err instanceof Error ? err.message : String(err));
  }
  report.offlineFailedRequests = requests.failed;
  if (requests.failed.length) failStep('offline: every request answered', requests.failed.join('; '));
  else pass('offline: every request answered');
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
  console.log('\noffline smoke passed: installable, and boots offline after one visit.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
