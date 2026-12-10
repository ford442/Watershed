/**
 * hazardSounds — the hazards' own cues, synthesized (#610).
 *
 * The dam has its horn (audio/hornBuffer.ts) and a storm its thunder clap
 * (audio/thunderBuffer.ts); the other two kinds get theirs the same way — no
 * asset, rendered once per manager into an AudioBuffer and played as a one-shot
 * through `AudioManager.playSynthOneShot(name, …)`, which captions it
 * (`CAPTION_FOR_SOUND`):
 *
 *  - `log_groan`   a jam taking load: a low, wavering wooden groan under a
 *                  scatter of dry creaks. ~3 s.
 *  - `ice_crack`   a bridge starting to fail: sharp cracks in quickening bursts
 *                  over a deep, slow boom. ~2.4 s.
 *
 * Pure Float32Array math on the seeded PRNG (never `Math.random`), so a buffer
 * is identical every render and can be unit-tested without an AudioContext.
 */
import { createRng } from '../../math/random';
import { fillThunderChannel, thunderLength } from '../audio/thunderBuffer';

export const LOG_GROAN_SECONDS = 3;
export const ICE_CRACK_SECONDS = 2.4;

export const logGroanLength = (sampleRate: number): number => Math.max(1, Math.floor(sampleRate * LOG_GROAN_SECONDS));
export const iceCrackLength = (sampleRate: number): number => Math.max(1, Math.floor(sampleRate * ICE_CRACK_SECONDS));

/** Scale `out` to a peak of `peak` and fade its last 60 ms to silence (a one-shot never clicks off). */
function finish(out: Float32Array, sampleRate: number, peak: number): void {
  const n = out.length;
  let max = 0;
  for (let i = 0; i < n; i += 1) max = Math.max(max, Math.abs(out[i]!));
  const scale = max > 1e-6 ? peak / max : 0;
  const fade = Math.max(1, Math.floor(sampleRate * 0.06));
  for (let i = 0; i < n; i += 1) out[i] = out[i]! * scale * (i >= n - fade ? (n - 1 - i) / fade : 1);
}

/** One channel of the jam's groan. `seed` decorrelates the second channel. */
export function fillLogGroanChannel(out: Float32Array, sampleRate: number, seed = 0x10c5): void {
  const n = out.length;
  if (n === 0 || !(sampleRate > 0)) return;
  const rng = createRng(seed);
  // Creaks: short damped bursts scattered over the second half, getting closer together.
  const creaks: number[] = [];
  for (let t = 0.6 + rng() * 0.3; t < LOG_GROAN_SECONDS - 0.2; t += 0.12 + rng() * 0.5 * (1 - t / LOG_GROAN_SECONDS)) creaks.push(t);
  const lowK = Math.exp((-2 * Math.PI * 420) / sampleRate);
  let phase = 0;
  let lp = 0;
  for (let i = 0; i < n; i += 1) {
    const t = i / sampleRate;
    // A groan: ~55 Hz fundamental, wavering by a few Hz, swelling as the load builds.
    const hz = 55 + 9 * Math.sin(t * 2.1) + 5 * Math.sin(t * 5.3 + 1);
    phase += (2 * Math.PI * hz) / sampleRate;
    const body = (Math.sin(phase) + 0.5 * Math.sin(2 * phase + 0.4) + 0.25 * Math.sin(3 * phase)) * Math.min(1, t / 0.4) * (0.35 + 0.65 * (t / LOG_GROAN_SECONDS));
    const white = rng() * 2 - 1;
    lp = lp * lowK + white * (1 - lowK);
    let creak = 0;
    for (const at of creaks) {
      const d = t - at;
      if (d >= 0 && d < 0.09) creak += lp * 5 * Math.exp(-d / 0.02) * Math.sin(d * 2 * Math.PI * 310);
    }
    out[i] = body * 0.7 + creak;
  }
  finish(out, sampleRate, 0.9);
}

/** One channel of the bridge's cracking. */
export function fillIceCrackChannel(out: Float32Array, sampleRate: number, seed = 0x1ce0): void {
  const n = out.length;
  if (n === 0 || !(sampleRate > 0)) return;
  const rng = createRng(seed);
  // Cracks in quickening bursts: the gaps shrink as the span gives.
  const cracks: number[] = [];
  let gap = 0.5;
  for (let t = 0.15; t < ICE_CRACK_SECONDS - 0.3; t += gap) {
    cracks.push(t);
    gap = Math.max(0.07, gap * (0.62 + rng() * 0.2));
  }
  const highK = Math.exp((-2 * Math.PI * 1500) / sampleRate);
  const boomK = Math.exp((-2 * Math.PI * 70) / sampleRate);
  let hp = 0;
  let boom = 0;
  for (let i = 0; i < n; i += 1) {
    const t = i / sampleRate;
    const white = rng() * 2 - 1;
    hp = hp * highK + white * (1 - highK);
    const bright = white - hp; // high-passed: the snap
    let snap = 0;
    for (let c = 0; c < cracks.length; c += 1) {
      const d = t - cracks[c]!;
      if (d >= 0 && d < 0.25) snap += bright * Math.exp(-d / 0.018) * (0.4 + 0.6 * ((c + 1) / cracks.length));
    }
    boom = boom * boomK + white * (1 - boomK);
    const low = boom * 18 * Math.min(1, t / 0.5) * Math.exp(-Math.max(0, t - 1.4) / 0.5);
    out[i] = snap * 0.9 + low;
  }
  finish(out, sampleRate, 0.9);
}

/** The jam's groan as a stereo AudioBuffer. */
export function createLogGroanBuffer(context: BaseAudioContext): AudioBuffer {
  const sampleRate = context.sampleRate;
  const buffer = context.createBuffer(2, logGroanLength(sampleRate), sampleRate);
  fillLogGroanChannel(buffer.getChannelData(0), sampleRate, 0x10c5);
  fillLogGroanChannel(buffer.getChannelData(1), sampleRate, 0x10c6);
  return buffer;
}

/** The bridge's cracking as a stereo AudioBuffer. */
export function createIceCrackBuffer(context: BaseAudioContext): AudioBuffer {
  const sampleRate = context.sampleRate;
  const buffer = context.createBuffer(2, iceCrackLength(sampleRate), sampleRate);
  fillIceCrackChannel(buffer.getChannelData(0), sampleRate, 0x1ce0);
  fillIceCrackChannel(buffer.getChannelData(1), sampleRate, 0x1ce1);
  return buffer;
}

/** The storm that sets a flash flood off: the clap the lightning system already synthesizes, on its own seed. */
export function createStormThunderBuffer(context: BaseAudioContext): AudioBuffer {
  const sampleRate = context.sampleRate;
  const buffer = context.createBuffer(2, thunderLength(sampleRate), sampleRate);
  fillThunderChannel(buffer.getChannelData(0), sampleRate, 0x7d0e);
  fillThunderChannel(buffer.getChannelData(1), sampleRate, 0x7d0f);
  return buffer;
}
