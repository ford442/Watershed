/**
 * One ABI source (#575). Before this, the export table was typed by hand in
 * five places (bindings.cpp, the WASM_ABI arity table, the TS interface, the
 * headers, WASM.md) and a test compared the version numbers and arities. Now
 * emscripten/abi.def is the one declaration and scripts/gen-abi.mjs writes the
 * rest; this runs its --check on every `pnpm test` (it also runs in
 * `pnpm typecheck` and in every CMake build), and pins what the check is for.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkAbi, checkImplementations, parseDef, stampVersion, versionedDocs } from '../../../scripts/gen-abi.mjs';
import { WASM_ABI, WASM_ABI_VERSION } from './wasmAbi';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const def = readFileSync(resolve(root, 'emscripten/abi.def'), 'utf8');
const read = (file: string) => readFileSync(resolve(root, file), 'utf8');

describe('watershed_native ABI: abi.def is the one source (#575)', () => {
  it('gen-abi --check: the headers and every generated file agree with abi.def', () => {
    expect(checkAbi()).toEqual([]);
  });

  it('the table has every abi.def export and nothing else', () => {
    expect(Object.keys(WASM_ABI).sort()).toEqual(parseDef(def).fns.map((f) => f.name).sort());
    expect(WASM_ABI_VERSION).toBe(parseDef(def).version);
  });

  it('a same-type parameter swap in a header is reported by name', () => {
    const model = parseDef(def);
    const swapped = (h: string) => {
      const text = readFileSync(resolve(root, 'emscripten', h), 'utf8');
      // routeReach's (…, float inflowQ, float dt, …): the first such pair in routing.h.
      return h === 'routing.h' ? text.replace(/float inflowQ,(\s*)float dt,/, 'float dt,$1float inflowQ,') : text;
    };
    const problems = checkImplementations(model, swapped);
    expect(problems.join('\n')).toMatch(/routing\.h: routeReach\(.*float dt, float inflowQ/);
  });

  it('every live Markdown file that states the required version states this one', () => {
    const stating = versionedDocs().flatMap((doc) => {
      const stated = [...read(doc).matchAll(/`WASM_ABI_VERSION`[^.\n]*?\*\*(\d+)\*\*/g)];
      for (const m of stated) expect(Number(m[1]), doc).toBe(WASM_ABI_VERSION);
      return stated.length ? [doc] : [];
    });
    expect(stating).toEqual(expect.arrayContaining(['SYSTEMS.md', 'WASM.md']));
    for (const doc of stating) expect(read(doc), doc).not.toMatch(/MIN_WASM_ABI_VERSION`?\s*(?:is|=|\()\s*\*?\*?\d/);
  });

  it('gen:abi restamps a stale sentence and leaves history alone', () => {
    const stale = 'requires `WASM_ABI_VERSION` (**17**) exactly. getVersion() was **7** then.';
    expect(stampVersion(stale, 20)).toBe('requires `WASM_ABI_VERSION` (**20**) exactly. getVersion() was **7** then.');
  });
});
