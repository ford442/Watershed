/**
 * input_script_smoke.mjs — headless scripted run of the meander, gated on splits (#486 A).
 *
 * Boots `?map=meander&input=script:<fixture>` (the Canvas comes up
 * `frameloop="never"`), clicks start, waits for the scripted source to go
 * live, then drives the sim with `__watershedScreenshot.stepScripted(60)` —
 * one sim second per call, rendering only the last frame of each — and prints
 * the splits and the runner pose + speed after every second.
 *
 * Gates:
 *   - a split for segment SPLIT_SEGMENT exists and its tMs < SIM_SECONDS × 1000
 *   - speed at every split > 0 (but the spawn's own, at 0 ms, on a map that starts at segment 0)
 *   - RUNS consecutive runs of the same script produce identical split tMs
 *     (the determinism contract a `?replay=` needs; both tables print on failure)
 *   - each run's `.wsrun` (`getRunRecord`, #642 A) verifies headless: `pnpm campaign --verify`
 *     re-simulates it in Node from its step log alone and must reach this page's own splits,
 *     split SWE checksums, final SWE checksum and score, verdict `verified` (INPUT_SMOKE_VERIFY=0 skips)
 *   - on a route in fixtures/headless/score_pins.json, the score is the pinned one, which
 *     score.campaign.test.ts reads headless too (#682): one run per vehicle
 *
 *   - INPUT_SMOKE_BREAKS=1: a trestle plank broke (`getPlanksBroken`)
 *
 * The fixture is served from verification/fixtures/ by request interception,
 * so it never ships in build/.
 *
 * Two fixtures ship: `meander_run.json` (digital keyboard shape: moveY 1) and
 * `meander_run_gamepad.json` (#486 B — the shape a gamepad produces: analog
 * stick values 0.74–0.9 with wobble under the 0.5 digital threshold, RB held
 * for sprint, a six-frame jump tap on the A button). `pnpm test:input-smoke:gamepad` runs the
 * second; both must reach segment 3 and be deterministic. The gamepad source
 * itself (dead zone, curve, bindings) is covered by GamepadSource.test.ts.
 *
 * `pnpm test:input-smoke:lumber` (#657 E, part of `pnpm test:input-smoke`) is the collision route:
 * the lumber flume at its default hour, pushing through floating logs and dropping onto the
 * trestle fast enough to break a plank, then on into segment 11. Every body it meets comes from
 * the segment's LevelPhysicsPlan, so the headless verify holds the page's level to Node's.
 *
 * `pnpm test:input-smoke:lesson` (part of `pnpm test:input-smoke`) is the taught reach: a new
 * profile takes First Descent from the Start menu's first-launch card and plays it with a
 * keyboard-, gamepad- and touch-shaped script (recorded by lessonRoute.campaign.test.ts).
 * Gates: every lesson done and none skipped, the reach finished, the prompts naming that
 * device's bindings, and the record (respawn included) verified headless.
 *
 * `pnpm test:input-smoke:raft` (#668 C, part of `pnpm test:input-smoke`) is the delta raft's
 * headless ↔ browser pin: the raft down the delta's first reach, its `.wsrun` re-simulated in Node to the same splits and
 * SWE checksums.
 *
 * `pnpm test:input-smoke:expedition` (#684, part of `pnpm test:input-smoke`) is a river the generator
 * draws, past two forks: the page takes the channels the headless recording took (the same record as
 * verification/fixtures/runs/expedition_forks.wsrun), and its HUD says so.
 *
 * Usage:
 *   pnpm build && pnpm preview --host 127.0.0.1 --port 4173
 *   WATERSHED_URL=http://127.0.0.1:4173 pnpm test:input-smoke
 *
 * Env:
 *   WATERSHED_URL              Base URL (default http://127.0.0.1:4173)
 *   INPUT_SCRIPT               Script path under the site root
 *                              (default /verification/fixtures/input/meander_run.json)
 *   INPUT_SMOKE_MAP            Map to run (default meander)
 *   INPUT_SMOKE_QUALITY        `?quality=` (default: the page's own)
 *   INPUT_SMOKE_QUERY          Extra query, e.g. `vehicle=raft`
 *   INPUT_SMOKE_BREAKS         1 requires a broken trestle plank (default 0)
 *   INPUT_SMOKE_DEPTH          The depth an expedition's HUD must read at the end
 *   INPUT_SMOKE_SECONDS        Sim seconds to run (default 40)
 *   INPUT_SMOKE_SPLIT_SEGMENT  Segment whose split must land (default 3)
 *   INPUT_SMOKE_RUNS           Runs compared for determinism (default 2)
 *   INPUT_SMOKE_VERIFY         0 skips the headless verify of each run's .wsrun (default 1)
 *   INPUT_SMOKE_LESSON         keyboard | gamepad | touch: the First Descent route above
 *   PUPPETEER_EXECUTABLE_PATH  Optional Chrome binary override
 */

import puppeteer from 'puppeteer';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(__dirname, '..');
const BASE_URL = (process.env.WATERSHED_URL ?? 'http://127.0.0.1:4173').replace(/\/$/, '');
const SCRIPT_PATH = process.env.INPUT_SCRIPT ?? '/verification/fixtures/input/meander_run.json';
const SIM_SECONDS = Math.max(1, Number(process.env.INPUT_SMOKE_SECONDS ?? '40'));
const SPLIT_SEGMENT = Number(process.env.INPUT_SMOKE_SPLIT_SEGMENT ?? '3');
const RUNS = Math.max(1, Number(process.env.INPUT_SMOKE_RUNS ?? '2'));
const FRAMES_PER_SECOND = 60;
const MAP = process.env.INPUT_SMOKE_MAP ?? 'meander';
const QUALITY = process.env.INPUT_SMOKE_QUALITY ?? '';
const EXTRA_QUERY = (process.env.INPUT_SMOKE_QUERY ?? '').replace(/^[?&]/, '');
const NEED_BREAK = process.env.INPUT_SMOKE_BREAKS === '1';
const DEPTH = process.env.INPUT_SMOKE_DEPTH ?? '';
const SCORE_PINS = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'verification/fixtures/headless/score_pins.json'), 'utf8')).pins;
const VERIFY = process.env.INPUT_SMOKE_VERIFY !== '0';
/** What the prompts must say for the lesson route, per device (ui/coach/controlTable.ts). */
const PROMPTS = {
  keyboard: { look: { look: 'Mouse' }, jump: { jump: 'Space' }, wipeout: { bail: 'Alt Left' } },
  gamepad: { look: { look: 'Right stick' }, jump: { jump: 'A' }, wipeout: { bail: 'X' } },
  touch: { look: { look: 'Drag (look side)' }, jump: { jump: 'JUMP button' }, wipeout: { bail: 'BAIL button' } },
};
const LESSON = process.env.INPUT_SMOKE_LESSON ?? '';
if (LESSON && !PROMPTS[LESSON]) throw new Error(`INPUT_SMOKE_LESSON must be one of ${Object.keys(PROMPTS).join(', ')}`);
const OUT_DIR = path.join(__dirname, 'output', 'input-smoke');
const QUERY = `map=${MAP}&cleanTest=1&renderer=webgl&screenshot=1${QUALITY ? `&quality=${QUALITY}` : ''}${EXTRA_QUERY ? `&${EXTRA_QUERY}` : ''}&input=script:${SCRIPT_PATH}`;

// SwiftShader is no longer an automatic fallback: ask for it explicitly.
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

/** Serve /verification/fixtures/** from disk; everything else goes to the preview server. */
async function serveFixtures(page) {
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.origin === new URL(BASE_URL).origin && url.pathname.startsWith('/verification/fixtures/')) {
      const file = path.join(REPO_ROOT, decodeURIComponent(url.pathname));
      if (!file.startsWith(path.join(REPO_ROOT, 'verification', 'fixtures')) || !fs.existsSync(file)) {
        req.respond({ status: 404, body: 'not found' });
        return;
      }
      req.respond({ status: 200, contentType: 'application/json', body: fs.readFileSync(file) });
      return;
    }
    req.continue();
  });
}

function fmtPos(p) {
  return p ? `(${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})` : '(no body)';
}

async function runOnce(runIdx) {
  const pageErrors = [];
  const browser = await puppeteer.launch({
    headless: 'new',
    ignoreDefaultArgs: true,
    executablePath: resolveChromePath(),
    protocolTimeout: 180_000,
    args: CHROME_ARGS,
  });
  const wallStart = Date.now();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    page.on('pageerror', (e) => pageErrors.push(e.message || String(e)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') pageErrors.push(`console: ${msg.text()}`);
    });
    await serveFixtures(page);

    console.log(`\n[run ${runIdx}] ${BASE_URL}/?${QUERY}`);
    await page.goto(`${BASE_URL}/?${QUERY}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForSelector('.start-menu-start-btn', { timeout: 60_000 });
    await page.waitForFunction(
      () => {
        const btn = document.querySelector('.start-menu-start-btn');
        return !!btn && !btn.disabled;
      },
      { timeout: 90_000 },
    );
    if (LESSON) {
      // A new profile: the first-launch card offers First Descent.
      // Found enabled and clicked in one step: boot readiness drops again while assets still load.
      await page.waitForFunction(
        () => {
          const btn = document.querySelector('.start-menu-offer-take');
          if (!btn || btn.disabled) return false;
          btn.click();
          return true;
        },
        { timeout: 90_000 },
      );
    } else {
      await page.evaluate(() => document.querySelector('.start-menu-start-btn').click());
    }
    await page.waitForFunction(() => !!window.__watershedScreenshot?.stepScripted, { timeout: 60_000 });

    // The sim is frozen (frameloop="never") until we step, so waiting here
    // costs wall time only: nothing physics-side moves until the run is live.
    const readyDeadline = Date.now() + 120_000;
    while (!(await page.evaluate(() => window.__watershedScreenshot.isScriptedReady()))) {
      if (Date.now() > readyDeadline) {
        const parts = await page.evaluate(() => window.__watershedScreenshot.getScriptedReadiness?.() ?? null);
        throw new Error(`scripted run never went live (script load / vehicle mount) — readiness ${JSON.stringify(parts)}`);
      }
      await sleep(250);
    }
    const bootMs = Date.now() - wallStart;
    console.log(`  live after ${(bootMs / 1000).toFixed(1)} s wall`);

    const stepStart = Date.now();
    let telemetry = null;
    let splits = [];
    /** Lesson route: the splits as they stood when the lesson's wipeout came (the respawn starts them over). */
    let splitsAtBail = null;
    let complete = false;
    const prompts = {};
    for (let s = 1; s <= SIM_SECONDS; s += 1) {
      const stepped = await page.evaluate((n) => window.__watershedScreenshot.stepScripted(n), FRAMES_PER_SECOND);
      if (stepped !== FRAMES_PER_SECOND) throw new Error(`stepScripted advanced ${stepped}/${FRAMES_PER_SECOND} frames`);
      // A long route has more seconds in which React can be late with a segment.
      if (DEPTH) await page.waitForFunction(() => window.__watershedScreenshot.isTreadmillSettled(), { timeout: 30_000, polling: 20 });
      ({ telemetry, splits } = await page.evaluate(() => ({
        telemetry: window.__watershedScreenshot.getScriptedTelemetry(),
        splits: window.__watershedScreenshot.getSplits(),
      })));
      const last = splits[splits.length - 1];
      console.log(
        `  t=${String(s).padStart(2)}s  seg=${String(telemetry.segmentIndex).padStart(2)}  pos=${fmtPos(telemetry.pos)}` +
          `  speed=${telemetry.speed.toFixed(2)}  splits=${splits.length}` +
          (last ? `  last=[seg ${last.segmentIndex} @ ${last.tMs} ms]` : ''),
      );
      if (LESSON) {
        const state = await readLesson(page);
        if (state.prompt && !prompts[state.prompt.lesson]) prompts[state.prompt.lesson] = state.prompt.keys;
        // The bail lesson: the wipeout screen's respawn, as a player presses it.
        if (telemetry.isWipeout && !splitsAtBail) {
          splitsAtBail = splits;
          await page.waitForSelector('.hud-overlay .hud-btn--primary', { timeout: 30_000 });
          await page.evaluate(() => document.querySelector('.hud-overlay .hud-btn--primary').click());
        }
        complete = state.complete;
        if (complete) break;
      } else if (splits.some((sp) => sp.segmentIndex >= SPLIT_SEGMENT)) {
        // Gate reached: both runs stop at the same sim second if they agree.
        break;
      }
    }
    const stepMs = Date.now() - stepStart;
    const depth = DEPTH ? await page.evaluate(() => document.querySelector('.xp-hud__depth')?.textContent ?? '') : null;
    const lessons = LESSON ? await page.evaluate(() => window.__watershedScreenshot.getLessonTally()) : null;
    // The run as the page recorded it, and the page's own SWE checksums to hold the verifier to.
    const { runRecord, checksums, finalChecksum, planksBroken } = await page.evaluate(() => {
      const api = window.__watershedScreenshot;
      const text = api.getRunRecord?.(60) ?? null;
      return { runRecord: text, checksums: api.getSplitChecksums(), planksBroken: api.getPlanksBroken(), finalChecksum: text ? JSON.parse(text).claim.finalChecksum : null };
    });
    console.log(
      `  stepped ${telemetry.simTimeSec.toFixed(1)} sim s in ${(stepMs / 1000).toFixed(1)} s wall; ` +
        `hub tick ${(telemetry.hubTickMeanMs * 1000).toFixed(1)} µs/frame over ${telemetry.hubTicks} ticks`,
    );
    return { ok: true, splits, gateSplits: splitsAtBail ?? splits, lessons, depth, complete, prompts, checksums, finalChecksum, runRecord, planksBroken, telemetry, vehicle: runRecord ? JSON.parse(runRecord).setup.vehicle : null, pageErrors, bootMs, stepMs };
  } catch (err) {
    return { ok: false, reason: String(err?.message || err), pageErrors };
  } finally {
    await browser.close().catch(() => {});
  }
}

/**
 * `pnpm campaign --verify` on run `i`'s record: the verdict, and how it differs from the page.
 * The verifier compares the record's claim; this also holds the claim to what the page reported
 * outside the record (getSplits / getSplitChecksums), so a record that misreported its own run
 * fails here too.
 */
function verifyRecord(i, r) {
  const failures = [];
  if (!r.runRecord) return [`run ${i}: the page kept no run record (getRunRecord returned null)`];
  fs.mkdirSync(OUT_DIR, { recursive: true });
  // Named by its script and vehicle: the league job verifies every one of them on x86 and ARM (#660 D).
  const file = path.join(OUT_DIR, `${path.basename(SCRIPT_PATH, '.json')}-${r.vehicle}-run${i}.wsrun`);
  fs.writeFileSync(file, r.runRecord);
  const started = Date.now();
  let out;
  try {
    out = execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts/campaign.mjs'), '--verify', file, '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err) {
    // Exit 1 is a verdict other than verified: its JSON is still on stdout.
    out = err.stdout;
    if (!out) return [`run ${i}: campaign --verify crashed: ${err.stderr || err.message}`];
  }
  const v = JSON.parse(out);
  const claim = JSON.parse(r.runRecord).claim;
  console.log(
    `  run ${i}: ${path.relative(REPO_ROOT, file)} (${(r.runRecord.length / 1024).toFixed(1)} KB, ${claim.steps} steps) → ` +
      `${v.verdict} in ${((Date.now() - started) / 1000).toFixed(1)} s wall (${(v.wallMs / 1000).toFixed(1)} s re-simulating)`,
  );
  if (v.verdict !== 'verified') failures.push(`run ${i}: .wsrun ${v.verdict}: ${v.reasons.join('; ')}`);
  const pageSplits = r.splits.map((s) => `${s.segmentIndex}:${s.tMs}`).join(',');
  const found = v.verified;
  if (found) {
    const verifiedSplits = found.splits.map((s) => `${s.segmentIndex}:${s.tMs}`).join(',');
    if (verifiedSplits !== pageSplits) failures.push(`run ${i}: verified splits ${verifiedSplits} ≠ the page's ${pageSplits}`);
    if (JSON.stringify(found.checksums) !== JSON.stringify(r.checksums)) {
      failures.push(`run ${i}: verified split checksums ${JSON.stringify(found.checksums)} ≠ the page's ${JSON.stringify(r.checksums)}`);
    }
    if (v.score !== r.telemetry.score) failures.push(`run ${i}: headless score ${v.score} ≠ the page's ${r.telemetry.score}`);
    if (found.finalChecksum !== r.finalChecksum) failures.push(`run ${i}: verified final SWE ${found.finalChecksum} ≠ the page's ${r.finalChecksum}`);
  }
  return failures;
}

/** The prompt on the HUD (ui/coach/CoachHud.tsx) and whether the finish screen is up. */
async function readLesson(page) {
  // Wait for a drawn frame, not a fixed time: the steps can queue more GL work than a software
  // rasterizer has finished, and no frame is drawn until it catches up.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0))));
  return page.evaluate(() => {
    const el = document.querySelector('[data-testid="coach-prompt"]');
    const keys = () =>
      Object.fromEntries(
        [...el.querySelectorAll('li[data-control]')].map((li) => [
          li.dataset.control,
          [...li.querySelectorAll('kbd')].map((k) => k.textContent).join('/'),
        ]),
      );
    return {
      prompt: el?.dataset.lesson ? { lesson: el.dataset.lesson, keys: keys() } : null,
      complete: !!document.querySelector('.hud-overlay__title--complete'),
    };
  });
}

/** The lesson route's own gates on one run. */
function checkLessons(i, r) {
  const failures = [];
  if (!r.complete) failures.push(`run ${i}: the reach never finished`);
  if (!r.lessons?.learned) failures.push(`run ${i}: lessons not all done: ${JSON.stringify(r.lessons)}`);
  for (const [lesson, expected] of Object.entries(PROMPTS[LESSON])) {
    for (const [control, label] of Object.entries(expected)) {
      const got = r.prompts[lesson]?.[control];
      if (got !== label) failures.push(`run ${i}: the ${lesson} prompt names ${JSON.stringify(got)} for ${control}, not ${JSON.stringify(label)}`);
    }
  }
  console.log(`  run ${i}: lessons ${JSON.stringify(r.lessons)}; prompts ${JSON.stringify(r.prompts)}`);
  return failures;
}

function printSplits(label, splits) {
  console.log(`  ${label}:`);
  for (const s of splits) {
    console.log(`    seg ${String(s.segmentIndex).padStart(3)}  ${String(s.tMs).padStart(6)} ms  speed ${s.speed.toFixed(2)}`);
  }
}

async function main() {
  console.log(`[input-smoke] map=${MAP} script=${SCRIPT_PATH} seconds=${SIM_SECONDS} gate=segment ${SPLIT_SEGMENT} runs=${RUNS}`);
  const fixture = path.join(REPO_ROOT, SCRIPT_PATH);
  if (!fs.existsSync(fixture)) {
    console.error(`[input-smoke] fixture not found: ${fixture}`);
    process.exit(1);
  }

  const results = [];
  for (let i = 1; i <= RUNS; i += 1) {
    const r = await runOnce(i);
    if (!r.ok) {
      console.error(`[input-smoke] run ${i} failed: ${r.reason}`);
      for (const e of r.pageErrors.slice(0, 20)) console.error(`  page: ${e}`);
      process.exit(1);
    }
    results.push(r);
  }

  const failures = [];
  const first = results[0];
  if (LESSON) results.forEach((r, k) => failures.push(...checkLessons(k + 1, r)));
  const gate = first.gateSplits.find((s) => s.segmentIndex === SPLIT_SEGMENT);
  if (!gate) failures.push(`no split for segment ${SPLIT_SEGMENT}`);
  else if (gate.tMs >= SIM_SECONDS * 1000) failures.push(`segment ${SPLIT_SEGMENT} split ${gate.tMs} ms ≥ ${SIM_SECONDS * 1000} ms`);
  for (const s of first.splits) {
    if (s.tMs > 0 && !(s.speed > 0)) failures.push(`non-positive speed ${s.speed} at segment ${s.segmentIndex}`);
  }

  if (DEPTH) {
    results.forEach((r, k) => {
      if (r.depth !== `Depth ${DEPTH}`) failures.push(`run ${k + 1}: the HUD reads ${JSON.stringify(r.depth)}, not Depth ${DEPTH}`);
    });
  }

  if (NEED_BREAK) {
    results.forEach((r, k) => {
      console.log(`  run ${k + 1}: planks broken ${JSON.stringify(r.planksBroken)}`);
      if (r.planksBroken.length === 0) failures.push(`run ${k + 1}: the route broke no trestle plank`);
    });
  }

  for (let i = 1; i < results.length; i += 1) {
    const a = first.splits.map((s) => `${s.segmentIndex}:${s.tMs}`).join(',');
    const b = results[i].splits.map((s) => `${s.segmentIndex}:${s.tMs}`).join(',');
    if (a !== b) {
      failures.push(`run ${i + 1} split times differ from run 1`);
      printSplits('run 1', first.splits);
      printSplits(`run ${i + 1}`, results[i].splits);
    }
  }

  const pin = SCORE_PINS.find((p) => p.map === MAP && p.script === path.basename(SCRIPT_PATH) && p.vehicle === first.vehicle);
  if (pin) {
    results.forEach((r, k) => {
      const seconds = Math.round(r.telemetry.simTimeSec);
      console.log(`  run ${k + 1}: score ${r.telemetry.score} after ${seconds} s`);
      if (seconds !== pin.seconds || r.telemetry.score !== pin.score) {
        failures.push(`run ${k + 1}: score ${r.telemetry.score} after ${seconds} s ≠ the pinned ${pin.score} after ${pin.seconds} s (score_pins.json)`);
      }
    });
  }

  if (VERIFY) {
    console.log('\n[input-smoke] headless verify of each run record:');
    results.forEach((r, k) => failures.push(...verifyRecord(k + 1, r)));
  }

  console.log('\n[input-smoke] splits (run 1):');
  printSplits('run 1', first.gateSplits);
  const meanTickUs = results.reduce((acc, r) => acc + r.telemetry.hubTickMeanMs, 0) / results.length * 1000;
  console.log(`[input-smoke] hub + sources: ${meanTickUs.toFixed(1)} µs/frame (budget 100 µs)`);
  console.log(`[input-smoke] wall: ${results.map((r) => `${((r.bootMs + r.stepMs) / 1000).toFixed(1)} s`).join(', ')}`);

  if (failures.length > 0) {
    for (const f of failures) console.error(`  ✗ ${f}`);
    process.exit(1);
  }
  console.log('[input-smoke] ✓ pass');
}

main().catch((err) => {
  console.error('[input-smoke] fatal:', err);
  process.exit(1);
});
