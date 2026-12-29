#!/usr/bin/env node
/**
 * Temporal AA on both backends of the node renderer — image gate (#669 A).
 *
 *   pnpm test:temporal-aa
 *
 * Starts a Vite dev server, opens verification/temporal_aa.html in headless
 * Chromium (SwiftShader for both WebGPU and WebGL2) and runs
 * src/components/postProcessing/temporal/temporalParity.ts: motion vectors
 * against rays cast on the CPU, resolved frames against supersampled ones, and
 * what is left behind things that move. Exits non-zero if a check fails, a
 * backend is missing, or the page logs an error (three reports shader build
 * failures on the console).
 *
 * Env:
 *   PUPPETEER_EXECUTABLE_PATH  Chrome/Chromium binary override
 *   PARITY_DEBUG=1             print the page's console
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { createServer } from 'vite';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The same SwiftShader WebGPU set-up as swe_wgsl_parity.mjs (see RENDERER.md).
const CHROME_ARGS = [
  '--no-sandbox',
  '--headless=new',
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-webgpu-adapter=swiftshader',
  '--use-angle=swiftshader',
  '--disable-blink-features=WebGPUExperimentalFeatures',
  '--ignore-gpu-blocklist',
  '--disable-dev-shm-usage',
];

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

const server = await createServer({
  root: rootDir,
  define: { __WATERSHED_ASSET_BASE__: JSON.stringify('/') },
  logLevel: 'warn',
  server: { port: 0, host: '127.0.0.1' },
  // Scan the page's own imports up front, or a cold cache finds `three` mid-run and reloads the page under a device.
  optimizeDeps: { entries: ['verification/temporal_aa.html'] },
});
await server.listen();
const address = server.httpServer.address();
const base = `http://127.0.0.1:${address.port}/verification/temporal_aa.html`;

const BACKENDS = ['webgl2', 'webgpu'];
const GROUPS = (process.env.TEMPORAL_GROUPS ?? 'motion,image,ghosts').split(',');

const failures = [];

/** A browser per page: a software WebGL2 context and a WebGPU device on one GPU process starve each other. */
async function runGroup(backend, group) {
  const started = Date.now();
  const browser = await puppeteer.launch({
    headless: 'new',
    executablePath: resolveChromePath(),
    protocolTimeout: 180_000,
    args: CHROME_ARGS,
  });
  const errors = [];
  try {
    const page = await browser.newPage();
    page.on('pageerror', (error) => errors.push(`[page] ${error.message}`));
    page.on('console', (msg) => {
      if (process.env.PARITY_DEBUG) console.log(`[${msg.type()}] ${msg.text()}`);
      if (msg.type() === 'error') errors.push(`[console] ${msg.text()}`);
    });
    const extra = process.env.TEMPORAL_QUERY ? `&${process.env.TEMPORAL_QUERY}` : '';
    await page.goto(`${base}?backend=${backend}&group=${group}${extra}`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
    await page.waitForFunction(() => window.__temporalAa !== undefined, { timeout: 180_000, polling: 250 });
    const report = await page.evaluate(() => window.__temporalAa);
    if (report.error) errors.push(report.error);
    else if (report.missing) errors.push('no WebGPU adapter: the native backend was not checked');
    else if (report.results.length === 0) errors.push('no checks ran');
    const results = report.results ?? [];
    for (const r of results) console.log(`${r.ok ? '✓' : '✗'} [${r.backend}] ${r.name}  ${r.detail}`);
    failures.push(...results.filter((r) => !r.ok).map((r) => `[${backend}] ${r.name}`));
    failures.push(...errors.map((e) => `[${backend}/${group}] ${e}`));
    console.log(`  ${backend}/${group}: ${results.length} checks in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  } finally {
    await browser.close();
  }
}

try {
  // Two at a time: every one of them renders in software.
  for (const group of GROUPS) await Promise.all(BACKENDS.map((backend) => runGroup(backend, group)));
} finally {
  await server.close();
}
for (const failure of failures) console.error(`✗ ${failure}`);
console.log(failures.length === 0 ? 'Temporal AA ok' : `Temporal AA FAILED: ${failures.length} problem(s)`);
process.exit(failures.length === 0 ? 0 : 1);
