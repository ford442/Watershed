#!/usr/bin/env node
/**
 * GPU particle compute vs its CPU reference — parity gate (#595 A.1).
 *
 *   pnpm test:particle-compute
 *
 * Starts a Vite dev server, opens verification/particle_compute_parity.html in
 * headless Chromium (SwiftShader for both WebGPU and WebGL2) and runs
 * src/rendering/compute/particleParity.ts: the one TSL particle kernel on
 * three's node renderer, native WebGPU and the WebGL2 backend, against
 * `stepParticleFieldReference`, plus a draw of every particle material.
 * Exits non-zero if a scenario diverges, a material fails to build, a backend
 * is missing, or the page logs an error (three reports shader build failures
 * on the console).
 *
 * Env:
 *   PUPPETEER_EXECUTABLE_PATH  Chrome/Chromium binary override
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
});
await server.listen();
const address = server.httpServer.address();
const url = `http://127.0.0.1:${address.port}/verification/particle_compute_parity.html`;

let exitCode = 1;
const pageErrors = [];
const browser = await puppeteer.launch({
  headless: 'new',
  executablePath: resolveChromePath(),
  protocolTimeout: 180_000,
  args: CHROME_ARGS,
});
try {
  const page = await browser.newPage();
  page.on('pageerror', (error) => pageErrors.push(`[page] ${error.message}`));
  page.on('console', (msg) => {
    if (process.env.PARITY_DEBUG) console.log(`[${msg.type()}] ${msg.text()}`);
    if (msg.type() === 'error') pageErrors.push(`[console] ${msg.text()}`);
  });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await page.waitForFunction(() => window.__particleParity !== undefined, { timeout: 180_000, polling: 250 });
  const report = await page.evaluate(() => window.__particleParity);

  if (report.error) {
    console.error(`Particle compute parity could not run:\n${report.error}`);
  } else {
    console.log(`WebGPU adapter: ${report.adapter ?? '(none — WebGPU not checked)'}`);
    for (const r of report.results) {
      const diff = Number.isFinite(r.maxDiff) ? r.maxDiff.toExponential(2) : 'n/a';
      console.log(`${r.ok ? '✓' : '✗'} [${r.backend}] ${r.name}  max|Δ|=${diff}  ${r.detail}`);
    }
    const failed = report.results.filter((r) => !r.ok);
    const backends = new Set(report.results.map((r) => r.backend));
    if (!backends.has('webgpu')) failed.push({ name: 'no WebGPU adapter: the native backend was not checked' });
    for (const error of pageErrors) console.error(error);
    console.log(
      failed.length === 0 && pageErrors.length === 0
        ? `Particle compute parity ok (${report.results.length} checks)`
        : `Particle compute parity FAILED: ${failed.length} check(s), ${pageErrors.length} page error(s)`,
    );
    exitCode = failed.length === 0 && pageErrors.length === 0 && report.results.length > 0 ? 0 : 1;
  }
} finally {
  await browser.close();
  await server.close();
}
process.exit(exitCode);
