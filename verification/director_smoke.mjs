/**
 * director_smoke.mjs — Director mode exports the run the replay plays: frame N's
 * splits and SWE checksums during an export are the replay smoke's at frame N.
 *
 * 1. Record: a scripted meander run (`?input=script:<fixture>`, the input-smoke
 *    fixture) until the gate segment's split lands, saved as a `.wsghost`
 *    (`getGhostFile()`, the file the results screen hands to Director mode).
 * 2. Replay it (`?replay=`), stepping 60 frames per second of sim time exactly as
 *    the replay smoke does, until the gate split: N frames, with their splits and
 *    SWE checksums.
 * 3. Director: `?director=<ghost>&directorFrames=N` — the panel's EXPORT MP4 at
 *    its defaults (1080p, auto cameras, sound), which renders and encodes each of
 *    the N frames on the fixed 60 Hz clock. When the file is done, the page's
 *    splits and SWE checksums (the harness API, which a Director page carries)
 *    must equal the replay's, split for split; the MP4 must hold N frames, play
 *    in a <video> for N / 60 s, and carry a sound track when an audio encoder
 *    exists.
 *
 * Usage:
 *   pnpm build && pnpm preview --host 127.0.0.1 --port 4173
 *   WATERSHED_URL=http://127.0.0.1:4173 pnpm test:director-smoke
 *
 * Env:
 *   WATERSHED_URL               Base URL (default http://127.0.0.1:4173)
 *   INPUT_SCRIPT                Recording script (default /verification/fixtures/input/meander_run.json)
 *   DIRECTOR_SMOKE_SECONDS      Max sim seconds for the record / replay (default 40)
 *   DIRECTOR_SMOKE_SPLIT_SEGMENT Segment whose split must land (default 3)
 *   DIRECTOR_SMOKE_QUALITY      `?quality=` (default medium; SWE is off at low)
 *   DIRECTOR_SMOKE_TIMEOUT_S    Export timeout, seconds (default 1800: SwiftShader at 1080p is slow)
 *   PUPPETEER_EXECUTABLE_PATH   Optional Chrome binary override
 */

import puppeteer from 'puppeteer';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(__dirname, 'output', 'director-smoke');
const BASE_URL = (process.env.WATERSHED_URL ?? 'http://127.0.0.1:4173').replace(/\/$/, '');
const SCRIPT_PATH = process.env.INPUT_SCRIPT ?? '/verification/fixtures/input/meander_run.json';
const SIM_SECONDS = Math.max(1, Number(process.env.DIRECTOR_SMOKE_SECONDS ?? '40'));
const SPLIT_SEGMENT = Number(process.env.DIRECTOR_SMOKE_SPLIT_SEGMENT ?? '3');
const QUALITY = process.env.DIRECTOR_SMOKE_QUALITY ?? 'medium';
const EXPORT_TIMEOUT_MS = Number(process.env.DIRECTOR_SMOKE_TIMEOUT_S ?? '1800') * 1000;
const FRAMES_PER_SECOND = 60;
const GHOST_URL_PATH = '/__director_smoke__/recorded.wsghost';
const COMMON = `cleanTest=1&renderer=webgl&quality=${QUALITY}`;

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
  '--autoplay-policy=no-user-gesture-required',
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

/** Serve the input fixtures and the recorded ghost from disk; everything else goes to the preview server. */
async function serveLocal(page, ghostJson) {
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.origin !== new URL(BASE_URL).origin) return void req.continue();
    if (url.pathname === GHOST_URL_PATH) {
      if (ghostJson === null) req.respond({ status: 404, body: 'not found' });
      else req.respond({ status: 200, contentType: 'application/json', body: ghostJson });
      return;
    }
    if (url.pathname.startsWith('/verification/fixtures/')) {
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

async function withPage(label, query, ghostJson, body) {
  const pageErrors = [];
  const browser = await puppeteer.launch({
    headless: 'new',
    ignoreDefaultArgs: true,
    executablePath: resolveChromePath(),
    protocolTimeout: EXPORT_TIMEOUT_MS + 60_000,
    args: CHROME_ARGS,
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    page.on('pageerror', (e) => pageErrors.push(e.message || String(e)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') pageErrors.push(`console: ${msg.text()}`);
    });
    await serveLocal(page, ghostJson);
    console.log(`\n[${label}] ${BASE_URL}/?${query}`);
    await page.goto(`${BASE_URL}/?${query}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    return { ok: true, ...(await body(page)), pageErrors };
  } catch (err) {
    return { ok: false, reason: String(err?.message || err), pageErrors };
  } finally {
    await browser.close().catch(() => {});
  }
}

async function waitReady(page) {
  await page.waitForFunction(() => !!window.__watershedScreenshot?.stepScripted, { timeout: 120_000 });
  const deadline = Date.now() + 120_000;
  while (!(await page.evaluate(() => window.__watershedScreenshot.isScriptedReady()))) {
    if (Date.now() > deadline) {
      const parts = await page.evaluate(() => window.__watershedScreenshot.getScriptedReadiness?.() ?? null);
      throw new Error(`run never went live — readiness ${JSON.stringify(parts)}`);
    }
    await sleep(250);
  }
}

/** Step whole seconds until the gate split lands; the replay smoke's loop. */
async function stepToGate(page) {
  let frames = 0;
  let splits = [];
  let checksums = [];
  for (let s = 1; s <= SIM_SECONDS; s += 1) {
    const stepped = await page.evaluate((n) => window.__watershedScreenshot.stepScripted(n), FRAMES_PER_SECOND);
    if (stepped !== FRAMES_PER_SECOND) throw new Error(`stepScripted advanced ${stepped}/${FRAMES_PER_SECOND} frames`);
    frames += stepped;
    ({ splits, checksums } = await page.evaluate(() => ({
      splits: window.__watershedScreenshot.getSplits(),
      checksums: window.__watershedScreenshot.getSplitChecksums(),
    })));
    if (splits.some((sp) => sp.segmentIndex >= SPLIT_SEGMENT)) break;
  }
  return { frames, splits, checksums };
}

function table(splits, checksums) {
  return splits.map((s, i) => `seg ${String(s.segmentIndex).padStart(3)}  ${String(s.tMs).padStart(6)} ms  swe ${checksums[i] ?? '—'}`);
}

async function main() {
  console.log(`[director-smoke] script=${SCRIPT_PATH} gate=segment ${SPLIT_SEGMENT} quality=${QUALITY}`);
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const recorded = await withPage('record', `map=meander&${COMMON}&screenshot=1&input=script:${SCRIPT_PATH}`, null, async (page) => {
    await page.waitForFunction(
      () => {
        const btn = document.querySelector('.start-menu-start-btn');
        return !!btn && !btn.disabled;
      },
      { timeout: 90_000 },
    );
    await page.evaluate(() => document.querySelector('.start-menu-start-btn').click());
    await waitReady(page);
    await stepToGate(page);
    return { ghostFile: await page.evaluate(() => window.__watershedScreenshot.getGhostFile()) };
  });
  if (!recorded.ok || !recorded.ghostFile) {
    console.error(`[director-smoke] recording failed: ${recorded.reason ?? 'no ghost file'}`);
    for (const e of recorded.pageErrors.slice(0, 20)) console.error(`  page: ${e}`);
    process.exit(1);
  }
  fs.writeFileSync(path.join(OUT_DIR, 'recorded.wsghost'), recorded.ghostFile);

  const replay = await withPage('replay', `replay=${GHOST_URL_PATH}&${COMMON}&screenshot=1`, recorded.ghostFile, async (page) => {
    await waitReady(page);
    return stepToGate(page);
  });
  if (!replay.ok) {
    console.error(`[director-smoke] replay failed: ${replay.reason}`);
    for (const e of replay.pageErrors.slice(0, 20)) console.error(`  page: ${e}`);
    process.exit(1);
  }
  const N = replay.frames;

  const exported = await withPage(
    'director',
    `director=${GHOST_URL_PATH}&${COMMON}&directorFrames=${N}`,
    recorded.ghostFile,
    async (page) => {
      await waitReady(page);
      const supported = await page.evaluate(() => typeof VideoEncoder !== 'undefined');
      if (!supported) return { skipped: 'WebCodecs unsupported in this browser' };
      await page.waitForSelector('button.director-panel__primary:not([disabled])', { timeout: 120_000 });
      const started = Date.now();
      await page.click('button.director-panel__primary');
      let lastLog = 0;
      for (;;) {
        const state = await page.evaluate(() => ({
          done: !!document.querySelector('.director-panel__result'),
          error: document.querySelector('.director-panel__error')?.textContent ?? null,
          progress: Number(document.querySelector('.director-panel__progress progress')?.value ?? 0),
        }));
        if (state.done) break;
        if (state.error) throw new Error(`export failed: ${state.error}`);
        if (Date.now() - started > EXPORT_TIMEOUT_MS) throw new Error('export timed out');
        if (Date.now() - lastLog > 15_000) {
          lastLog = Date.now();
          console.log(`  exporting… ${(state.progress * 100).toFixed(0)}% (${((Date.now() - started) / 1000).toFixed(0)} s)`);
        }
        await sleep(500);
      }
      const seconds = (Date.now() - started) / 1000;
      return page.evaluate(async (exportSeconds) => {
        const result = document.querySelector('.director-panel__result');
        const link = result.querySelector('a[download]');
        const blob = await (await fetch(link.href)).blob();
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const video = document.createElement('video');
        video.muted = true;
        video.src = link.href;
        const playback = await new Promise((resolve) => {
          video.onloadedmetadata = () => resolve({ duration: video.duration, width: video.videoWidth, height: video.videoHeight });
          video.onerror = () => resolve({ error: video.error?.message ?? `media error ${video.error?.code}` });
          setTimeout(() => resolve({ error: 'no metadata within 30 s' }), 30_000);
        });
        return {
          exportSeconds,
          frames: Number(result.dataset.frames),
          bytes: bytes.length,
          ftyp: String.fromCharCode(...bytes.slice(4, 8)),
          videoCodec: result.dataset.videoCodec,
          audioCodec: result.dataset.audioCodec || null,
          canAudio: typeof AudioEncoder !== 'undefined',
          playback,
          splits: window.__watershedScreenshot.getSplits(),
          checksums: window.__watershedScreenshot.getSplitChecksums(),
        };
      }, seconds);
    },
  );
  if (!exported.ok) {
    console.error(`[director-smoke] director export failed: ${exported.reason}`);
    for (const e of exported.pageErrors.slice(0, 20)) console.error(`  page: ${e}`);
    process.exit(1);
  }
  if (exported.skipped) {
    console.log(`[director-smoke] skipped: ${exported.skipped}`);
    return;
  }

  const failures = [];
  if (!replay.splits.some((s) => s.segmentIndex === SPLIT_SEGMENT)) failures.push(`no replay split for segment ${SPLIT_SEGMENT}`);
  if (replay.checksums.some((c) => c === null)) failures.push('a replay split has no SWE checksum (the field was off — check quality)');
  const key = (r) => r.splits.map((s, i) => `${s.segmentIndex}:${s.tMs}:${r.checksums[i]}`).join(',');
  if (key(exported) !== key(replay)) failures.push(`frame ${N}: the export's splits / SWE checksums differ from the replay's`);
  if (exported.frames !== N) failures.push(`the MP4 holds ${exported.frames} frames, not ${N}`);
  if (exported.ftyp !== 'ftyp') failures.push('the file is not an MP4 (no ftyp box)');
  if (exported.playback.error) failures.push(`the MP4 does not load in a <video>: ${exported.playback.error}`);
  else {
    if (exported.playback.width !== 1920 || exported.playback.height !== 1080) {
      failures.push(`the MP4 is ${exported.playback.width}×${exported.playback.height}, not 1920×1080`);
    }
    if (Math.abs(exported.playback.duration - N / FRAMES_PER_SECOND) > 0.1) {
      failures.push(`the MP4 plays ${exported.playback.duration.toFixed(3)} s, not ${(N / FRAMES_PER_SECOND).toFixed(3)} s`);
    }
  }
  if (exported.canAudio && !exported.audioCodec) failures.push('an audio encoder exists but the MP4 has no sound track');

  console.log(`\n[director-smoke] replay, frame ${N}:`);
  for (const line of table(replay.splits, replay.checksums)) console.log(`  ${line}`);
  console.log(`[director-smoke] director export, frame ${N}:`);
  for (const line of table(exported.splits, exported.checksums)) console.log(`  ${line}`);
  console.log(
    `[director-smoke] ${exported.bytes} B, ${exported.videoCodec}${exported.audioCodec ? ` + ${exported.audioCodec}` : ''}, ` +
      `${exported.playback.width ?? '?'}×${exported.playback.height ?? '?'} ${exported.playback.duration?.toFixed?.(3) ?? '?'} s, ` +
      `encoded in ${exported.exportSeconds.toFixed(0)} s`,
  );
  fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify({ frames: N, replay, exported: { ...exported, pageErrors: undefined } }, null, 2));

  if (failures.length > 0) {
    for (const f of failures) console.error(`  ✗ ${f}`);
    process.exit(1);
  }
  console.log('[director-smoke] ✓ pass — the export is the replay, frame for frame, as a playable 1080p60 MP4');
}

main().catch((err) => {
  console.error('[director-smoke] fatal:', err);
  process.exit(1);
});
