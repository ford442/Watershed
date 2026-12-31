#!/usr/bin/env node
/**
 * a11y_audit.mjs — axe-core over every menu screen (#558 E.1), plus the UI-scale
 * clip check (#558 B.3). Needs a running `pnpm preview` (WATERSHED_URL, default
 * http://127.0.0.1:4173), like the visual smoke it runs beside in CI.
 *
 *   pnpm test:a11y
 *
 * Screens: the start menu (also with its INSTALL button, #597 E.3), the Journey
 * screen (#611 A), Options (each page), the pause menu and its Options, the wipeout
 * overlay with the run results, the coach (the first-launch card, a First Descent lesson
 * prompt, the pause menu's controls page; 100 % and 200 %), the 390×844 touch layout, and the River Workshop's
 * timeline, schema-driven inspector and live preview bar, before and after its Verify
 * run, its Share dialog and the card a shared link opens on (#611 B, #658; scoped to
 * those parts), and, in a build with a league, its Options section, race button and boards
 * over a stubbed service (#660), and the HUD of a live race between two browsers (#671). Each at
 * 100 % and, for the start menu, Journey, Options, League, touch layout and race HUD, at 200 % UI
 * scale (`?uiScale=2`). A serious or critical axe violation fails the run.
 *
 * Clip check: at every scale, every visible button / tab / input on the screen
 * must sit inside the viewport or inside a scroll container that can reach it
 * (an overlay that scrolls is fine; a control cut off by `overflow: hidden` or
 * off-screen with no scroll is not).
 *
 * The race HUD has no controls, so it has a check of its own: each of its texts inside the
 * viewport and clear of the run's other panels (flow forecast, readout, map name, multiplier,
 * FLOW STATE flash, hazard banner), at several sizes. A race that cannot be set up fails the run.
 *
 * The in-run screens (pause, wipeout, touch) need a booted run, which SwiftShader
 * on a shared runner sometimes cannot give (the visual smoke's F-8); those are
 * soft-skipped with the reason, never passed silently. The start menu and its
 * Options are required.
 *
 * Out of axe's reach and so not checked here: the WebGL canvas itself (3D
 * gameplay narration is out of scope, #558), colour contrast over the live 3D
 * frame (axe sees a canvas, not pixels).
 */

import puppeteer from 'puppeteer';
import { AxePuppeteer } from '@axe-core/puppeteer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPlayer, until } from './race_players.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(__dirname, 'output', 'a11y');
const BASE_URL = (process.env.WATERSHED_URL ?? 'http://127.0.0.1:4173').replace(/\/$/, '');
const FAIL_IMPACTS = new Set(['serious', 'critical']);
const BASE_QUERY = 'cleanTest=1&renderer=webgl&screenshot=1&no-pointer-lock=1';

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch() {
  return puppeteer.launch({
    headless: 'new',
    ignoreDefaultArgs: true,
    executablePath: resolveChromePath(),
    protocolTimeout: 60_000,
    timeout: 120_000,
    args: CHROME_ARGS,
  });
}

/** Every control a player must reach, and whether it is clipped. */
async function clippedControls(page, scope = null) {
  return page.evaluate((scopes) => {
    const out = [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // The first ancestor that clips decides: a scroll container can bring the
    // control into view; a hidden / clip one cuts it off where it ends.
    const clipper = (el) => {
      for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
        const s = getComputedStyle(p);
        const ox = s.overflowX;
        const oy = s.overflowY;
        if (ox === 'visible' && oy === 'visible') continue;
        const scrolls = /(auto|scroll)/.test(ox) || /(auto|scroll)/.test(oy);
        return { el: p, scrolls };
      }
      return null;
    };
    for (const el of document.querySelectorAll('button, [role="tab"], [role="radio"], [role="switch"], input, select, a[href]')) {
      // A scoped audit checks only its own controls (the Workshop's new parts, not the whole tool).
      if (scopes && !scopes.some((sel) => el.closest(sel))) continue;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || s.visibility === 'hidden' || s.display === 'none') continue;
      const name = (el.getAttribute('aria-label') || el.textContent || el.id || el.className || el.tagName).trim().slice(0, 40);
      const c = clipper(el);
      const box = c && c.el !== document.body ? c.el.getBoundingClientRect() : { left: 0, top: 0, right: vw, bottom: vh };
      if (c && !c.scrolls) {
        if (r.right > box.right + 1 || r.left < box.left - 1 || r.bottom > box.bottom + 1 || r.top < box.top - 1) {
          out.push(`${name}: cut off by .${String(c.el.className).split(' ')[0] || c.el.tagName.toLowerCase()}`);
        }
        continue;
      }
      // In a scroller (or the page): vertical overflow scrolls into view; a
      // control past the left / right edge means the layout broke.
      if (r.right > Math.min(vw, box.right) + 1 || r.left < Math.max(0, box.left) - 1) {
        out.push(`${name}: past the side edge (${Math.round(r.left)}–${Math.round(r.right)} of ${vw})`);
      }
    }
    return out;
  }, scope);
}

const report = { url: BASE_URL, screens: [], failures: [], skipped: [] };

async function audit(page, label, { include } = {}) {
  let builder = new AxePuppeteer(page).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']);
  // The 3D canvas is not a document; the HUD and menus are.
  builder = builder.exclude('canvas');
  const scopes = include ? [include].flat() : null;
  for (const sel of scopes ?? []) builder = builder.include(sel);
  // The run's history.replaceState (`&map=`) can land mid-inject on a busy
  // SwiftShader main thread ("Page/Frame is not ready"): settle and retry.
  let result;
  for (let attempt = 1; ; attempt += 1) {
    try {
      result = await builder.analyze();
      break;
    } catch (err) {
      if (attempt >= 4 || !/not ready|detached|Execution context/i.test(String(err.message))) throw err;
      await sleep(1_500);
    }
  }
  const bad = result.violations.filter((v) => FAIL_IMPACTS.has(v.impact));
  const clipped = await clippedControls(page, scopes);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(OUT_DIR, `${label}.png`) }).catch(() => {});
  report.screens.push({
    label,
    violations: result.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, help: v.help })),
    clipped,
  });
  const minor = result.violations.length - bad.length;
  if (bad.length === 0 && clipped.length === 0) {
    console.log(`  ✓ ${label}  (${result.passes.length} rules pass${minor ? `, ${minor} minor/moderate noted` : ''})`);
    return;
  }
  for (const v of bad) {
    const where = v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ');
    console.error(`  ✗ ${label}: [${v.impact}] ${v.id} — ${v.help} (${v.nodes.length}×: ${where})`);
    report.failures.push(`${label}: ${v.id}`);
  }
  for (const c of clipped) {
    console.error(`  ✗ ${label}: clipped control — ${c}`);
    report.failures.push(`${label}: clipped ${c}`);
  }
}

async function openMenu(page, query) {
  await page.goto(`${BASE_URL}/?${query}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForSelector('.start-menu-start-btn', { timeout: 60_000 });
  await page.waitForFunction(
    () => {
      const btn = document.querySelector('.start-menu-start-btn');
      return !!btn && !btn.disabled;
    },
    { timeout: 90_000 },
  );
}

/** Options: audit every page (tab) of the panel. */
async function auditOptions(page, prefix) {
  await page.waitForSelector('.settings-panel [role="tab"]', { timeout: 20_000 });
  const tabs = await page.$$eval('.settings-panel [role="tab"]', (els) => els.length);
  for (let i = 0; i < tabs; i += 1) {
    await page.evaluate((n) => document.querySelectorAll('.settings-panel [role="tab"]')[n].click(), i);
    await sleep(150);
    const name = await page.evaluate(
      (n) => document.querySelectorAll('.settings-panel [role="tab"]')[n].textContent.trim().toLowerCase().replace(/[^a-z]+/g, '-'),
      i,
    );
    await audit(page, `${prefix}_options_${i}_${name}`);
  }
}

async function menuScreens(browser, scale) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const q = scale === 1 ? BASE_QUERY : `${BASE_QUERY}&uiScale=${scale}`;
  await openMenu(page, q);
  const tag = `menu@${Math.round(scale * 100)}`;
  await audit(page, `${tag}_start`);
  // #597 E.3: the INSTALL button shows only while Chromium offers install, which a
  // headless page never is; a stand-in `beforeinstallprompt` puts it on the menu.
  await page.evaluate(() => {
    const offer = new Event('beforeinstallprompt', { cancelable: true });
    Object.assign(offer, { prompt: async () => {}, userChoice: Promise.resolve({ outcome: 'dismissed' }) });
    window.dispatchEvent(offer);
  });
  await page.waitForSelector('.start-menu-install-btn', { timeout: 10_000 });
  await audit(page, `${tag}_start_install`);
  // The Journey screen (#611 A): River Stones, the unlock catalog, the history; Back returns.
  await page.evaluate(() => document.querySelector('.start-menu-journey-btn').click());
  await page.waitForSelector('.journey-panel', { timeout: 20_000 });
  await sleep(150);
  await audit(page, `${tag}_journey`);
  await page.evaluate(() => document.querySelector('.journey-close-btn').click());
  // The History screen (#578 C.2): charts with text alternatives, the heat strip, the hour table; Back returns.
  await page.waitForSelector('.start-menu-history-btn', { timeout: 20_000 });
  await page.evaluate(() => document.querySelector('.start-menu-history-btn').click());
  await page.waitForSelector('.history-panel', { timeout: 20_000 });
  await audit(page, `${tag}_history`);
  await page.evaluate(() => document.querySelector('.history-panel .journey-close-btn').click());
  await page.waitForSelector('.start-menu-start-btn', { timeout: 10_000 });
  // The Expedition panel (#684): the river's number, its day, the vehicle; Back returns.
  await page.evaluate(() => document.querySelector('.start-menu-expedition-btn').click());
  await page.waitForSelector('.xp-panel [data-testid="expedition-launch"]:not([disabled])', { timeout: 60_000 });
  await audit(page, `${tag}_expedition`);
  await page.evaluate(() => document.querySelector('.xp-panel__footer .journey-btn').click());
  await page.waitForSelector('.start-menu-start-btn', { timeout: 10_000 });
  // The race room (#671): empty, then with an invite out (link, QR code, the paste field); Leave returns.
  await page.waitForSelector('.start-menu-race-btn', { timeout: 20_000 });
  await page.evaluate(() => document.querySelector('.start-menu-race-btn').click());
  await page.waitForSelector('.race-lobby[data-phase="idle"]', { timeout: 20_000 });
  await audit(page, `${tag}_race`);
  await page.evaluate(() => document.querySelector('.race-lobby .start-menu-start-btn').click());
  await page.waitForSelector('.race-lobby[data-phase="inviting"] .race-input', { timeout: 20_000 });
  await audit(page, `${tag}_race_invite`);
  await page.evaluate(() => [...document.querySelectorAll('.race-footer button')].pop().click());
  await page.waitForSelector('.start-menu-start-btn', { timeout: 10_000 });
  // The last of the start menu's secondary buttons is Options (the Workshop's comes
  // first, INSTALL after it).
  await page.evaluate(() =>
    [...document.querySelectorAll('.start-menu-settings-btn:not(.start-menu-install-btn)')].pop()?.click(),
  );
  await auditOptions(page, tag);
  await page.close();
}

/** The in-run block, retried once on a fresh page (a SwiftShader boot is flaky, F-8). */
async function inRunScreens(browser) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const before = report.skipped.length;
    await inRunScreensOnce(browser, attempt === 2);
    if (report.skipped.length === before) return;
    if (attempt === 1) {
      report.skipped.pop();
      console.warn('  … retrying the in-run screens on a fresh page');
    }
  }
}

async function inRunScreensOnce(browser, last) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  await openMenu(page, BASE_QUERY);
  await page.evaluate(() => document.querySelector('.start-menu-start-btn').click());
  try {
    await page.waitForFunction(() => !!window.__watershedScreenshot, { timeout: 30_000 });
    await sleep(2_000);
    await audit(page, 'run_hud');

    // Escape the way the page hears it: a CDP key press can time out on a busy
    // SwiftShader main thread, a dispatched event cannot.
    await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape' })));
    await page.waitForSelector('.pause-menu-card', { timeout: 15_000 });
    await audit(page, 'pause');
    const settings = await page.$('.pause-menu-settings-btn');
    if (settings) {
      await page.evaluate(() => document.querySelector('.pause-menu-settings-btn').click());
      await auditOptions(page, 'pause');
      await page.evaluate(() =>
        [...document.querySelectorAll('.settings-panel-close-btn')].pop()?.click(),
      );
      await sleep(300);
    }
    // Photo mode (E.1): the drawer over the paused run; DONE returns to the pause menu.
    await page.evaluate(() => document.querySelector('.pause-menu-photo-btn')?.click());
    await page.waitForSelector('.photo-panel', { timeout: 15_000 });
    await sleep(300);
    await audit(page, 'photo');
    await page.evaluate(() => document.querySelector('.photo-done')?.click());
    await page.waitForSelector('.pause-menu-card', { timeout: 15_000 });
    // Resume, then fall out of the canyon: the wipeout overlay and its results.
    await page.evaluate(() => document.querySelector('.pause-menu-resume-btn')?.click());
    await sleep(800);
    await page.evaluate(() => window.__watershedScreenshot?.teleportToZ?.(-30, -400));
    await page.waitForSelector('.hud-overlay__title--wipeout', { timeout: 30_000 });
    await sleep(500);
    await audit(page, 'wipeout_results');
  } catch (err) {
    report.skipped.push(`in-run screens: ${err.message}`);
    if (process.env.A11Y_DEBUG) console.warn(err.stack);
    if (last) console.warn(`  ⚠ in-run screens skipped (SwiftShader / F-8): ${err.message}`);
  }
  await page.close();
}

async function touchScreens(browser, scale) {
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const q = `cleanTest=1&renderer=webgl&screenshot=1&input=touch${scale === 1 ? '' : `&uiScale=${scale}`}`;
  const tag = `touch@${Math.round(scale * 100)}`;
  await openMenu(page, q);
  await audit(page, `${tag}_start`);
  await page.evaluate(() => document.querySelector('.start-menu-start-btn').click());
  try {
    await page.waitForSelector('[data-testid="touch-controls"]', { timeout: 60_000 });
    await sleep(1_000);
    await audit(page, `${tag}_layout`);
  } catch (err) {
    report.skipped.push(`${tag} layout: ${err.message}`);
    console.warn(`  ⚠ ${tag} layout skipped (SwiftShader / F-8): ${err.message}`);
  }
  await page.close();
}

/**
 * The coach: a new profile's First Descent card, the lesson prompt on the HUD and the pause
 * menu's controls page. Its own browser context, so each scale meets the menu for the first time.
 * Retried once like the other in-run screens (F-8).
 */
async function coachScreens(browser, scale) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const before = report.skipped.length;
    await coachScreensOnce(browser, scale, attempt === 2);
    if (report.skipped.length === before) return;
    if (attempt === 1) {
      report.skipped.pop();
      console.warn('  … retrying the coach screens in a fresh profile');
    }
  }
}

async function coachScreensOnce(browser, scale, last) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  // No `screenshot=1`: a capture hides the card and the tips from the pixel gate.
  const q = `cleanTest=1&renderer=webgl&no-pointer-lock=1${scale === 1 ? '' : `&uiScale=${scale}`}`;
  const tag = `coach@${Math.round(scale * 100)}`;
  await openMenu(page, q);
  await page.waitForSelector('.start-menu-offer', { timeout: 20_000 });
  await audit(page, `${tag}_offer`);
  try {
    await page.waitForFunction(
      () => {
        const btn = document.querySelector('.start-menu-offer-take');
        if (!btn || btn.disabled) return false;
        btn.click();
        return true;
      },
      { timeout: 90_000 },
    );
    await page.waitForSelector('[data-testid="coach-prompt"][data-lesson]', { timeout: 60_000 });
    await sleep(500);
    await audit(page, `${tag}_lesson`);
    await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape' })));
    await page.waitForSelector('.pause-menu-controls-btn', { timeout: 15_000 });
    await page.evaluate(() => document.querySelector('.pause-menu-controls-btn').click());
    await page.waitForSelector('.controls-reference table', { timeout: 15_000 });
    await audit(page, `${tag}_controls`);
  } catch (err) {
    report.skipped.push(`${tag} in-run: ${err.message}`);
    if (last) console.warn(`  ⚠ ${tag} in-run screens skipped (SwiftShader / F-8): ${err.message}`);
  }
  await context.close();
}

/** The River Workshop's timeline and schema inspector (#611 B), scoped to them, before and after Verify river. */
async function workshopScreens(browser) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const scope = ['.ws-timeline', '.ws-inspector', '.ws-verify-status', '.ws-preview-bar'];
  await page.goto(`${BASE_URL}/?editor=1&${BASE_QUERY}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent === 'Blank river'), { timeout: 90_000 });
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Blank river').click());
  await page.waitForSelector('.ws-timeline table', { timeout: 30_000 });
  await page.waitForSelector('.ws-form', { timeout: 30_000 });
  // Every group open: axe reads what a player can expand.
  await page.evaluate(() => {
    document.querySelectorAll('.ws-inspector details').forEach((d) => (d.open = true));
    document.querySelectorAll('.ws-inspector .ws-section-toggle[aria-expanded="false"]').forEach((b) => b.click());
  });
  await sleep(300);
  await audit(page, 'workshop_timeline', { include: scope });
  // Gizmo placement: the bar's modes, items, add / delete and the live readout, with something selected (a checkpoint
  // can always be added; a blank river's rocks are a procedural count, so Add prop is disabled there).
  await page.evaluate(() => [...document.querySelectorAll('.workshop-placebar button')].find((b) => /add checkpoint/i.test(b.textContent)).click());
  await page.waitForFunction(() => document.querySelector('.workshop-placebar-readout')?.textContent.includes('Checkpoint 1'), { timeout: 30_000 });
  await sleep(300);
  await audit(page, 'workshop_placement', { include: ['.workshop-viewport'] });
  try {
    // Verify runs by itself after an edit (#658 C): the checkpoint above started one.
    await page.waitForSelector('.ws-verify-status.is-done, .ws-verify-status.is-red, .ws-verify-status.is-failed', { timeout: 120_000 });
    await page.waitForSelector('.ws-verify-marker', { timeout: 30_000 });
    await page.waitForFunction(() => Number(document.querySelector('.ws-preview-bar')?.dataset.revision) > 0, { timeout: 60_000 });
    await sleep(200);
    await audit(page, 'workshop_verified', { include: scope });
    // Share opens on the green river; its link opens a preview card on the start menu (#658 D).
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Share' && !b.disabled), { timeout: 10_000 });
    await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Share').click());
    await page.waitForSelector('.ws-share-card', { timeout: 30_000 });
    await audit(page, 'workshop_share', { include: ['.workshop-modal'] });
    const link = await page.$eval('.workshop-modal textarea', (el) => el.value);
    await openMenu(page, `${BASE_QUERY}${new URL(link).hash}`);
    await page.waitForSelector('.user-river-shared img', { timeout: 30_000 });
    await audit(page, 'shared_river_card', { include: ['.user-river-shared'] });
  } catch (err) {
    // Not a run under SwiftShader's weather: Verify is headless, and these screens are what the audit is for.
    report.failures.push(`workshop verify / share: ${err.message}`);
    console.error(`  ✗ workshop verify / share: ${err.message}`);
  }
  await page.close();
}

/** What the race HUD may not lie over, and the texts it puts up. */
const RUN_PANELS = ['.forecast-hud__card', '.hud-readout', '.hud-biome', '.hud-multiplier', '.hud-combo', '.hazard-banner', '.hud-best', '.hud-native'];
const RACE_TEXTS = ['.race-countdown', '.race-gap', '.race-status', '.race-look'];
/** The wide layout at both UI scales, the size the fault was seen at, and a narrow portrait one. */
const RACE_VIEWS = [
  { width: 960, height: 600, scale: 1 },
  { width: 1280, height: 720, scale: 1 },
  { width: 1280, height: 720, scale: 1.5 },
  { width: 1280, height: 720, scale: 2 },
  { width: 390, height: 844, scale: 1 },
];
/** The panels that come and go in a run, put up as stand-ins when this moment has none. */
const STAND_INS = [
  ['hud-multiplier', '×8', 'font-size: 3rem'],
  ['hud-combo', 'FLOW STATE', ''],
  ['hazard-banner', '⚠ Dam release incoming', ''],
];

async function raceHudOverlaps(page) {
  return page.evaluate(
    (texts, panels, standIns) => {
      for (const [name, text, style] of standIns) {
        if (document.querySelector(`.${name}`)) continue;
        const el = document.createElement('div');
        Object.assign(el, { className: name, textContent: text });
        el.style.cssText = style;
        document.body.append(el);
      }
      const boxes = (selectors) =>
        selectors.flatMap((sel) => [...document.querySelectorAll(sel)].map((el) => ({ sel, box: el.getBoundingClientRect() })).filter(({ box }) => box.width > 0 && box.height > 0));
      const out = [];
      const mine = boxes(texts);
      for (const { sel, box } of mine) {
        if (box.left < -1 || box.top < -1 || box.right > window.innerWidth + 1 || box.bottom > window.innerHeight + 1) out.push(`${sel} off the screen`);
        for (const other of boxes(panels)) {
          const b = other.box;
          if (box.left < b.right - 1 && box.right > b.left + 1 && box.top < b.bottom - 1 && box.bottom > b.top + 1) out.push(`${sel} over ${other.sel}`);
        }
      }
      return { shown: [...new Set(mine.map((m) => m.sel))], out };
    },
    RACE_TEXTS,
    RUN_PANELS,
    STAND_INS,
  );
}

/** Lay the race HUD out at every size and report what lies over what. */
async function checkRaceViews(page, label, needs) {
  for (const { width, height, scale } of RACE_VIEWS) {
    await page.setViewport({ width, height });
    await page.evaluate((s) => document.documentElement.style.setProperty('--ui-scale', String(s)), scale);
    await sleep(300);
    const tag = `${label}@${Math.round(scale * 100)}_${width}x${height}`;
    const { shown, out } = await raceHudOverlaps(page);
    const missing = needs.filter((sel) => !shown.includes(sel));
    fs.mkdirSync(OUT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(OUT_DIR, `${tag}.png`) }).catch(() => {});
    report.screens.push({ label: tag, violations: [], clipped: out });
    for (const problem of [...missing.map((sel) => `${sel} not shown`), ...out]) {
      console.error(`  ✗ ${tag}: ${problem}`);
      report.failures.push(`${tag}: ${problem}`);
    }
    if (missing.length === 0 && out.length === 0) console.log(`  ✓ ${tag}`);
  }
}

/** A race between two browsers, to the countdown, the gap, and the line for a friend who is gone. */
async function raceScreens() {
  const query = '?renderer=webgl&quality=medium&vehicle=runner';
  const open = (player, hash = '') => player.page.goto(`${BASE_URL}/${query}${hash}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  const players = [];
  try {
    const [host, guest] = await Promise.all([openPlayer('host', null, OUT_DIR), openPlayer('guest', null, OUT_DIR)]);
    players.push(host, guest);
    await open(host);
    await host.pressed('RACE A FRIEND');
    await host.pressed('MAKE AN INVITE');
    await open(guest, new URL(await host.link('Invite link')).hash);
    await guest.pressed('JOIN THE RACE');
    const answer = await guest.link('Answer link');
    const tab = await host.newPage();
    await tab.goto(`${BASE_URL}/${query}${new URL(answer).hash}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await until('the hand-over', () => tab.evaluate(() => document.body.innerText.includes('has this answer now')), 90_000);
    await tab.close();
    await host.page.bringToFront();
    await Promise.all(players.map((p) => until(`${p.name}: the lobby`, async () => (await p.lobby()) === 'lobby')));
    for (const player of players) await player.pressed('READY', '.race-lobby');
    await until('the countdown', () => host.page.$('.race-countdown'), 90_000);
    await host.page.setViewport({ width: 960, height: 600 });
    const countdown = await raceHudOverlaps(host.page);
    for (const problem of countdown.out) report.failures.push(`race countdown: ${problem}`);
    console.log(countdown.out.length ? `  ✗ race countdown: ${countdown.out.join(', ')}` : '  ✓ race countdown@100_960x600');
    await until('the gap readout', () => host.page.$('.race-gap'), 30_000);
    await until('GO to clear', async () => !(await host.page.$('.race-countdown')), 15_000);
    guest.browser.process().kill('SIGKILL');
    await until('the lost line', async () => (await host.text('race-status')).startsWith('Connection lost'), 60_000);
    await audit(host.page, 'race_hud', { include: '.race-hud' });
    await checkRaceViews(host.page, 'race_hud', ['.race-gap', '.race-status']);
  } catch (err) {
    report.failures.push(`race HUD: ${err.message}`);
    console.error(`  ✗ race HUD: ${err.message}`);
  } finally {
    await Promise.all(players.map((p) => p.browser.close().catch(() => {})));
  }
}

/** A league of three, for a build that has one (`VITE_LEAGUE_URL`): the screens are the page's, the answers are here. */
const LEAGUE_ENTRIES = [
  { id: 'a', rank: 1, name: 'Ann', timeMs: 61_234, at: 0, ghost: true, mine: false },
  { id: 'b', rank: 2, name: 'Twenty characters ok', timeMs: 70_020, at: 0, ghost: false, mine: false },
  { id: 'c', rank: 3, name: 'You', timeMs: 72_900, at: 0, ghost: true, mine: true },
];
const LEAGUE_RIVERS = [
  { river: '0badf00d', name: 'The Long Drop', week: '2026-W52', entries: 3, boards: [{ board: 'river_0badf00d_2026-W52_kayak_a4_h14', entries: 3 }] },
];
function leagueReply(url, method) {
  const at = new URL(url).pathname;
  if (method === 'OPTIONS') return { status: 204 };
  if (at === '/v1/devices') return { status: 201, body: { name: 'You' } };
  if (at === '/v1/rivers') return { status: 200, body: { week: '2026-W52', rivers: LEAGUE_RIVERS } };
  if (at.startsWith('/v1/boards/')) {
    return { status: 200, body: { board: at.slice(11), season: 2, state: 'open', total: 3, entries: LEAGUE_ENTRIES, mine: null } };
  }
  return { status: 404, body: { error: 'not_found' } };
}

/** The Ghost League (#660 C): Options joined, the race buttons, and the boards. */
async function leagueScreens(browser, scale) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    if (!/\/v1\//.test(request.url())) return void request.continue();
    const { status, body } = leagueReply(request.url(), request.method());
    return void request.respond({
      status,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': '*' },
      body: body ? JSON.stringify(body) : '',
    });
  });
  const tag = `league@${Math.round(scale * 100)}`;
  await openMenu(page, scale === 1 ? BASE_QUERY : `${BASE_QUERY}&uiScale=${scale}`);
  const button = await page.waitForSelector('.start-menu-league-btn', { timeout: 10_000 }).catch(() => null);
  if (!button) {
    await page.close();
    if (process.env.A11Y_ONLY === 'league') throw new Error('this build has no league: build it with VITE_LEAGUE_URL');
    console.log('  – no league in this build');
    return;
  }
  await page.evaluate(() => [...document.querySelectorAll('.start-menu-settings-btn:not(.start-menu-install-btn)')].pop().click());
  await page.waitForSelector('#league-name', { timeout: 20_000 });
  await audit(page, `${tag}_options_off`);
  // Fresh profile at 100 %; at 200 % the first pass has joined already.
  await page.evaluate(() => (document.querySelector('#league-name').value = ''));
  await page.type('#league-name', `You${scale}`);
  await page.evaluate(() => document.querySelector('#league-name').closest('form').querySelector('button').click());
  await page.waitForFunction(() => document.body.innerText.includes('In the league as'), { timeout: 10_000 });
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Leave the league').click());
  await sleep(150);
  await audit(page, `${tag}_options_leaving`);
  await page.evaluate(() => [...document.querySelectorAll('.settings-panel-close-btn')].pop().click());
  await page.waitForSelector('.start-menu-daily-btn--race', { timeout: 20_000 });
  await audit(page, `${tag}_start`);
  await page.evaluate(() => document.querySelector('.start-menu-league-btn').click());
  await page.waitForSelector('.league-table .is-mine', { timeout: 20_000 });
  await audit(page, `${tag}_board_daily`);
  await page.evaluate(() => [...document.querySelectorAll('.league-panel [role="radio"]')].find((b) => b.textContent === 'Player rivers').click());
  await page.waitForSelector('.league-rivers button', { timeout: 10_000 });
  await page.evaluate(() => document.querySelector('.league-rivers button').click());
  await page.waitForSelector('.league-table .is-mine', { timeout: 10_000 });
  await audit(page, `${tag}_board_river`);
  await page.close();
}

async function main() {
  console.log(`a11y audit against ${BASE_URL}`);
  const browser = await launch();
  try {
    const only = process.env.A11Y_ONLY ?? '';
    for (const scale of only && only !== 'menus' ? [] : [1, 2]) {
      console.log(`\n[menus @ ${scale * 100} %]`);
      await menuScreens(browser, scale);
    }
    if (!only || only === 'inrun') {
      console.log('\n[in-run]');
      await inRunScreens(browser);
    }
    for (const scale of only && only !== 'coach' ? [] : [1, 2]) {
      console.log(`\n[coach @ ${scale * 100} %]`);
      await coachScreens(browser, scale);
    }
    if (!only || only === 'workshop') {
      console.log('\n[workshop]');
      await workshopScreens(browser);
    }
    if (!only || only === 'race') {
      console.log('\n[race HUD]');
      await raceScreens();
    }
    for (const scale of only && only !== 'league' ? [] : [1, 2]) {
      console.log(`\n[league @ ${scale * 100} %]`);
      await leagueScreens(browser, scale);
    }
    for (const scale of only && only !== 'touch' ? [] : [1, 1.5, 2]) {
      console.log(`\n[touch @ ${scale * 100} %]`);
      await touchScreens(browser, scale);
    }
  } finally {
    await browser.close().catch(() => {});
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
  if (report.failures.length) {
    console.error(`\na11y audit FAILED: ${report.failures.length} problem(s) — ${path.join(OUT_DIR, 'report.json')}`);
    process.exit(1);
  }
  console.log(`\na11y audit passed (${report.screens.length} screens${report.skipped.length ? `, ${report.skipped.length} skipped` : ''}).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
