/**
 * voiceDigestScenario.ts — the TS twin of emscripten/voice_digest.h: one fixed
 * VoiceFrame sequence, rendered and hashed bit for bit (FNV-1a over every output
 * float's 32 bits, left then right per sample).
 *
 * Every number is dyadic (exact in float32 and in a double), so this driver and
 * the host smoke hand the voice identical frames. The digest test replays it
 * through the committed watershed_voice.wasm against kVoiceDigest (host ==
 * wasm), and the perf test reuses its plunge frame. Change both files together.
 */
import {
  VOICE_BAND_STRIDE,
  VOICE_FRAME_FLOATS,
  VOICE_FRAME_HEADER,
  VOICE_RINGS,
  VOICE_SIDES,
} from '../systems/audio/riverVoice/voiceAbi.generated';
import type { RiverVoiceEngine } from '../systems/audio/riverVoice/riverVoiceEngine';

export const DIGEST_SAMPLE_RATE = 48000;
export const DIGEST_SEED = 0x5eed1234;
/** Samples per VoiceFrame: 1/64 s at 48 kHz, rendered as 5 quanta of 128 and one of 110. */
export const DIGEST_FRAME_SAMPLES = 750;
export const DIGEST_FRAMES = 140;

type Band = readonly [coverage: number, depth: number, speed: number, froude: number, breaking: number, roughness: number, convergence: number];

const POOL: Band = [1, 1.25, 0.3125, 0.09375, 0, 0.015625, 0];
const RAPIDS_L: Band = [1, 0.5, 4, 1.8125, 0.25, 0.1875, 0.5];
const RAPIDS_R: Band = [0.75, 0.625, 3.5, 1.4375, 0.125, 0.125, 0.25];
const PLUNGE_L: Band = [0.5, 1.5, 2, 0.5, 0.0625, 0.0625, 0];
const PLUNGE_R: Band = [1, 2, 6, 2.5, 0.625, 0.375, 1.25];

/**
 * Frame `k` into `f`: 0-29 a tranquil pool, 30-59 rapids (a splash on the left at
 * 40), 60-79 a plunge pool loud on the right, 80-139 no frame. False when none.
 */
export function digestFrameAt(k: number, f: Float32Array): boolean {
  if (k >= 80) return false;
  f.fill(0);
  let left: Band;
  let right: Band;
  let discharge = 40;
  if (k < 30) {
    left = right = POOL;
    f[6] = 1;
  } else if (k < 60) {
    left = RAPIDS_L;
    right = RAPIDS_R;
    discharge = 54;
    f[6] = 0.875;
    if (k === 40) f[3] = 1.5;
  } else {
    left = PLUNGE_L;
    right = PLUNGE_R;
    discharge = 80;
    f[6] = 0.75;
    f[4] = k === 62 ? 2.25 : 0;
  }
  f[0] = 0.015625;
  f[1] = discharge;
  f[2] = 40;
  f[5] = 1.5;
  f[7] = k < 30 ? 0.25 : 1.75;
  for (let side = 0; side < VOICE_SIDES; side += 1) {
    const b = side === 0 ? left : right;
    for (let ring = 0; ring < VOICE_RINGS; ring += 1) {
      const fade = 1 - 0.125 * ring;
      const at = VOICE_FRAME_HEADER + (side * VOICE_RINGS + ring) * VOICE_BAND_STRIDE;
      f[at] = b[0] * fade;
      f[at + 1] = b[1];
      f[at + 2] = b[2];
      f[at + 3] = b[3];
      f[at + 4] = b[4] * fade;
      f[at + 5] = b[5];
      f[at + 6] = b[6];
    }
  }
  return true;
}

/** FNV-1a over 32-bit words, low byte first: voice_digest.h `Fnv`. */
function fnvWord(h: number, word: number): number {
  let out = h;
  for (let i = 0; i < 4; i += 1) out = Math.imul((out ^ ((word >>> (8 * i)) & 0xff)) >>> 0, 0x01000193) >>> 0;
  return out;
}

/** Render the scenario through `engine` (block ≥ 128); returns the digest and both channels. */
export function renderDigestScenario(engine: RiverVoiceEngine): { digest: number; left: Float32Array; right: Float32Array } {
  const total = DIGEST_FRAMES * DIGEST_FRAME_SAMPLES;
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  const frame = new Float32Array(VOICE_FRAME_FLOATS);
  let at = 0;
  for (let k = 0; k < DIGEST_FRAMES; k += 1) {
    if (digestFrameAt(k, frame)) engine.push(frame);
    let remaining = DIGEST_FRAME_SAMPLES;
    while (remaining > 0) {
      const n = Math.min(remaining, 128);
      engine.render(left.subarray(at, at + n), right.subarray(at, at + n));
      at += n;
      remaining -= n;
    }
  }
  const lBits = new Uint32Array(left.buffer);
  const rBits = new Uint32Array(right.buffer);
  let h = 0x811c9dc5;
  for (let i = 0; i < total; i += 1) {
    h = fnvWord(h, lBits[i]);
    h = fnvWord(h, rBits[i]);
  }
  return { digest: h, left, right };
}
