import { describe, expect, it } from 'vitest';
import {
  fillIceCrackChannel,
  fillLogGroanChannel,
  iceCrackLength,
  logGroanLength,
} from './hazardSounds';

const RATE = 8000;

function peakOf(out: Float32Array): number {
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  return peak;
}

function rms(out: Float32Array, from: number, to: number): number {
  let sum = 0;
  const a = Math.floor(from * RATE);
  const b = Math.floor(to * RATE);
  for (let i = a; i < b; i += 1) sum += out[i]! * out[i]!;
  return Math.sqrt(sum / (b - a));
}

describe.each([
  ['log groan', fillLogGroanChannel, logGroanLength],
  ['ice crack', fillIceCrackChannel, iceCrackLength],
] as const)('hazardSounds — %s (#610)', (_name, fill, length) => {
  const out = new Float32Array(length(RATE));
  fill(out, RATE);

  it('is peak-normalized, finite, and ends in silence', () => {
    expect(peakOf(out)).toBeCloseTo(0.9, 5);
    expect(out.every(Number.isFinite)).toBe(true);
    expect(Math.abs(out[out.length - 1]!)).toBe(0);
  });

  it('is the same on every render (seeded, never Math.random) and differs by seed', () => {
    const again = new Float32Array(out.length);
    fill(again, RATE);
    expect(again).toEqual(out);
    const other = new Float32Array(out.length);
    fill(other, RATE, 12345);
    expect(other).not.toEqual(out);
  });

  it('has body: it is audible through the middle, not a click', () => {
    expect(rms(out, 0.6, 1.8)).toBeGreaterThan(0.02);
  });
});

describe('hazardSounds — empty buffers', () => {
  it('fill leaves an empty or rate-less buffer alone', () => {
    const none = new Float32Array(0);
    expect(() => fillLogGroanChannel(none, RATE)).not.toThrow();
    const buf = new Float32Array(16);
    fillIceCrackChannel(buf, 0);
    expect(buf.every((v) => v === 0)).toBe(true);
  });
});
