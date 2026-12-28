/**
 * vite.config.ts — a verifier bundle: src/sim/headless/ as it is, for plain Node (#660 B).
 *
 * `pnpm league:build` (server/scripts/build-verifier.mjs) runs this and puts the WASM binaries
 * and a manifest beside the output. Nothing here patches sim code: the bundle is the modules
 * `pnpm campaign --verify` runs, through the same Rapier plugin.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { InlineConfig } from 'vite';
import { rapierWasmPlugin } from '../../scripts/rapierWasmPlugin';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const config: InlineConfig = {
  root: repoRoot,
  publicDir: false,
  logLevel: 'warn',
  define: {
    __WATERSHED_ASSET_BASE__: JSON.stringify('./'),
    // A label only, and a constant: the bundle's hash must depend on its code, not on when it was built.
    __WATERSHED_BUILD_IDENTITY__: JSON.stringify('league-verifier'),
  },
  resolve: { dedupe: ['three'] },
  assetsInclude: ['**/*.wasm'],
  plugins: [rapierWasmPlugin({ wasmBeside: 'rapier_wasm3d_bg.wasm' })],
  // Everything goes in: the bundle outlives this checkout's node_modules.
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: path.join(repoRoot, 'server/verifier/worker.ts'),
    outDir: path.join(repoRoot, 'server/builds/.staging'),
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    sourcemap: false,
    rollupOptions: { output: { entryFileNames: 'verifier.mjs', chunkFileNames: 'chunk-[name].mjs', format: 'es' } },
  },
};

export default config;
