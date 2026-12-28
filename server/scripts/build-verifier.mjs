#!/usr/bin/env node
/**
 * pnpm league:build — this checkout's verifier bundle (#660 B).
 *
 *   server/builds/<key>/
 *     verifier.mjs (+ chunks)      src/sim/headless/ and what it imports, bundled as it is
 *     watershed_native.{js,wasm}   the committed pair the page ships
 *     rapier_wasm3d_bg.wasm        the deterministic Rapier build
 *     manifest.json                key, the build's stamps (abi, wasm, sim), when it was built
 *
 * `<key>` is the hash of every file but the manifest, so two deploys with the same sim code are
 * one build, and a gameplay change the constants' fingerprint cannot see (code, not tables:
 * RUN_RECORD.md) is another. The service keeps the bundles of the builds still in their grace
 * window (server/src/builds/registry.ts).
 *
 *   node server/scripts/build-verifier.mjs [--out <dir>]    (default server/builds)
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { build, loadConfigFromFile } from 'vite';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
process.chdir(repoRoot); // rapierWasmPlugin resolves node_modules from here

const outAt = process.argv.indexOf('--out');
const buildsDir = outAt > 0 ? resolve(process.argv[outAt + 1] ?? '') : join(repoRoot, 'server/builds');
const staging = join(buildsDir, '.staging');

const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' }, join(repoRoot, 'server/verifier/vite.config.ts'));
if (!loaded) throw new Error('server/verifier/vite.config.ts did not load');
mkdirSync(buildsDir, { recursive: true });
await build({ ...loaded.config, configFile: false, build: { ...loaded.config.build, outDir: staging } });

copyFileSync(join(repoRoot, 'public/watershed_native.js'), join(staging, 'watershed_native.js'));
copyFileSync(join(repoRoot, 'public/watershed_native.wasm'), join(staging, 'watershed_native.wasm'));
copyFileSync(
  join(repoRoot, 'node_modules/@dimforge/rapier3d-deterministic/rapier_wasm3d_bg.wasm'),
  join(staging, 'rapier_wasm3d_bg.wasm'),
);

const hash = createHash('sha256');
for (const name of readdirSync(staging).sort()) hash.update(name).update('\0').update(readFileSync(join(staging, name)));
const key = hash.digest('hex').slice(0, 12);

/** Ask the bundle itself what it is: the stamps are the ones it will hold records to. */
function describe() {
  return new Promise((done, fail) => {
    const worker = new Worker(pathToFileURL(join(staging, 'verifier.mjs')), { workerData: { kind: 'describe' } });
    worker.once('error', fail);
    worker.once('message', (message) => {
      void worker.terminate();
      if (message.type === 'result') done(message.result.build);
      else fail(new Error(message.message ?? 'the bundle did not describe itself'));
    });
  });
}
const { abi, wasm, sim } = await describe();

const git = (...args) => {
  try {
    return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
};
const manifest = { key, abi, wasm, sim, commit: git('rev-parse', '--short', 'HEAD'), builtAt: new Date().toISOString() };

const target = join(buildsDir, key);
if (existsSync(join(target, 'manifest.json'))) {
  // Same code, already here: keep its date, which the grace window counts from.
  rmSync(staging, { recursive: true, force: true });
  console.log(`league build ${key} (unchanged): abi ${abi}, wasm ${wasm}, sim ${sim}`);
} else {
  writeFileSync(join(staging, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  rmSync(target, { recursive: true, force: true });
  renameSync(staging, target);
  console.log(`league build ${key}: abi ${abi}, wasm ${wasm}, sim ${sim}\n  ${target}`);
}
