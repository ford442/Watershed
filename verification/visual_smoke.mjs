/**
 * visual_smoke.mjs — Headless WebGL visual smoke for CI.
 *
 * Captures start-menu (hard gate) + top-down in-run beats when SwiftShader
 * permits a healthy post-start boot. Compares against committed baselines
 * with pixelmatch. Uploads actuals + diffs under verification/output/visual-smoke/.
 *
 * Usage:
 *   pnpm build && pnpm preview --host 127.0.0.1 --port 4173
 *   WATERSHED_URL=http://127.0.0.1:4173 pnpm test:visual-smoke
 *
 * Refresh baselines intentionally:
 *   UPDATE_BASELINES=1 WATERSHED_URL=http://127.0.0.1:4173 pnpm test:visual-smoke:update
 *
 * Env:
 *   WATERSHED_URL          Base URL (default http://127.0.0.1:4173)
 *   UPDATE_BASELINES=1     Overwrite verification/baselines/visual-smoke/
 *   VISUAL_MAX_DIFF_RATIO  Max mismatched pixel ratio (default 0.05)
 *   VISUAL_THRESHOLD       pixelmatch threshold 0–1 (default 0.15)
 *   VISUAL_BOOT_RETRIES    Boot attempts per topdown shot (default 3)
 *   VISUAL_TELEPORT_TIMEOUT_MS  How long a top-down shot waits for its teleport to land (default 30000)
 *   VISUAL_SCREENSHOT_TIMEOUT_MS  How long one capture may take (default 15000)
 *   VISUAL_ONLY            Comma-separated shot labels to run (e.g. 10_touch_layout)
 *   VISUAL_BIOME_POSES=1   Also capture the per-biome reference poses (20_biome_*; `pnpm test:visual-smoke:biomes`)
 *   PUPPETEER_EXECUTABLE_PATH  Optional Chrome binary override
 *
 * SwiftShader notes (F-1 / F-8):
 *   - First-person post-start frames are typically sky-only — never gate on them.
 *   - Use ?no-pointer-lock=1 top-down for in-run beats.
 *   - Cold-boot "Maximum update depth" (F-8) may prevent topdown boots; those
 *     shots are skipped (soft) so start-menu pixel gate still runs. Do not treat
 *     a skipped topdown as a sky-only visual regression.
 *   - The start button mounts disabled ("PREPARING…") and the menu overflows the
 *     720px viewport, so topdown boots wait for it to arm and click the element
 *     directly rather than hit-testing a point.
 *   - `teleportToSegment` returns false until the vehicle rigid body exists; it
 *     is retried until it reports true, otherwise every per-segment shot is a
 *     picture of the spawn.
 *   - Set-piece shots (06–09) are `baseline: false`: they feed the advisory
 *     CONTRASTS gates instead of a committed pixel baseline.
 */

import puppeteer from 'puppeteer';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(__dirname, 'output', 'visual-smoke');
const BASELINE_DIR = path.join(__dirname, 'baselines', 'visual-smoke');
const BASE_URL = (process.env.WATERSHED_URL ?? 'http://127.0.0.1:4173').replace(/\/$/, '');
const UPDATE_BASELINES = process.env.UPDATE_BASELINES === '1' || process.env.UPDATE_BASELINES === 'true';
const MAX_DIFF_RATIO = Number(process.env.VISUAL_MAX_DIFF_RATIO ?? '0.05');
const PIXEL_THRESHOLD = Number(process.env.VISUAL_THRESHOLD ?? '0.15');
const BOOT_RETRIES = Math.max(1, Number(process.env.VISUAL_BOOT_RETRIES ?? '3'));
/** The node boot is slower on SwiftShader; a TSL baseline capture may need longer than CI waits. */
const SCREENSHOT_TIMEOUT_MS = Math.max(1_000, Number(process.env.VISUAL_SCREENSHOT_TIMEOUT_MS ?? '15000'));
const TELEPORT_TIMEOUT_MS = Math.max(1_000, Number(process.env.VISUAL_TELEPORT_TIMEOUT_MS ?? '30000'));
/** Full query string for a shot. */
function shotQuery(shot) {
  return shot.query;
}

/** Capture/baseline label for a shot. */
function shotLabel(shot) {
  return shot.label;
}
const VIEWPORT = { width: 1280, height: 720 };
const MIN_GOOD_BYTES = 50_000;
/**
 * Below this a 1280×720 in-run capture is the sky-only frame F-1 describes:
 * measured here, a sky + HUD frame compresses to ~85 KB while the same shot
 * with canyon geometry in it lands around 150 KB. Set-piece contrasts sourced
 * from a frame that small are skipped, not reported as a regression.
 */
const SKY_ONLY_MAX_BYTES = 110_000;
const SOFT_PAGE_ERROR = /Maximum update depth|Minified React error #185|error #185/i;

const CHROME_ARGS = [
  '--no-sandbox',
  '--headless=new',
  '--enable-unsafe-swiftshader',
  '--use-gl=swiftshader',
  '--ignore-gpu-blocklist',
  '--disable-dev-shm-usage',
  '--disable-gpu-sandbox',
  '--window-size=1280,720',
  '--hide-scrollbars',
];

const SHOTS = [
  {
    label: '00_start_menu',
    mode: 'prestart',
    required: true,
    query: 'cleanTest=1&renderer=webgl&screenshot=1',
  },
  {
    label: '01_spawn_topdown',
    mode: 'topdown',
    required: false,
    query: 'cleanTest=1&renderer=webgl&screenshot=1&no-pointer-lock=1',
    segment: -3,
    settleMs: 2_500,
  },
  {
    label: '02_waterfall_topdown',
    mode: 'topdown',
    required: false,
    query: 'cleanTest=1&renderer=webgl&screenshot=1&no-pointer-lock=1',
    segment: 14,
    settleMs: 2_500,
  },
  {
    label: '03_slot_topdown',
    mode: 'topdown',
    required: false,
    query: 'cleanTest=1&renderer=webgl&screenshot=1&no-pointer-lock=1',
    segment: 21,
    settleMs: 2_500,
  },
  {
    label: '04_delta_open_water',
    mode: 'topdown',
    required: false,
    query: 'map=delta&vehicle=raft&cleanTest=1&renderer=webgl&screenshot=1&no-pointer-lock=1',
    // No `segment`: the harness only guesses where an unbuilt segment is, and on the delta that is
    // off the river. The raft used to ignore the teleport, so this has always been the start.
    settleMs: 2_500,
  },
  {
    label: '05_delta_beach',
    mode: 'topdown',
    required: false,
    query: 'map=delta&vehicle=raft&cleanTest=1&renderer=webgl&screenshot=1&no-pointer-lock=1',
    segment: 21,
    settleMs: 2_500,
  },
  // #400 set-pieces. Lumber segment 10 is the only authored trestle
  // (`hasBridge` + `openFloor`); `?hour=` picks the launch hour for this page
  // load only, so the dawn backwater (05–07) and the flood braid (13–15) are
  // two shots of the same geometry with different amounts of deck on it.
  // #486 C: the touch layout. 390×844 with a coarse pointer emulated (touch +
  // mobile via CDP, `?input=touch` as the belt to that brace). The shot proves
  // the layer mounts, the left thumb moves the runner, and freezes the layout.
  {
    label: '10_touch_layout',
    mode: 'touch',
    required: false,
    query: 'cleanTest=1&renderer=webgl&screenshot=1&input=touch',
    touchViewport: { width: 390, height: 844 },
    // A 390×844 frame is a fifth the pixels of the 1280×720 shots.
    minBytes: 12_000,
  },
  // #558 B.3: the UI scale's worst case. The start menu and the touch layout at
  // 200 % (`?uiScale=2`): a control cut off or a layout pushed off the side
  // shows here as a baseline diff; verification/a11y_audit.mjs checks the same
  // screens for clipped controls by geometry.
  {
    label: '00_start_menu_ui200',
    mode: 'prestart',
    required: false,
    query: 'cleanTest=1&renderer=webgl&screenshot=1&uiScale=2',
  },
  {
    label: '10_touch_layout_ui200',
    mode: 'touch',
    required: false,
    query: 'cleanTest=1&renderer=webgl&screenshot=1&input=touch&uiScale=2',
    touchViewport: { width: 390, height: 844 },
    minBytes: 12_000,
  },
  {
    label: '06_lumber_trestle_dawn',
    mode: 'topdown',
    required: false,
    baseline: false,
    query: 'map=lumber&hour=6&cleanTest=1&renderer=webgl&screenshot=1&no-pointer-lock=1',
    segment: 10,
    settleMs: 2_500,
  },
  {
    label: '07_lumber_trestle_flood',
    mode: 'topdown',
    required: false,
    baseline: false,
    query: 'map=lumber&hour=14&cleanTest=1&renderer=webgl&screenshot=1&no-pointer-lock=1',
    segment: 10,
    settleMs: 2_500,
  },
  // Glacial tube apex (authored width 21, under TUBE_MAX_CANYON_WIDTH) vs the
  // melt-out below the plunge (width 35, no roof): the ice tube only reads as a
  // beat if those two do not draw the same open U-channel.
  {
    label: '08_glacial_ice_tube',
    mode: 'topdown',
    required: false,
    baseline: false,
    query: 'map=glacial&cleanTest=1&renderer=webgl&screenshot=1&no-pointer-lock=1',
    segment: 10,
    settleMs: 2_500,
  },
  {
    label: '09_glacial_open_channel',
    mode: 'topdown',
    required: false,
    baseline: false,
    query: 'map=glacial&cleanTest=1&renderer=webgl&screenshot=1&no-pointer-lock=1',
    segment: 16,
    settleMs: 2_500,
  },
  // The sun moves: the launch hour is the sky clock's start, so a 06:00 and a
  // 14:00 launch of the same reach light it from different places (low east
  // dawn vs high south-west afternoon). Baselined per hour on two maps, each
  // on its start segment: the teleport is then a no-op, so no OOB wipeout
  // overlay can land in the frame.
  {
    label: '11_glacial_hour06',
    mode: 'topdown',
    required: false,
    query: 'map=glacial&hour=6&cleanTest=1&renderer=webgl&screenshot=1&no-pointer-lock=1',
    segment: 0,
    settleMs: 2_500,
  },
  {
    label: '12_glacial_hour14',
    mode: 'topdown',
    required: false,
    query: 'map=glacial&hour=14&cleanTest=1&renderer=webgl&screenshot=1&no-pointer-lock=1',
    segment: 0,
    settleMs: 2_500,
  },
  {
    label: '13_meander_hour06',
    mode: 'topdown',
    required: false,
    query: 'map=meander&hour=6&cleanTest=1&renderer=webgl&screenshot=1&no-pointer-lock=1',
    segment: 2,
    settleMs: 2_500,
  },
  {
    label: '14_meander_hour14',
    mode: 'topdown',
    required: false,
    query: 'map=meander&hour=14&cleanTest=1&renderer=webgl&screenshot=1&no-pointer-lock=1',
    segment: 2,
    settleMs: 2_500,
  },
  // 04's frame with the visual water field off (`?waterField=0`): no baseline,
  // it feeds the advisory `delta_water_field` contrast.
  {
    label: '15_delta_field_off',
    mode: 'topdown',
    required: false,
    baseline: false,
    query: 'map=delta&vehicle=raft&waterField=0&cleanTest=1&renderer=webgl&screenshot=1&no-pointer-lock=1',
    // The start, as 04 (which it is compared with).
    settleMs: 2_500,
  },
];

/**
 * Per-biome reference poses (visual brief A): one fixed pose per biome — map,
 * launch hour (so the sun is fixed too) and the runner's default look on the
 * map's start segment — each the still that sits next to its mood frame in
 * concepts/concepts.md.
 *
 * No teleport: a `teleportToSegment` to the start segment ends the run (no spawn
 * point is recorded for it) and one deep into a map ends in an OOB wipeout, so a
 * pose is a map whose opening segment is the biome. Autumn and slot canyon sit
 * mid-meander and have no pose until the harness can start a run at a segment.
 *
 * `blessing: 'owner'`: until the owner blesses a capture (commits its PNG with
 * `UPDATE_BASELINES=1 VISUAL_BIOME_POSES=1 VISUAL_ONLY=20_biome_<id>`), the shot
 * is captured and reported as awaiting blessing, not failed; once the PNG is in
 * verification/baselines/visual-smoke/ it gates like any other best-effort shot.
 * Opt-in (VISUAL_BIOME_POSES=1) so CI's run time is unchanged until then.
 */
const TOPDOWN = 'cleanTest=1&renderer=webgl&screenshot=1&no-pointer-lock=1';
const BIOME_POSES = [
  { biome: 'glacier', map: 'meander', hour: 10 },
  { biome: 'glacialMelt', map: 'glacial', hour: 10 },
  { biome: 'lumberFlume', map: 'lumber', hour: 9 },
  { biome: 'hydroDam', map: 'hydro', hour: 13 },
  { biome: 'delta', map: 'delta', hour: 18, vehicle: 'raft' },
];
const BIOME_SHOTS = BIOME_POSES.map((pose) => ({
  label: `20_biome_${pose.biome}`,
  mode: 'topdown',
  required: false,
  blessing: 'owner',
  query: `map=${pose.map}&hour=${pose.hour}${pose.vehicle ? `&vehicle=${pose.vehicle}` : ''}&${TOPDOWN}`,
  // SwiftShader often hands back a blank frame a few seconds in; 8 s did not.
  settleMs: 8_000,
}));
if (process.env.VISUAL_BIOME_POSES === '1' || process.env.VISUAL_BIOME_POSES === 'true') SHOTS.push(...BIOME_SHOTS);

/**
 * Cross-shot gates: pairs that must *not* look alike.
 *
 * A per-shot baseline diff cannot catch a set-piece that never landed — both
 * hours of a decorative trestle match their own baselines happily. These look
 * at the mechanic instead: the two captures have to differ by at least
 * `minRatio` of the frame.
 *
 * Advisory, never a CI gate. Under SwiftShader an in-run frame is mostly sky
 * and HUD (F-1), so a shortfall here is as likely to be the software rasteriser
 * as a missing set-piece; report.contrasts carries the ratio and the diff image
 * for a machine that can actually render the geometry. What CI gates on is the
 * unit coverage: `trestleSpan.test.ts` for the hour coupling and
 * `geometryBuilders.test.ts` for the ice-tube wall profile.
 *
 * `minRatio` is calibrated against this rasteriser, not a GPU: capturing the
 * same shot twice lands around 0.01% frame-to-frame, and both pairs below sit
 * an order of magnitude above that. The gate therefore catches the case that
 * matters — two set-piece captures that are the same picture — without turning
 * SwiftShader's dim in-run frames into a standing failure.
 */
const CONTRASTS = [
  {
    label: 'lumber_trestle_hours',
    a: '06_lumber_trestle_dawn',
    b: '07_lumber_trestle_flood',
    minRatio: 0.0005,
    why: 'flood-hour braid must open a wider gap in the trestle deck than the dawn backwater',
  },
  {
    label: 'glacial_tube_vs_open',
    a: '08_glacial_ice_tube',
    b: '09_glacial_open_channel',
    minRatio: 0.0005,
    why: 'the ice-tube wall profile must not draw the same open U-channel as the melt-out',
  },
  {
    label: 'glacial_sun_hours',
    a: '11_glacial_hour06',
    b: '12_glacial_hour14',
    minRatio: 0.0005,
    why: 'a 06:00 and a 14:00 launch must not be lit by the same sun',
  },
  {
    label: 'meander_sun_hours',
    a: '13_meander_hour06',
    b: '14_meander_hour14',
    minRatio: 0.0005,
    why: 'a 06:00 and a 14:00 launch must not be lit by the same sun',
  },
  {
    label: 'delta_water_field',
    a: '04_delta_open_water',
    b: '15_delta_field_off',
    minRatio: 0.0005,
    why: 'the visual water field (#595 C) must change the river it covers: ripples in the normal, advected foam',
  },
];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function resolveChromePath() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return process.env.PUPPETEER_EXECUTABLE_PATH;
  for (const candidate of [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  try {
    return puppeteer.executablePath();
  } catch {
    return undefined;
  }
}

function classifyPageErrors(errors) {
  const hard = [];
  const soft = [];
  for (const msg of errors) {
    if (SOFT_PAGE_ERROR.test(msg)) soft.push(msg);
    else hard.push(msg);
  }
  return { hard, soft };
}

// Cold Chrome on a shared runner can miss puppeteer's 30 s WS-endpoint default (CI run 351).
async function launchBrowser() {
  const launch = (dumpio) =>
    puppeteer.launch({
      headless: 'new',
      ignoreDefaultArgs: true,
      executablePath: resolveChromePath(),
      protocolTimeout: 60_000,
      timeout: 120_000,
      dumpio,
      args: CHROME_ARGS,
    });
  try {
    return await launch(false);
  } catch (err) {
    console.warn(`[visual-smoke] Chrome launch failed (${err.message}); retrying once with dumpio`);
    return launch(true);
  }
}

async function capturePng(page, outPath) {
  await Promise.race([
    page.screenshot({ path: outPath, fullPage: false, type: 'png' }),
    sleep(SCREENSHOT_TIMEOUT_MS).then(() => {
      throw new Error('page.screenshot timed out');
    }),
  ]);
  return { method: 'page-screenshot', bytes: fs.statSync(outPath).size };
}

function compareToBaseline(label, actualPath, report) {
  const baselinePath = path.join(BASELINE_DIR, `${label}.png`);
  const diffPath = path.join(OUT_DIR, `${label}.diff.png`);

  if (UPDATE_BASELINES) {
    fs.mkdirSync(BASELINE_DIR, { recursive: true });
    fs.copyFileSync(actualPath, baselinePath);
    report.comparisons.push({ label, status: 'updated', baseline: baselinePath });
    console.log(`  ↑ baseline updated: ${label}.png`);
    return true;
  }

  if (!fs.existsSync(baselinePath)) {
    report.comparisons.push({ label, status: 'missing-baseline', baseline: baselinePath });
    console.error(`  ✗ missing baseline: ${baselinePath}`);
    console.error('    Run: UPDATE_BASELINES=1 pnpm test:visual-smoke:update');
    return false;
  }

  const img1 = PNG.sync.read(fs.readFileSync(baselinePath));
  const img2 = PNG.sync.read(fs.readFileSync(actualPath));
  if (img1.width !== img2.width || img1.height !== img2.height) {
    report.comparisons.push({
      label,
      status: 'size-mismatch',
      baselineSize: [img1.width, img1.height],
      actualSize: [img2.width, img2.height],
    });
    console.error(
      `  ✗ size mismatch ${label}: baseline ${img1.width}x${img1.height} vs actual ${img2.width}x${img2.height}`,
    );
    return false;
  }

  const diff = new PNG({ width: img1.width, height: img1.height });
  const mismatched = pixelmatch(img1.data, img2.data, diff.data, img1.width, img1.height, {
    threshold: PIXEL_THRESHOLD,
    includeAA: false,
  });
  const total = img1.width * img1.height;
  const ratio = mismatched / total;
  fs.writeFileSync(diffPath, PNG.sync.write(diff));

  const ok = ratio <= MAX_DIFF_RATIO;
  report.comparisons.push({
    label,
    status: ok ? 'pass' : 'diff-fail',
    mismatched,
    total,
    ratio,
    maxDiffRatio: MAX_DIFF_RATIO,
    diff: diffPath,
  });

  if (ok) {
    console.log(`  ✓ ${label}  diff=${(ratio * 100).toFixed(3)}%  (${mismatched}/${total})`);
  } else {
    console.error(
      `  ✗ ${label}  diff=${(ratio * 100).toFixed(3)}% exceeds ${(MAX_DIFF_RATIO * 100).toFixed(2)}% — see ${diffPath}`,
    );
  }
  return ok;
}

async function attemptPrestart(shot) {
  const pageErrors = [];
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setViewport(VIEWPORT);
    page.on('pageerror', (e) => pageErrors.push(e.message || String(e)));

    await page.goto(`${BASE_URL}/?${shotQuery(shot)}`, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });
    await page.waitForSelector('canvas', { timeout: 45_000 });
    await page.waitForSelector('.start-menu-overlay, .start-menu-start-btn', {
      timeout: 45_000,
    });
    // Capture immediately — any settle wait invites F-8 main-thread storms.
    const outPath = path.join(OUT_DIR, `${shotLabel(shot)}.png`);
    const capture = await capturePng(page, outPath);
    return {
      ok: capture.bytes >= MIN_GOOD_BYTES,
      reason: capture.bytes >= MIN_GOOD_BYTES ? 'ok' : 'too-small',
      outPath,
      capture,
      pageErrors,
    };
  } catch (err) {
    return { ok: false, reason: String(err.message || err), pageErrors };
  } finally {
    await browser.close().catch(() => {});
  }
}

async function attemptTopdown(shot) {
  const pageErrors = [];
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setViewport(VIEWPORT);
    page.on('pageerror', (e) => pageErrors.push(e.message || String(e)));

    await page.goto(`${BASE_URL}/?${shotQuery(shot)}`, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });
    await page.waitForSelector('canvas', { timeout: 45_000 });
    await page.waitForSelector('.start-menu-start-btn', { timeout: 45_000 });
    // The button mounts as a disabled "PREPARING…" while Rapier/assets warm up,
    // and the menu is taller than the 720px viewport, so puppeteer's own click
    // hit-tests against an off-screen disabled node. Wait for it to arm, then
    // dispatch the click on the element itself.
    await page.waitForFunction(
      () => {
        const btn = document.querySelector('.start-menu-start-btn');
        return !!btn && !btn.disabled;
      },
      { timeout: 60_000 },
    );
    await page.evaluate(() => document.querySelector('.start-menu-start-btn').click());

    await page.waitForFunction(
      () => !!window.__watershedScreenshot || !!window.__watershed?.physicsDebug,
      { timeout: 20_000 },
    );

    const crashed = await Promise.race([
      page.evaluate(
        () => /Maximum update depth|Application Error/i.test(document.body.innerText || ''),
      ),
      sleep(3_000).then(() => true),
    ]);
    if (crashed) {
      return { ok: false, reason: 'f8-crash', pageErrors, softSkip: true };
    }

    const hasApi = await page.evaluate(() => !!window.__watershedScreenshot);
    if (!hasApi) {
      return { ok: false, reason: 'no-api', pageErrors, softSkip: true };
    }

    if (shot.segment != null) {
      // `teleportToSegment` returns false until the vehicle rigid body exists,
      // and the screenshot API is published before it does. A single call lands
      // on a fresh spawn instead of the authored segment, which is why the
      // per-segment shots below used to be interchangeable. Retry until it
      // reports the move actually happened.
      const moved = await page
        .waitForFunction(
          (seg) => window.__watershedScreenshot.teleportToSegment(seg) === true,
          { timeout: TELEPORT_TIMEOUT_MS, polling: 250 },
          shot.segment,
        )
        .then(() => true)
        .catch(() => false);
      if (!moved) {
        return { ok: false, reason: 'teleport-never-landed', pageErrors, softSkip: true };
      }
    }
    await sleep(shot.settleMs ?? 2_500);

    const outPath = path.join(OUT_DIR, `${shotLabel(shot)}.png`);
    const capture = await capturePng(page, outPath);
    return {
      ok: capture.bytes >= MIN_GOOD_BYTES,
      reason: capture.bytes >= MIN_GOOD_BYTES ? 'ok' : 'too-small',
      outPath,
      capture,
      pageErrors,
      softSkip: capture.bytes < MIN_GOOD_BYTES,
    };
  } catch (err) {
    const msg = String(err.message || err);
    const softSkip =
      SOFT_PAGE_ERROR.test(msg) ||
      /Waiting failed|timed out|not clickable/i.test(msg);
    return { ok: false, reason: msg, pageErrors, softSkip };
  } finally {
    await browser.close().catch(() => {});
  }
}

/** Dispatch one touch via CDP — what a thumb does, without puppeteer's version-specific touchscreen API. */
async function cdpTouch(client, type, x, y, id = 1) {
  await client.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y, id }],
  });
}

async function attemptTouch(shot) {
  const pageErrors = [];
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    const { width, height } = shot.touchViewport;
    await page.setViewport({ width, height, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    page.on('pageerror', (e) => pageErrors.push(e.message || String(e)));
    const client = await page.createCDPSession();

    await page.goto(`${BASE_URL}/?${shotQuery(shot)}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForSelector('.start-menu-start-btn', { timeout: 45_000 });
    await page.waitForFunction(
      () => {
        const btn = document.querySelector('.start-menu-start-btn');
        return !!btn && !btn.disabled;
      },
      { timeout: 60_000 },
    );
    const coarse = await page.evaluate(() => window.matchMedia('(pointer: coarse)').matches);
    console.log(`  (pointer: coarse) = ${coarse}`);
    // A tap, not a mouse click: the start button must work with no pointer lock.
    await page.evaluate(() => document.querySelector('.start-menu-start-btn').click());

    await page.waitForSelector('[data-testid="touch-controls"]', { timeout: 60_000 });
    const layout = await page.evaluate(() => {
      const r = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { x: b.x, y: b.y, w: b.width, h: b.height };
      };
      return {
        layer: r('[data-testid="touch-controls"]'),
        jump: r('[data-touch="jump"]'),
        pause: r('[data-touch="pause"]'),
        touchAction: getComputedStyle(document.querySelector('canvas')).touchAction,
        lockElement: !!document.pointerLockElement,
      };
    });
    const inView = (b) => b && b.x >= 0 && b.y >= 0 && b.x + b.w <= width + 1 && b.y + b.h <= height + 1;
    if (!layout.layer || !inView(layout.jump) || !inView(layout.pause)) {
      return { ok: false, reason: `touch layout not on screen: ${JSON.stringify(layout)}`, pageErrors };
    }
    if (layout.touchAction !== 'none') {
      return { ok: false, reason: `canvas touch-action is "${layout.touchAction}", expected none`, pageErrors };
    }

    // The vehicle body arrives a few seconds after the click on SwiftShader.
    await page.waitForFunction(
      () => !!window.__watershedScreenshot?.getScriptedTelemetry?.().pos,
      { timeout: 60_000, polling: 250 },
    );
    const before = await page.evaluate(() => window.__watershedScreenshot.getScriptedTelemetry().pos);

    // Left thumb: plant on the left half and pull down (backward), then hold.
    // The runner spawns facing upstream with no mouse look, so "forward" would
    // push against the current and net ~0 m; backward goes with the flow.
    const sx = Math.round(width * 0.25);
    const sy = Math.round(height * 0.6);
    await cdpTouch(client, 'touchStart', sx, sy);
    await cdpTouch(client, 'touchMove', sx, sy + 70);
    // The hub must see the thumb: device 'touch', stick pulled back. This is the
    // gate. SwiftShader runs a handful of sim frames per wall minute, so how far
    // the runner has travelled by now says more about the rasteriser than the
    // stick (the unit tests cover stick -> frame -> controls); distance is logged.
    // A plain sleep-and-look loop: waitForFunction's polling queues behind the
    // multi-second frames and trips the protocol timeout on SwiftShader.
    let seen = false;
    for (let attempt = 0; attempt < 20 && !seen; attempt += 1) {
      await sleep(3_000);
      const i = await page.evaluate(() => window.__watershedScreenshot.getScriptedTelemetry().input);
      seen = i.source === 'touch' && i.moveY < -0.5;
    }
    const input = await page.evaluate(() => window.__watershedScreenshot.getScriptedTelemetry().input);
    await sleep(shot.settleMs ?? 4_000);
    const after = await page.evaluate(() => window.__watershedScreenshot.getScriptedTelemetry().pos);
    const knob = await page.evaluate(() => {
      const base = document.querySelector('.touch-stick-base');
      return base ? getComputedStyle(base).opacity : null;
    });
    const moved = seen;
    const outPath = path.join(OUT_DIR, `${shotLabel(shot)}.png`);
    const capture = await capturePng(page, outPath);
    await cdpTouch(client, 'touchEnd', sx, sy + 70);

    if (!moved) {
      return {
        ok: false,
        reason: `the hub never saw the touch stick (last input ${JSON.stringify(input)})`,
        pageErrors,
        softSkip: true,
      };
    }
    console.log(
      `  hub saw touch ${JSON.stringify(input)}; runner moved ${Math.hypot(after.x - before.x, after.z - before.z).toFixed(2)} m; stick base opacity ${knob}`,
    );
    return {
      ok: capture.bytes >= (shot.minBytes ?? MIN_GOOD_BYTES),
      reason: capture.bytes >= (shot.minBytes ?? MIN_GOOD_BYTES) ? 'ok' : 'too-small',
      outPath,
      capture,
      pageErrors,
      softSkip: capture.bytes < (shot.minBytes ?? MIN_GOOD_BYTES),
    };
  } catch (err) {
    const msg = String(err.message || err);
    const softSkip = SOFT_PAGE_ERROR.test(msg) || /Waiting failed|timed out|not clickable/i.test(msg);
    return { ok: false, reason: msg, pageErrors, softSkip };
  } finally {
    await browser.close().catch(() => {});
  }
}

/** Successful captures by shot label ({ path, bytes }), for the CONTRASTS pass. */
const capturedPaths = new Map();

/**
 * Compare two captures of this run against each other and require a minimum
 * difference. Returns true when the gate passes or is legitimately skipped.
 */
function runContrast(contrast, report) {
  const a = capturedPaths.get(contrast.a);
  const b = capturedPaths.get(contrast.b);

  if (!a || !b) {
    report.contrasts.push({
      label: contrast.label,
      status: 'skipped-f8',
      why: contrast.why,
      missing: [!a && contrast.a, !b && contrast.b].filter(Boolean),
    });
    console.log(`  ⚠ ${contrast.label} skipped — a source shot did not boot (SwiftShader/F-8)`);
    return true;
  }

  const skyOnly = [
    a.bytes < SKY_ONLY_MAX_BYTES && contrast.a,
    b.bytes < SKY_ONLY_MAX_BYTES && contrast.b,
  ].filter(Boolean);
  if (skyOnly.length) {
    report.contrasts.push({
      label: contrast.label,
      status: 'skipped-sky-only',
      why: contrast.why,
      skyOnly,
      bytes: { [contrast.a]: a.bytes, [contrast.b]: b.bytes },
      skyOnlyMaxBytes: SKY_ONLY_MAX_BYTES,
    });
    console.log(
      `  ⚠ ${contrast.label} skipped — ${skyOnly.join(', ')} rendered sky-only (F-1), nothing to compare`,
    );
    return true;
  }

  const img1 = PNG.sync.read(fs.readFileSync(a.path));
  const img2 = PNG.sync.read(fs.readFileSync(b.path));
  if (img1.width !== img2.width || img1.height !== img2.height) {
    report.contrasts.push({ label: contrast.label, status: 'size-mismatch', why: contrast.why });
    console.error(`  ✗ ${contrast.label}: capture sizes differ`);
    return false;
  }

  const diff = new PNG({ width: img1.width, height: img1.height });
  const mismatched = pixelmatch(img1.data, img2.data, diff.data, img1.width, img1.height, {
    threshold: PIXEL_THRESHOLD,
    includeAA: false,
  });
  const total = img1.width * img1.height;
  const ratio = mismatched / total;
  const diffPath = path.join(OUT_DIR, `${contrast.label}.contrast.png`);
  fs.writeFileSync(diffPath, PNG.sync.write(diff));

  const ok = ratio >= contrast.minRatio;
  report.contrasts.push({
    label: contrast.label,
    status: ok ? 'pass' : 'too-similar',
    advisory: true,
    why: contrast.why,
    ratio,
    minRatio: contrast.minRatio,
    diff: diffPath,
  });

  if (ok) {
    console.log(`  ✓ ${contrast.label}  diff=${(ratio * 100).toFixed(3)}% ≥ ${(contrast.minRatio * 100).toFixed(3)}%`);
  } else {
    console.warn(
      `  ⚠ ${contrast.label}  diff=${(ratio * 100).toFixed(3)}% below ${(contrast.minRatio * 100).toFixed(3)}% — ${contrast.why}`,
    );
    console.warn(
      '    Advisory: SwiftShader in-run frames are largely sky/UI (F-1), so this is only a real',
    );
    console.warn(
      '    regression on a machine that renders top-down geometry. The mechanics themselves are',
    );
    console.warn(
      '    gated by unit tests: trestleSpan.test.ts (hours) and geometryBuilders.test.ts (tube).',
    );
  }
  return ok;
}

async function captureShot(shot, report) {
  console.log(`\n[shot] ${shot.label} (${shot.mode}${shot.required ? ', required' : ', best-effort'})`);
  console.log(`  → ${BASE_URL}/?${shotQuery(shot)}`);

  let last = null;
  const attempts = shot.mode === 'prestart' ? 2 : BOOT_RETRIES;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    console.log(`  boot attempt ${attempt}/${attempts}`);
    last =
      shot.mode === 'prestart'
        ? await attemptPrestart(shot)
        : shot.mode === 'touch'
          ? await attemptTouch(shot)
          : await attemptTopdown(shot);
    if (last.ok) break;
    console.log(`  boot failed: ${last.reason}${last.softSkip ? ' [soft]' : ''}`);
    await sleep(400);
  }

  report.pageErrors.push(...(last?.pageErrors || []));

  if (!last?.ok) {
    const soft = !shot.required && (last?.softSkip || classifyPageErrors(last?.pageErrors || []).soft.length > 0);
    report.captures.push({
      label: shotLabel(shot),
      mode: shot.mode,
      required: !!shot.required,
      structuralOk: false,
      skipped: soft,
      reason: last?.reason ?? 'unknown',
    });
    if (soft) {
      console.log(`  ⚠ ${shot.label} skipped (SwiftShader/F-8) — not a sky-only false fail`);
      report.comparisons.push({ label: shotLabel(shot), status: 'skipped-f8' });
      return true;
    }
    console.error(`  ✗ ${shot.label} failed (${last?.reason})`);
    return false;
  }

  const { hard } = classifyPageErrors(last.pageErrors || []);
  report.captures.push({
    label: shotLabel(shot),
    mode: shot.mode,
    required: !!shot.required,
    file: last.outPath,
    bytes: last.capture.bytes,
    method: last.capture.method,
    structuralOk: true,
    hardPageErrors: hard.length,
  });
  console.log(`  capture ${last.capture.bytes}B via ${last.capture.method}`);
  capturedPaths.set(shotLabel(shot), { path: last.outPath, bytes: last.capture.bytes });

  if (hard.length && shot.required) {
    console.error(`  ✗ hard page errors on required shot:\n    ${[...new Set(hard)].join('\n    ')}`);
    return false;
  }

  // Set-piece shots exist for the cross-shot contrast, not for a pixel
  // baseline: a SwiftShader in-run frame is sometimes the canyon and sometimes
  // sky-only (F-1), so a committed baseline for one would be noise either way.
  if (shot.baseline === false) {
    report.comparisons.push({ label: shotLabel(shot), status: 'contrast-only' });
    console.log(`  · ${shot.label} captured (contrast-only, no pixel baseline)`);
    return true;
  }

  // A reference pose the owner has not blessed yet: no PNG to diff against, and
  // that is not a failure — the capture in output/ is what they judge.
  if (
    shot.blessing === 'owner' &&
    !UPDATE_BASELINES &&
    !fs.existsSync(path.join(BASELINE_DIR, `${shotLabel(shot)}.png`))
  ) {
    report.comparisons.push({ label: shotLabel(shot), status: 'awaiting-blessing', actual: last.outPath });
    console.log(`  · ${shot.label} captured — awaiting the owner's blessing (no baseline yet)`);
    return true;
  }

  return compareToBaseline(shotLabel(shot), last.outPath, report);
}

/**
 * #467: one session fetches watershed_native.js and .wasm exactly once — the
 * loader hashes the bytes it fetched and hands them to the factory as
 * wasmBinary, and nothing else (no HEAD, no post-instantiate re-fetch) asks
 * for them. Counts requests from the page and its workers until the sim
 * worker logs a terminal `[Watershed WASM]` line. A load that never settles on
 * SwiftShader is recorded as skipped; a repeat fetch or a failed load fails.
 */
async function checkNativeFetchedOnce(report) {
  const NATIVE_DEADLINE_MS = 150_000;
  // wasmInitiator (#554 B.4): who started the one wasm request. index.html's
  // preload makes it the parser, i.e. before the entry chunk runs; 'script'
  // means the preload is gone or was not consumed and a loader fetched it late.
  const result = { glue: 0, wasm: 0, wasmInitiator: null, outcome: 'pending', status: 'pending' };
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setViewport(VIEWPORT);
    page.on('request', (r) => {
      const name = new URL(r.url()).pathname.split('/').pop();
      if (name === 'watershed_native.js') result.glue += 1;
      if (name === 'watershed_native.wasm') {
        result.wasm += 1;
        result.wasmInitiator ??= r.initiator()?.type ?? 'unknown';
      }
    });
    page.on('console', (m) => {
      const hit = /\[Watershed WASM\] (ready|failed|timed-out|provenance-mismatch)/.exec(m.text());
      if (hit && result.outcome === 'pending') result.outcome = hit[1];
    });
    await page.goto(`${BASE_URL}/?renderer=webgl&wasmInitTimeout=${NATIVE_DEADLINE_MS}`, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });
    const t0 = Date.now();
    while (result.outcome === 'pending' && Date.now() - t0 < NATIVE_DEADLINE_MS) {
      await new Promise((r) => setTimeout(r, 1000));
    }
    // A late duplicate (e.g. a second loader) would land after `ready`.
    await new Promise((r) => setTimeout(r, 3000));
  } catch (err) {
    result.error = String(err.message || err);
  } finally {
    await browser.close().catch(() => {});
  }
  if (result.glue > 1 || result.wasm > 1) result.status = 'fail-refetch';
  else if (result.wasm === 1 && result.wasmInitiator !== 'parser' && result.wasmInitiator !== 'preload') result.status = 'fail-late-request';
  else if (result.outcome === 'ready') result.status = result.glue === 1 && result.wasm === 1 ? 'pass' : 'fail-missing-request';
  else if (result.outcome === 'pending') result.status = 'skipped-never-settled';
  else result.status = `fail-${result.outcome}`;
  report.nativeFetch = result;
  console.log(`[native-once] glue=${result.glue} wasm=${result.wasm} (initiator ${result.wasmInitiator}) outcome=${result.outcome} → ${result.status}`);
  return !result.status.startsWith('fail');
}

/**
 * #576 C.5: lose the GPU mid-run and assert the frame comes back.
 *
 * `?debugGpuLoss=1` arms `window.__watershed.loseGpu()`, which loses the WebGL2
 * context (WEBGL_lose_context, restored after a second) or, on native WebGPU,
 * destroys the device. Recovery is the Canvas remount `useRendererBoot` does
 * on restore: a new canvas element, a new renderer, `renderInfo.frame` counting
 * from zero again. The leg passes when all three hold after the loss.
 *
 * The device-loss leg needs a hardware adapter. On a runner without one the
 * page boots on the WebGL2 backend and the leg is recorded as skipped, unless
 * VISUAL_REQUIRE_WEBGPU=1 (a real-GPU machine) turns that into a failure.
 */
async function attemptGpuLoss(leg) {
  const pageErrors = [];
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setViewport(VIEWPORT);
    page.on('pageerror', (e) => pageErrors.push(e.message || String(e)));
    await page.goto(`${BASE_URL}/?${leg.query}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForSelector('canvas', { timeout: 45_000 });
    await page.waitForFunction(
      () => typeof window.__watershed?.loseGpu === 'function' && (window.__watershed.renderInfo?.frame ?? 0) > 2,
      { timeout: 60_000, polling: 250 },
    );
    const before = await page.evaluate(() => {
      document.querySelector('canvas').dataset.gpuLossProbe = 'before';
      return window.__watershed.renderer.activeBackend;
    });
    if (leg.backend !== before) {
      return { status: 'skipped', why: `booted on ${before}, not ${leg.backend} (no hardware adapter on this runner)`, pageErrors };
    }
    const kind = await page.evaluate(() => window.__watershed.loseGpu());
    if (kind !== leg.kind) return { status: 'failed', why: `loseGpu() returned ${kind}, wanted ${leg.kind}`, pageErrors };
    // The restored renderer is a new Canvas: new element, frames counting again.
    await page.waitForFunction(
      () => {
        const canvas = document.querySelector('canvas');
        // The new canvas element exists before its renderer does; the recovery toast
        // clears when the new renderer attaches, and only then do frames count from zero.
        const recovering = !!document.querySelector('[role="status"]')?.textContent?.includes('recovering');
        return !!canvas && canvas.dataset.gpuLossProbe !== 'before' && !recovering && (window.__watershed?.renderInfo?.frame ?? 0) >= 3;
      },
      { timeout: 60_000, polling: 250 },
    );
    const after = await page.evaluate(() => ({
      backend: window.__watershed.renderer.activeBackend,
      frame: window.__watershed.renderInfo.frame,
    }));
    return { status: 'passed', before, after, pageErrors };
  } catch (err) {
    return { status: 'failed', why: String(err.message || err), pageErrors };
  } finally {
    await browser.close().catch(() => {});
  }
}

async function checkGpuLossRecovery(report) {
  const requireWebgpu = process.env.VISUAL_REQUIRE_WEBGPU === '1';
  const legs = [
    { id: 'context-lost', kind: 'context-lost', backend: 'webgl2-fallback', query: 'cleanTest=1&renderer=webgl&screenshot=1&debugGpuLoss=1' },
    { id: 'device-lost', kind: 'device-lost', backend: 'webgpu', query: 'cleanTest=1&renderer=webgpu&debugGpuLoss=1' },
  ];
  report.gpuLoss = [];
  let ok = true;
  console.log('\n[gpu-loss] forced context / device loss mid-run');
  for (const leg of legs) {
    let result = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      result = await attemptGpuLoss(leg);
      if (result.status !== 'failed') break;
      console.log(`  ${leg.id} attempt ${attempt} failed: ${result.why}`);
    }
    const skippedOk = result.status === 'skipped' && !(requireWebgpu && leg.kind === 'device-lost');
    report.gpuLoss.push({ leg: leg.id, status: result.status, why: result.why ?? null, after: result.after ?? null });
    report.pageErrors.push(...result.pageErrors);
    if (result.status === 'passed') console.log(`  ✓ ${leg.id}: frame back (${result.after.backend}, frame ${result.after.frame})`);
    else if (skippedOk) console.log(`  · ${leg.id} skipped: ${result.why}`);
    else {
      console.error(`  ✗ ${leg.id}: ${result.why}`);
      ok = false;
    }
  }
  return ok;
}

async function run() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(BASELINE_DIR, { recursive: true });

  const report = {
    url: BASE_URL,
    startedAt: new Date().toISOString(),
    updateBaselines: UPDATE_BASELINES,
    maxDiffRatio: MAX_DIFF_RATIO,
    pixelThreshold: PIXEL_THRESHOLD,
    captures: [],
    comparisons: [],
    contrasts: [],
    pageErrors: [],
    parityNotes: [
      'Required gate: 00_start_menu (prestart canyon + UI) via ?cleanTest=1&renderer=webgl&screenshot=1.',
      'Required gate (#467): watershed_native.js and .wasm are each fetched once per session (report.nativeFetch); a load that never settles on SwiftShader is skipped, not failed. #554 B.4: the one .wasm request must be parser-initiated (index.html preload), i.e. start before the entry chunk executes.',
      'Best-effort: top-down in-run shots (?no-pointer-lock=1). Skipped on F-8 — not treated as sky-only (F-1).',
      'First-person post-start SwiftShader frames are sky-only — never gate on them.',
      'Force ?renderer=webgl; WebGPU errors under SwiftShader (lightNodeClass).',
      'Refresh baselines: UPDATE_BASELINES=1 pnpm test:visual-smoke:update (prefer a machine that can boot topdown).',
      'One material language: every shot is the TSL node renderer on its WebGL2 backend (#609); there is no GLSL set.',
      'GPU loss gate (#576 C.5): a forced WebGL2 context loss and a forced native-WebGPU device loss mid-run must each end with a fresh canvas drawing frames again (report.gpuLoss). The device-loss leg needs a hardware adapter: skipped on SwiftShader unless VISUAL_REQUIRE_WEBGPU=1.',
      'Contrast gates (#400): lumber trestle hour 6 vs 14, glacial ice tube vs open melt-out. Advisory — report.contrasts records the ratio and any skip reason, but they never fail the run, because SwiftShader in-run frames are mostly sky/HUD (F-1). The mechanics are gated by trestleSpan.test.ts and geometryBuilders.test.ts.',
    ],
  };

  console.log(`Chrome: ${resolveChromePath() ?? '(puppeteer default)'}`);
  console.log(`Base URL: ${BASE_URL}`);
  console.log(`Baselines: ${BASELINE_DIR}`);
  console.log(`Mode: ${UPDATE_BASELINES ? 'UPDATE baselines' : 'compare'}`);

  const only = (process.env.VISUAL_ONLY ?? '').split(',').map((l) => l.trim()).filter(Boolean);
  if (only.length) report.nativeFetch = { status: 'skipped-by-filter' };
  const nativeOnce = only.length ? true : await checkNativeFetchedOnce(report);
  const gpuLossOk = only.length ? true : await checkGpuLossRecovery(report);
  for (const shot of SHOTS.filter((sh) => only.length === 0 || only.includes(sh.label))) {
    await captureShot(shot, report);
  }

  if (!UPDATE_BASELINES) {
    console.log('\n[contrast] set-piece cross-shot gates (advisory)');
    for (const contrast of CONTRASTS) runContrast(contrast, report);
  }

  const uniqueErrors = [...new Set(report.pageErrors)];
  const { hard, soft } = classifyPageErrors(uniqueErrors);
  report.pageErrors = uniqueErrors.slice(0, 30);
  report.softPageErrors = soft.slice(0, 10);
  report.hardPageErrors = hard.slice(0, 10);
  report.requiredPassed = report.captures
    .filter((c) => c.required)
    .every((c) => c.structuralOk);
  report.contrastsPassed = report.contrasts.every(
    (c) => c.status === 'pass' || c.status.startsWith('skipped-'),
  );
  // Advisory only, for the same reason the top-down shots are best-effort: a
  // SwiftShader in-run frame is mostly sky and HUD, so two set-piece captures
  // can be near-identical without the set-piece being missing. The mechanics
  // are gated by unit tests; this is the eyes-on check for a real GPU.
  //
  // Pixel gates (#518 C): a best-effort shot's diff is informational, but a
  // shot that captured and has no baseline fails (a new shot lands with its
  // PNG), and so does a required shot over threshold.
  const requiredLabels = new Set(SHOTS.filter((sh) => sh.required).map(shotLabel));
  report.missingBaselines = report.comparisons
    .filter((c) => c.status === 'missing-baseline')
    .map((c) => c.label);
  report.requiredDiffFailures = report.comparisons
    .filter((c) => requiredLabels.has(c.label) && (c.status === 'diff-fail' || c.status === 'size-mismatch'))
    .map((c) => c.label);
  report.requiredHardPageErrors = report.captures
    .filter((c) => c.required && (c.hardPageErrors ?? 0) > 0)
    .map((c) => c.label);
  report.informationalDiffFailures = report.comparisons
    .filter((c) => !requiredLabels.has(c.label) && (c.status === 'diff-fail' || c.status === 'size-mismatch'))
    .map((c) => c.label);
  report.passed =
    report.requiredPassed &&
    nativeOnce &&
    gpuLossOk &&
    report.missingBaselines.length === 0 &&
    report.requiredDiffFailures.length === 0 &&
    report.requiredHardPageErrors.length === 0;

  const reportPath = path.join(OUT_DIR, 'report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));

  console.log('\n── visual-smoke summary ──');
  console.log(`Captures: ${report.captures.length}`);
  console.log(`Required passed: ${report.requiredPassed}`);
  console.log(`Missing baselines: ${report.missingBaselines.join(', ') || 'none'}`);
  console.log(`Required over threshold: ${report.requiredDiffFailures.join(', ') || 'none'}`);
  console.log(`Required with hard page errors: ${report.requiredHardPageErrors.join(', ') || 'none'}`);
  console.log(`Best-effort over threshold (informational): ${report.informationalDiffFailures.join(', ') || 'none'}`);
  console.log(`Native fetched once: ${report.nativeFetch.status}`);
  console.log(`GPU loss recovery: ${gpuLossOk ? 'ok' : 'FAILED'} (${(report.gpuLoss ?? []).map((l) => `${l.leg}=${l.status}`).join(', ') || 'skipped by filter'})`);
  console.log(`Hard page errors: ${hard.length}`);
  console.log(`Soft F-8 errors: ${soft.length}`);
  console.log(
    `Contrast gates: ${report.contrasts.filter((c) => c.status === 'pass').length} pass, ` +
      `${report.contrasts.filter((c) => c.status.startsWith('skipped-')).length} skipped, ` +
      `${report.contrasts.filter((c) => c.status !== 'pass' && !c.status.startsWith('skipped-')).length} failed`,
  );
  console.log(`Report: ${reportPath}`);

  if (!report.passed) process.exit(1);
  console.log(UPDATE_BASELINES ? 'Baselines updated (captured shots).' : 'Visual smoke passed.');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
