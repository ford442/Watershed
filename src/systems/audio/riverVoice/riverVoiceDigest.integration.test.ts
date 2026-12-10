// @vitest-environment node
/**
 * riverVoiceDigest.integration.test.ts — the shipped river voice renders the
 * host's buffer bit for bit (the issue's "host smoke golden").
 *
 * Replays src/testing/voiceDigestScenario.ts (the twin of emscripten/voice_digest.h) through
 * the committed watershed_voice.wasm and compares the FNV-1a digest of every
 * output float with kVoiceDigest, which host_smoke.cpp checks against the host
 * build. Also pins what makes the module loadable in an AudioWorkletGlobalScope:
 * no imports, a fixed memory, the stamp's sha.
 *
 * Runs in `pnpm test` (the committed module) and `pnpm test:wasm` (after CI's
 * pinned rebuild). Under WATERSHED_NATIVE_DIR (CI's Debug-wasm job) it renders
 * the Debug voice built there instead: -O0 must give the same digest, since
 * -ffp-contract=off and the voice's own sin / cos / exp leave the optimizer
 * nothing to reassociate. A scenario change goes into both files, then
 * `WATERSHED_PRINT_DIGESTS=1 emscripten/build-host/watershed_host_smoke`.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createRiverVoiceEngine, instantiateVoiceModule } from './riverVoiceEngine';
import { VOICE_WASM_SHA } from './voiceArtifactStamp';
import { DIGEST_FRAME_SAMPLES, DIGEST_SAMPLE_RATE, DIGEST_SEED, renderDigestScenario } from '../../../testing/voiceDigestScenario';

const REPO = resolve(__dirname, '../../../..');
const DEBUG_DIR = process.env['WATERSHED_NATIVE_DIR'];
const VOICE_IS_SHIPPED = DEBUG_DIR === undefined;
const WASM = readFileSync(
  VOICE_IS_SHIPPED ? resolve(__dirname, 'watershed_voice.wasm') : resolve(REPO, DEBUG_DIR, 'watershed_voice.wasm'),
);
const HEADER = readFileSync(resolve(REPO, 'emscripten/voice_digest.h'), 'utf8');

const hex = (v: number) => `0x${v.toString(16).padStart(8, '0')}`;

function expectedDigest(): number {
  const m = /kVoiceDigest = 0x([0-9a-f]{8})u;/.exec(HEADER);
  if (!m) throw new Error('voice_digest.h has no kVoiceDigest');
  return Number.parseInt(m[1], 16);
}

const rms = (v: Float32Array, from: number, to: number) => {
  let s = 0;
  for (let i = from; i < to; i += 1) s += v[i] * v[i];
  return Math.sqrt(s / (to - from));
};

describe('watershed_voice.wasm', () => {
  it('is the module the stamp names, with no imports and a fixed memory', () => {
    // The stamp names the shipped module only; a Debug build is -O0 -g3.
    if (VOICE_IS_SHIPPED) expect(createHash('sha256').update(WASM).digest('hex').slice(0, 16)).toBe(VOICE_WASM_SHA);
    const module = new WebAssembly.Module(WASM);
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const memory = WebAssembly.Module.exports(module).find((e) => e.name === 'memory');
    expect(memory?.kind).toBe('memory');
    const instance = new WebAssembly.Instance(module, {});
    const mem = instance.exports['memory'] as WebAssembly.Memory;
    expect(() => mem.grow(0)).not.toThrow();
    // No growth: the heap is 256 KiB and stays there (a view made at bind stays valid).
    expect(mem.buffer.byteLength).toBe(256 * 1024);
  });

  it('renders kVoiceDigest for the voice_digest.h scenario (wasm == host, bit for bit)', () => {
    const engine = createRiverVoiceEngine(instantiateVoiceModule(WASM), DIGEST_SAMPLE_RATE, DIGEST_SEED);
    const { digest, left, right } = renderDigestScenario(engine);
    engine.dispose();
    expect(hex(digest)).toBe(hex(expectedDigest()));

    // What the golden stands for: the same voice, three different waters.
    const seg = (k0: number, k1: number) => [k0 * DIGEST_FRAME_SAMPLES, k1 * DIGEST_FRAME_SAMPLES] as const;
    const pool = rms(left, ...seg(10, 30));
    const rapids = rms(left, ...seg(40, 60));
    const plungeL = rms(left, ...seg(65, 80));
    const plungeR = rms(right, ...seg(65, 80));
    expect(rapids).toBeGreaterThan(3 * pool);
    expect(plungeR).toBeGreaterThan(1.5 * plungeL);
    // No frames for 0.4 s: the voice fades out by itself.
    expect(rms(left, ...seg(130, 140))).toBeLessThan(0.1 * pool);
    for (const v of [left, right]) for (const x of v) if (!(Math.abs(x) <= 1)) throw new Error(`sample ${x}`);
  });

  it('refuses a non-finite or out-of-range frame without changing the voice', () => {
    const engine = createRiverVoiceEngine(instantiateVoiceModule(WASM), DIGEST_SAMPLE_RATE, 1);
    const frame = new Float32Array(64);
    frame[0] = 0.015625;
    expect(engine.push(frame)).toBe(1);
    frame[9] = Number.NaN;
    expect(engine.push(frame)).toBe(0);
    frame[9] = 0;
    frame[0] = 5;
    expect(engine.push(frame)).toBe(3);
    expect(() => createRiverVoiceEngine(instantiateVoiceModule(WASM), 1000, 1)).toThrow(RangeError);
    engine.dispose();
  });
});
