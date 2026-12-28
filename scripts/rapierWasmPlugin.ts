import path from 'node:path';
import type { Plugin } from 'vite';

/** Rapier's wasm as one hashed asset (#485 B, #657 D).
 *
 *  `@dimforge/rapier3d-deterministic` is written for a bundler with the wasm/ESM integration:
 *  its `rapier_wasm3d.js` does `import * as wasm from './rapier_wasm3d_bg.wasm'`, which neither
 *  Vite nor Node does. This drops that import and serves `virtual:rapier-wasm` in its place,
 *  whose `initRapierWasm()` instantiates the package's own file and hands the exports to the
 *  glue (`__wbg_set_wasm`); `src/physics/rapierModule.ts` awaits it before anyone calls Rapier.
 *  In a page or a worker the file is a `?url` asset — both bundles emit the same content-hashed
 *  name, so build/assets holds one copy. In Node (vitest, `pnpm campaign`) it is read from disk,
 *  out of node_modules; the league's verifier bundle (server/verifier/, `wasmBeside`) reads the
 *  copy its build puts next to it, so the bundle's directory is the whole verifier.
 *
 *  The one rewritten module must have exactly the shape expected here, or the build fails: a
 *  Rapier bump that moves it is an error, never a second or an inlined copy. */
export const RAPIER_PACKAGE = path.resolve('node_modules/@dimforge/rapier3d-deterministic');
const RAPIER_WASM_MODULE = /[\\/]@dimforge[\\/]rapier3d-deterministic[\\/]rapier_wasm3d\.js$/;
const RAPIER_WASM_INIT = 'virtual:rapier-wasm';

export interface RapierWasmPluginOptions {
  /** Node, from a file of this name beside the bundle (`import.meta.url`), not from node_modules. */
  wasmBeside?: string;
}

export function rapierWasmPlugin({ wasmBeside }: RapierWasmPluginOptions = {}): Plugin {
  const glue = JSON.stringify(path.join(RAPIER_PACKAGE, 'rapier_wasm3d_bg.js'));
  const wasm = path.join(RAPIER_PACKAGE, 'rapier_wasm3d_bg.wasm');
  // vite-node transforms in "web" mode too, so `options.ssr` cannot tell; scripts/campaign.mjs says so itself.
  const node = Boolean(process.env['VITEST'] || process.env['WATERSHED_NODE_RUN']);
  return {
    name: 'watershed-rapier-wasm',
    enforce: 'pre',
    resolveId(id) {
      if (id === RAPIER_WASM_INIT) return `\0${RAPIER_WASM_INIT}`;
      // Its package.json names only a `module` entry, which Vite's Node resolution does not read.
      return id === '@dimforge/rapier3d-deterministic' ? path.join(RAPIER_PACKAGE, 'rapier.js') : null;
    },
    load(id) {
      if (id !== `\0${RAPIER_WASM_INIT}`) return null;
      const init = (instance: string) =>
        `import * as glue from ${glue};\nconst imports = { './rapier_wasm3d_bg.js': glue };\n` +
        `export async function initRapierWasm() {\n${instance}\n  glue.__wbg_set_wasm(instance.exports);\n}\n`;
      if (wasmBeside !== undefined) {
        return `import { readFileSync } from 'node:fs';\n${init(
          `  const { instance } = await WebAssembly.instantiate(readFileSync(new URL(${JSON.stringify(`./${wasmBeside}`)}, import.meta.url)), imports);`,
        )}`;
      }
      if (node) {
        return `import { readFileSync } from 'node:fs';\n${init(
          `  const { instance } = await WebAssembly.instantiate(readFileSync(${JSON.stringify(wasm)}), imports);`,
        )}`;
      }
      // A server that mislabels .wasm refuses the streaming path: instantiate from the bytes then.
      return `import url from ${JSON.stringify(`${wasm}?url`)};\n${init(
        `  const response = await fetch(url);
  if (!response.ok) throw new Error('rapier wasm: HTTP ' + response.status);
  const { instance } = await WebAssembly.instantiateStreaming(response.clone(), imports).catch(async () =>
    WebAssembly.instantiate(await response.arrayBuffer(), imports));`,
      )}`;
    },
    transform(code, id) {
      if (!RAPIER_WASM_MODULE.test(id.split('?')[0])) return null;
      const statements = code.split(';').map((part) => part.trim()).filter(Boolean);
      const expected = [
        'import * as wasm from "./rapier_wasm3d_bg.wasm"',
        'export * from "./rapier_wasm3d_bg.js"',
        'import { __wbg_set_wasm } from "./rapier_wasm3d_bg.js"',
        '__wbg_set_wasm(wasm)',
      ];
      if (statements.join('\n') !== expected.join('\n')) {
        this.error(`watershed-rapier-wasm: ${id} is not the module this plugin was written for — re-audit it.`);
      }
      return { code: 'export * from "./rapier_wasm3d_bg.js";\n', map: null };
    },
  };
}
