/**
 * #485 B, #657 D — Rapier's wasm is one hashed asset, never base64 text in a bundle.
 *
 * scripts/rapierWasmPlugin.ts loads the deterministic package's `rapier_wasm3d_bg.wasm`
 * by URL. This inspects the real production output, so it only runs where `vite build` has
 * run (CI builds before `pnpm test`).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const assetsDir = join(repoRoot, 'build/assets');
const built = existsSync(assetsDir) && readdirSync(assetsDir).some((f) => /^vendor-rapier-.*\.js$/.test(f));

describe.skipIf(!built)('Rapier wasm in the production build', () => {
  const files = built ? readdirSync(assetsDir) : [];
  const chunks = files.filter((f) => f.endsWith('.js'));
  const wasm = files.filter((f) => /^rapier_wasm3d_bg-[^/]+\.wasm$/.test(f));
  // Inlined, Rapier's wasm would be 2.1 M chars; the third-party wasm decoder and the SMAA
  // lookup PNG that legitimately sit in the entry are both under 50 k. A linear
  // scan: a `{100000,}` regex over 1 MB chunks backtracks past the test timeout.
  const RAPIER_SIZED_BASE64 = 100_000;
  const longestBase64Run = (text: string): number => {
    let best = 0;
    let run = 0;
    for (let i = 0; i < text.length; i += 1) {
      const c = text.charCodeAt(i);
      const b64 =
        (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 43 || c === 47 || c === 61;
      run = b64 ? run + 1 : 0;
      if (run > best) best = run;
    }
    return best;
  };

  it('ships exactly one rapier .wasm, byte-for-byte the one in the package', () => {
    expect(wasm).toHaveLength(1);
    const shipped = readFileSync(join(assetsDir, wasm[0]));
    const pkg = readFileSync(join(repoRoot, 'node_modules/@dimforge/rapier3d-deterministic/rapier_wasm3d_bg.wasm'));
    expect(shipped.equals(pkg)).toBe(true);
  });

  it('keeps the base64 wasm literal out of every chunk', () => {
    for (const f of chunks) {
      const text = readFileSync(join(assetsDir, f), 'utf8');
      expect(longestBase64Run(text), `${f} holds a Rapier-sized base64 literal`).toBeLessThan(RAPIER_SIZED_BASE64);
    }
  });

  it('has the page load that file by its hashed URL', () => {
    // `virtual:rapier-wasm` is emitted with the entry, not with the engine's glue.
    const refs = chunks.filter((f) => readFileSync(join(assetsDir, f), 'utf8').includes(wasm[0]));
    expect(refs.some((f) => f.startsWith('index-'))).toBe(true);
  });
});
