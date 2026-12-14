// @vitest-environment node
/**
 * riverVoiceFrame — the VoiceFrame from an SWE field, and what the voice makes
 * of it: a pond, rapids and a plunge pool built as SWE states (not presets)
 * give frames the committed watershed_voice.wasm renders measurably different.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  VOICE_BAND_STRIDE,
  VOICE_FRAME_FLOATS,
  VOICE_FRAME_HEADER,
  VOICE_RINGS,
} from '../systems/audio/riverVoice/voiceAbi.generated';
import { createRiverVoiceEngine, instantiateVoiceModule } from '../systems/audio/riverVoice/riverVoiceEngine';
import { computeVoiceFrame, createVoiceFrame, type VoiceField, type VoiceFrameListener } from './riverVoiceFrame';

const W = 96;
const Z = 96;
const DX = 0.5;
const H = 1;
const G = 9.80665;
/** The listener stands at the grid's centre, looking down −Z (right is +X). */
const LISTENER: VoiceFrameListener = { x: 24, z: 24, fx: 0, fz: -1, vx: 0, vz: 0, heightAboveSheet: 1.5 };

type CellFn = (x: number, z: number) => { depth: number; eta?: number; u?: number; w?: number };

/** A field whose cell (i, j) is at world (i·dx, j·dx): bed b = H + η − depth. */
function field(cell: CellFn): VoiceField {
  const n = W * Z;
  const h = new Float32Array(n);
  const u = new Float32Array(n);
  const w = new Float32Array(n);
  const b = new Float32Array(n);
  for (let j = 0; j < Z; j += 1) {
    for (let i = 0; i < W; i += 1) {
      const k = j * W + i;
      const c = cell(i * DX, j * DX);
      h[k] = c.eta ?? 0;
      u[k] = c.u ?? 0;
      w[k] = c.w ?? 0;
      b[k] = H + h[k] - c.depth;
    }
  }
  return { h, u, w, b, width: W, height: Z, dx: DX, originX: 0, originZ: 0, H, g: G };
}

const STEP = { dt: 1 / 64, discharge: 40, dischargeRef: 40, surface: [] as number[] };

const band = (f: Float32Array, side: number, ring: number) => {
  const at = VOICE_FRAME_HEADER + (side * VOICE_RINGS + ring) * VOICE_BAND_STRIDE;
  const [coverage, depth, speed, froude, breaking, roughness, convergence] = f.subarray(at, at + VOICE_BAND_STRIDE);
  return { coverage, depth, speed, froude, breaking, roughness, convergence };
};

/** Still, deep water everywhere. */
const pond = field(() => ({ depth: 1.2 }));
/** Shallow, fast, broken water: supercritical with standing waves a metre apart. */
const rapids = field((x, z) => ({
  depth: 0.35,
  w: -3.2,
  u: 0.4 * Math.sin(z * 1.7),
  eta: 0.06 * Math.sin(x * 3.1) * Math.cos(z * 2.9),
}));
/** A plunge pool on the right: water falling in, piling up and boiling; calm on the left. */
const plunge = field((x, z) => {
  const dx = x - LISTENER.x;
  if (dx < 0) return { depth: 1.5, w: -0.2 };
  const r = Math.hypot(dx - 6, z - LISTENER.z);
  // Radial inflow towards the plunge point (convergence), fast and choppy near it.
  const speed = 5 * Math.exp(-r / 6);
  return {
    depth: 0.6 + 0.02 * r,
    u: r > 0 ? (-(dx - 6) / r) * speed : 0,
    w: r > 0 ? (-(z - LISTENER.z) / r) * speed : 0,
    eta: 0.12 * Math.exp(-r / 4) * Math.sin(r * 4),
  };
});

describe('computeVoiceFrame', () => {
  it('reads a still pond as tranquil, wet all round', () => {
    const f = computeVoiceFrame(createVoiceFrame(), pond, LISTENER, STEP);
    expect(f.length).toBe(VOICE_FRAME_FLOATS);
    for (let side = 0; side < 2; side += 1) {
      for (let ring = 0; ring < VOICE_RINGS; ring += 1) {
        const b = band(f, side, ring);
        expect(b.coverage).toBeCloseTo(1, 5);
        expect(b.depth).toBeCloseTo(1.2, 4);
        expect(b.speed).toBe(0);
        expect(b.froude).toBe(0);
        expect(b.breaking).toBe(0);
      }
    }
    expect(f[6]).toBeCloseTo(1, 5); // wet share
    expect(f[5]).toBeCloseTo(1.5, 5); // listener height over the water (η = 0 here)
  });

  it('reads rapids as supercritical, breaking and rough', () => {
    const f = computeVoiceFrame(createVoiceFrame(), rapids, LISTENER, STEP);
    const near = band(f, 0, 0);
    expect(near.froude).toBeGreaterThan(1.4);
    expect(near.speed).toBeGreaterThan(3);
    expect(near.breaking).toBeGreaterThan(0.2);
    expect(near.roughness).toBeGreaterThan(0.01);
    const calm = band(computeVoiceFrame(createVoiceFrame(), pond, LISTENER, STEP), 0, 0);
    expect(near.roughness).toBeGreaterThan(10 * calm.roughness + 1e-3);
  });

  it('puts the plunge on the right of the heading, and its water piling up', () => {
    const f = computeVoiceFrame(createVoiceFrame(), plunge, LISTENER, STEP);
    const left = band(f, 0, 1);
    const right = band(f, 1, 1);
    expect(right.speed).toBeGreaterThan(3 * left.speed);
    expect(right.convergence).toBeGreaterThan(0.2);
    expect(right.breaking).toBeGreaterThan(left.breaking);
    // Turn round (heading +Z): the plunge is on the left now (the column straight
    // ahead / behind counts as right either way, so not to the bit).
    const back = computeVoiceFrame(createVoiceFrame(), plunge, { ...LISTENER, fz: 1 }, STEP);
    expect(band(back, 0, 1).speed).toBeGreaterThan(3 * band(back, 1, 1).speed);
    expect(Math.abs(band(back, 0, 1).speed - right.speed)).toBeLessThan(0.1 * right.speed);
  });

  it('counts a dry bank as no coverage and ignores cells past 40 m', () => {
    const bank = field((x) => (x < LISTENER.x ? { depth: 0 } : { depth: 0.8, w: -1 }));
    const f = computeVoiceFrame(createVoiceFrame(), bank, LISTENER, STEP);
    expect(band(f, 0, 2).coverage).toBe(0);
    expect(band(f, 1, 2).coverage).toBeGreaterThan(0.9);
    expect(f[6]).toBeGreaterThan(0.4);
    expect(f[6]).toBeLessThan(0.6);
    // A listener 100 m away from the window hears nothing of it.
    const far = computeVoiceFrame(createVoiceFrame(), rapids, { ...LISTENER, x: 200 }, STEP);
    expect(far.subarray(VOICE_FRAME_HEADER).every((v) => v === 0)).toBe(true);
  });

  it('splits the step\'s splashes by side, and takes η off the listener\'s height', () => {
    const k = (i: number, j: number) => j * W + i;
    const leftCell = k(40, 48); // x = 20 m: left of a −Z heading
    const lifted = field(() => ({ depth: 1, eta: 0.25 }));
    const f = computeVoiceFrame(createVoiceFrame(), lifted, LISTENER, { ...STEP, surface: [leftCell, 0.4, leftCell, -0.1] });
    expect(f[3]).toBeGreaterThan(0);
    expect(f[4]).toBe(0);
    expect(f[5]).toBeCloseTo(1.25, 5);
  });

  it('clamps everything into the documented ranges, NaN included', () => {
    const bad = field(() => ({ depth: 0.5, w: Number.NaN, u: 1e9, eta: Number.POSITIVE_INFINITY }));
    const f = computeVoiceFrame(createVoiceFrame(), bad, { ...LISTENER, heightAboveSheet: Number.NaN, vx: 1e12 }, {
      dt: 5,
      discharge: Number.NaN,
      dischargeRef: -1,
      surface: [3, Number.NaN, -1, 2, 1e12, 1],
    });
    expect(f.every(Number.isFinite)).toBe(true);
    expect(f[0]).toBe(1);
    expect(f[7]).toBe(1000);
  });
});

describe('the river voice hears the SWE state', () => {
  const WASM = readFileSync(resolve(__dirname, '../systems/audio/riverVoice/watershed_voice.wasm'));

  /** One second of the voice fed `water`'s frame at 64 Hz: RMS per channel and zero-crossing rate. */
  function listen(water: VoiceField) {
    const engine = createRiverVoiceEngine(instantiateVoiceModule(WASM), 48000, 0x1234);
    const frame = computeVoiceFrame(createVoiceFrame(), water, LISTENER, STEP);
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    let sl = 0;
    let sr = 0;
    let crossings = 0;
    let n = 0;
    let prev = 0;
    for (let q = 0; q < 2 * 375; q += 1) {
      if (q % 6 === 0) expect(engine.push(frame)).toBe(1);
      expect(engine.render(l, r)).toBe(1);
      if (q < 375) continue; // the second half: settled
      for (let i = 0; i < 128; i += 1) {
        sl += l[i] * l[i];
        sr += r[i] * r[i];
        if ((l[i] >= 0) !== (prev >= 0)) crossings += 1;
        prev = l[i];
        n += 1;
      }
    }
    engine.dispose();
    return { left: Math.sqrt(sl / n), right: Math.sqrt(sr / n), zcr: crossings / n };
  }

  it('sounds a pond, rapids and a plunge pool differently, from the field alone', () => {
    const still = listen(pond);
    const white = listen(rapids);
    const fall = listen(plunge);
    // Rapids roar over a pond's lap, and brighter.
    expect(white.left).toBeGreaterThan(3 * still.left);
    expect(white.zcr).toBeGreaterThan(1.5 * still.zcr);
    // The plunge is on the right: that channel carries it.
    expect(fall.right).toBeGreaterThan(1.5 * fall.left);
    expect(fall.right).toBeGreaterThan(2 * still.right);
  });
});
