import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FIELD_FLOW,
  FIELD_TEXEL_STRIDE,
  MAX_FIELD_IMPULSES,
  WATER_FIELD,
  WATER_FIELD_OFF,
  WaterFieldImpulseQueue,
  advanceWaterFieldWindow,
  decodeHalfFloats,
  f16round,
  fieldSprayCapacity,
  fieldSprayRate,
  fromHalfBits,
  meanSweFlow,
  sampleSweFlowBits,
  toHalfBits,
  waterFieldBudget,
  type WaterFieldForcing,
  type WaterFieldStepInput,
} from './waterFieldCore';
import { stepWaterFieldReference } from './waterFieldReference';

/** Still water, no SWE frame, no flow: only what a test puts in moves. */
function stillInput(size: number, extra: Partial<WaterFieldStepInput> = {}): WaterFieldStepInput {
  return {
    size,
    cellSize: 0.125,
    originCellX: 0,
    originCellZ: 0,
    shiftX: 0,
    shiftZ: 0,
    dt: 1 / 30,
    step: 7,
    swe: null,
    flowX: 0,
    flowZ: 0,
    impulses: new Float32Array(MAX_FIELD_IMPULSES * 4),
    impulseCount: 0,
    ...extra,
  };
}

const state = (size: number) => new Float32Array(size * size * FIELD_TEXEL_STRIDE);
const at = (s: Float32Array, size: number, i: number, j: number, c: number) => s[(j * size + i) * 4 + c];

/** A packed sweFlowMap (half bits): every texel (u, w, depth, div), or dry where `dry(x, z)`. */
function flowBits(width: number, height: number, u: number, w: number, dry: (x: number, z: number) => boolean = () => false) {
  const bits = new Uint16Array(width * height * 4);
  for (let z = 0; z < height; z += 1) {
    for (let x = 0; x < width; x += 1) {
      const o = (z * width + x) * 4;
      const isDry = dry(x, z);
      bits[o] = toHalfBits(isDry ? 0 : u);
      bits[o + 1] = toHalfBits(isDry ? 0 : w);
      bits[o + 2] = toHalfBits(isDry ? 0 : 0.8);
      bits[o + 3] = toHalfBits(0);
    }
  }
  return bits;
}

describe('waterFieldBudget (A.4)', () => {
  it('is off on Low, on either backend', () => {
    expect(waterFieldBudget('low', true)).toEqual(WATER_FIELD_OFF);
    expect(waterFieldBudget('low', false).enabled).toBe(false);
  });

  it('is 256² by fragment ping-pong on Medium and on every WebGL2 preset', () => {
    for (const quality of ['medium', 'high', 'ultra'] as const) {
      expect(waterFieldBudget(quality, false)).toEqual({ enabled: true, size: 256, cellSize: 0.125, driver: 'fragment' });
    }
    expect(waterFieldBudget('medium', true)).toEqual({ enabled: true, size: 256, cellSize: 0.125, driver: 'compute' });
  });

  it('is 512² by compute on High / Ultra with native WebGPU, over the same 32 m window', () => {
    for (const quality of ['high', 'ultra'] as const) {
      const budget = waterFieldBudget(quality, true);
      expect(budget).toEqual({ enabled: true, size: 512, cellSize: 0.0625, driver: 'compute' });
      expect(budget.size * budget.cellSize).toBe(32);
    }
  });

  it('sizes the spray field from the budget, and none without a field', () => {
    expect(fieldSprayCapacity(WATER_FIELD_OFF)).toBe(0);
    expect(fieldSprayRate(WATER_FIELD_OFF)).toBe(0);
    const medium = waterFieldBudget('medium', false);
    const high = waterFieldBudget('high', true);
    expect(fieldSprayRate(medium)).toBe(WATER_FIELD.SPRAY_CANDIDATES_PER_S);
    expect(fieldSprayRate(high)).toBe(2 * WATER_FIELD.SPRAY_CANDIDATES_PER_S);
    // Enough slots that a candidate is not overwritten before the longest puff (1.5 s) dies.
    expect(fieldSprayCapacity(high) / fieldSprayRate(high)).toBeGreaterThan(1.5);
  });
});

describe('advanceWaterFieldWindow', () => {
  const budget = { size: 256, cellSize: 0.125 };

  it('centres the window LEAD of its span ahead of the camera', () => {
    const step = advanceWaterFieldWindow(null, 10, 20, 0, -1, budget)!;
    const span = budget.size * budget.cellSize;
    const centreX = step.window.originX + span / 2;
    const centreZ = step.window.originZ + span / 2;
    expect(centreX).toBeCloseTo(10, 0);
    expect(centreZ).toBeCloseTo(20 - span * WATER_FIELD.LEAD, 0);
  });

  it('does not lead for a vertical view', () => {
    const step = advanceWaterFieldWindow(null, 0, 0, 0, 0, budget)!;
    expect(step.window.originX + 16).toBeCloseTo(0, 0);
    expect(step.window.originZ + 16).toBeCloseTo(0, 0);
  });

  it('moves by whole cells and reports the shift the content takes', () => {
    const first = advanceWaterFieldWindow(null, 0, 0, 0, -1, budget)!;
    const still = advanceWaterFieldWindow(first.window, 0.05, 0, 0, -1, budget)!;
    expect(still.window).toBe(first.window);
    expect([still.shiftX, still.shiftZ]).toEqual([0, 0]);
    // Half a metre is 4 cells; the sub-cell remainder is kept as hysteresis, so the window moves 3–4.
    const moved = advanceWaterFieldWindow(first.window, 0, -0.5, 0, -1, budget)!;
    const cells = first.window.cellZ - moved.window.cellZ;
    expect(cells).toBeGreaterThanOrEqual(3);
    expect(cells).toBeLessThanOrEqual(4);
    expect(moved.shiftZ).toBe(cells);
    expect(moved.shiftX).toBe(0);
  });
});

describe('WaterFieldImpulseQueue', () => {
  it('drops impulses that are not finite or have no radius', () => {
    const q = new WaterFieldImpulseQueue();
    q.push(Number.NaN, 0, 1, -0.01);
    q.push(0, 0, 0, -0.01);
    q.push(0, 0, 1, Number.POSITIVE_INFINITY);
    expect(q.pending).toBe(0);
  });

  it('packs at most MAX_FIELD_IMPULSES, oldest first, as (x, z, 1/r², amplitude)', () => {
    const q = new WaterFieldImpulseQueue();
    for (let i = 0; i < MAX_FIELD_IMPULSES + 5; i += 1) q.push(i, -i, 0.5, -0.01);
    expect(q.pack()).toBe(MAX_FIELD_IMPULSES);
    expect(Array.from(q.packed.subarray(0, 4))).toEqual([0, -0, 4, Math.fround(-0.01)]);
    expect(q.pending).toBe(5);
    expect(q.pack()).toBe(5);
    expect(q.packed[0]).toBe(MAX_FIELD_IMPULSES);
  });

  it('keeps the newest four steps’ worth when nobody drains it', () => {
    const q = new WaterFieldImpulseQueue();
    for (let i = 0; i < MAX_FIELD_IMPULSES * 10; i += 1) q.push(i, 0, 1, -0.01);
    expect(q.pending).toBe(MAX_FIELD_IMPULSES * 4);
    q.pack();
    expect(q.packed[0]).toBe(MAX_FIELD_IMPULSES * 6);
    q.clear();
    expect(q.pending).toBe(0);
  });
});

describe('half floats (the field texture’s storage)', () => {
  it('round-trips exact halves and rounds to nearest even', () => {
    for (const v of [0, 1, -2, 0.5, 65504, -(2 ** -14)]) expect(fromHalfBits(toHalfBits(v))).toBe(v);
    // 1 + 2^-11 is halfway between 1 and 1 + 2^-10: ties go to the even mantissa (1).
    expect(f16round(1 + 2 ** -11)).toBe(1);
    expect(f16round(1 + 3 * 2 ** -11)).toBe(1 + 2 ** -9);
    const bits = new Uint16Array([toHalfBits(0.25), toHalfBits(-3)]);
    expect(Array.from(decodeHalfFloats(bits))).toEqual([0.25, -3]);
  });
});

describe('stepWaterFieldReference', () => {
  it('is a pure function of its inputs', () => {
    const size = 24;
    const prev = state(size);
    prev[(12 * size + 12) * 4] = 0.05;
    const input = stillInput(size, { flowX: 0.6, flowZ: -2.4, step: 99 });
    const a = state(size);
    const b = state(size);
    stepWaterFieldReference(prev, a, input);
    stepWaterFieldReference(prev, b, input);
    expect(Array.from(a)).toEqual(Array.from(b));
  });

  it('dents still water where an impulse lands, and nowhere far from it', () => {
    const size = 32;
    const impulses = new Float32Array(MAX_FIELD_IMPULSES * 4);
    // Texel (16, 16) is centred at 16 · 0.125 = 2 m.
    impulses.set([2, 2, 1 / (0.3 * 0.3), -0.02]);
    const next = state(size);
    stepWaterFieldReference(state(size), next, stillInput(size, { impulses, impulseCount: 1 }));
    expect(at(next, size, 16, 16, 0)).toBeCloseTo(-0.02, 3);
    expect(at(next, size, 2, 2, 0)).toBe(0);
  });

  it('decays foam by exp(−dt / FOAM_LIFE) where nothing makes more', () => {
    const size = 16;
    const prev = state(size);
    for (let t = 0; t < size * size; t += 1) prev[t * 4 + 2] = 0.5;
    const next = state(size);
    const dt = 1 / 30;
    stepWaterFieldReference(prev, next, stillInput(size, { dt }));
    const expected = 0.5 * Math.exp(-dt / WATER_FIELD.FOAM_LIFE);
    expect(Math.abs(at(next, size, 8, 8, 2) - expected)).toBeLessThan(1e-3);
  });

  it('carries the content with the window: a shift of −1 cell moves a bump one texel down', () => {
    const size = 24;
    const prev = state(size);
    prev[(10 * size + 10) * 4] = 0.05;
    prev[(10 * size + 10) * 4 + 1] = 0.05;
    const next = state(size);
    stepWaterFieldReference(prev, next, stillInput(size, { shiftX: -1 }));
    let best = { i: -1, h: -Infinity };
    for (let i = 0; i < size; i += 1) if (at(next, size, i, 10, 0) > best.h) best = { i, h: at(next, size, i, 10, 0) };
    expect(best.i).toBe(9);
  });

  it('holds a dry SWE cell (a rock) at zero, and writes half-rounded state elsewhere', () => {
    const size = 32;
    const width = 12;
    const height = 12;
    const bits = flowBits(width, height, 0.5, -2, (x, z) => x === 6 && z === 6);
    const forcing: WaterFieldForcing = { data: decodeHalfFloats(bits), width, height, originX: 0, originZ: 0, cellSize: 0.5 };
    let prev = state(size);
    let next = state(size);
    for (let step = 0; step < 20; step += 1) {
      stepWaterFieldReference(prev, next, stillInput(size, { swe: forcing, step, flowX: 0.5, flowZ: -2 }));
      [prev, next] = [next, prev];
    }
    // SWE cell (6, 6) is centred at 3 m: field texel 24 (3 / 0.125).
    for (let c = 0; c < 4; c += 1) expect(at(prev, size, 24, 24, c)).toBe(0);
    let moving = 0;
    for (let t = 0; t < size * size; t += 1) {
      for (let c = 0; c < 4; c += 1) expect(prev[t * 4 + c]).toBe(f16round(prev[t * 4 + c]));
      if (prev[t * 4] !== 0) moving += 1;
    }
    // A 2 m/s current chops the water it carries.
    expect(moving).toBeGreaterThan(size * size * 0.5);
  });
});

describe('SWE flow on the CPU (the upload source, never a readback)', () => {
  it('averages the wet texels, and falls back to the authored downstream when all are dry', () => {
    const wet = flowBits(4, 4, 1, -3, (x) => x === 0);
    expect(meanSweFlow(wet, 16, 1)).toEqual({ x: 1, z: -3 });
    const dry = flowBits(4, 4, 1, -3, () => true);
    expect(meanSweFlow(dry, 16, 1)).toEqual({ x: DEFAULT_FIELD_FLOW.x, z: DEFAULT_FIELD_FLOW.z });
  });

  it('samples bilinearly inside the window, null outside it and on a dry cell', () => {
    const grid = { width: 4, height: 4, originX: 10, originZ: 20, cellSize: 1 };
    const bits = flowBits(4, 4, 2, -1, (x, z) => x === 3 && z === 3);
    expect(sampleSweFlowBits(bits, grid, 11.5, 21.5)).toEqual({ x: 2, z: -1 });
    expect(sampleSweFlowBits(bits, grid, 9, 21)).toBeNull();
    expect(sampleSweFlowBits(bits, grid, 13, 23)).toBeNull();
  });
});
