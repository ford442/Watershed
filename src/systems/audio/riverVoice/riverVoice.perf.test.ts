// @vitest-environment node
/**
 * Perf project (`pnpm test:perf`): the river voice renders a 128-frame quantum in
 * under 0.3 ms (the issue's budget; a quantum at 48 kHz is 2.67 ms of audio).
 *
 * The committed watershed_voice.wasm, driven as the worklet drives it, on the
 * heaviest input it can be given: every band breaking and piling up, both sides
 * splashing, so the bubble pool stays full (VOICE_MAX_BUBBLES resonators) and
 * every filter runs. Frames arrive every 6 quanta, as the sim's 64 Hz steps do.
 * Both the mean and the worst 64-quantum stretch must fit.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createRiverVoiceEngine, instantiateVoiceModule } from './riverVoiceEngine';
import { VOICE_BANDS, VOICE_BAND_STRIDE, VOICE_FRAME_FLOATS, VOICE_FRAME_HEADER } from './voiceAbi.generated';

const BUDGET_MS = 0.3;
const WASM = readFileSync(resolve(__dirname, 'watershed_voice.wasm'));

function worstFrame(): Float32Array {
  const f = new Float32Array(VOICE_FRAME_FLOATS);
  f.set([1 / 64, 400, 40, 3, 3, 0.5, 1, 6]);
  for (let b = 0; b < VOICE_BANDS; b += 1) {
    f.set([1, 1.5, 8, 3, 1, 0.5, 10], VOICE_FRAME_HEADER + b * VOICE_BAND_STRIDE);
  }
  return f;
}

describe('river voice budget', () => {
  it(`renders a 128-frame quantum in under ${BUDGET_MS} ms`, () => {
    const engine = createRiverVoiceEngine(instantiateVoiceModule(WASM), 48000, 3);
    const frame = worstFrame();
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    for (let q = 0; q < 600; q += 1) {
      if (q % 6 === 0) engine.push(frame);
      engine.render(l, r);
    }
    const BATCH = 64;
    const batches = 60;
    let total = 0;
    let worst = 0;
    for (let b = 0; b < batches; b += 1) {
      const t0 = performance.now();
      for (let q = 0; q < BATCH; q += 1) {
        if (q % 6 === 0) engine.push(frame);
        engine.render(l, r);
      }
      const ms = (performance.now() - t0) / BATCH;
      total += ms;
      worst = Math.max(worst, ms);
    }
    engine.dispose();
    const mean = total / batches;
    console.info(`[river voice] ${(mean * 1000).toFixed(1)} µs mean, ${(worst * 1000).toFixed(1)} µs worst per quantum`);
    expect(l.some((v) => v !== 0)).toBe(true);
    expect(mean).toBeLessThan(BUDGET_MS);
    expect(worst).toBeLessThan(BUDGET_MS);
  });
});
