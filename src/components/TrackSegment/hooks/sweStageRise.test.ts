import { DataUtils } from 'three';
import { describe, expect, it } from 'vitest';
import { smoothStageRise, stageAboveMean } from './sweStageRise';

const half = (values: number[]) => Uint16Array.from(values, (v) => DataUtils.toHalfFloat(v));

describe('stageAboveMean', () => {
  it('is the wet cells\' mean depth above the mean depth, ignoring dry bank cells', () => {
    // Two dry cells would drag a plain mean below the river.
    expect(stageAboveMean(half([0, 0, 1.5, 1.7]), 1)).toBeCloseTo(0.6, 2);
  });

  it('is 0 for an empty, dry or below-mean field', () => {
    expect(stageAboveMean(new Uint16Array(0), 1)).toBe(0);
    expect(stageAboveMean(half([0, 0.01, 0]), 1)).toBe(0);
    expect(stageAboveMean(half([0.6, 0.7]), 1)).toBe(0);
  });

  it('sub-samples a large grid', () => {
    const big = half(Array.from({ length: 50_000 }, () => 2));
    expect(stageAboveMean(big, 1, 100)).toBeCloseTo(1, 2);
  });
});

describe('smoothStageRise', () => {
  it('wets fast and dries slowly', () => {
    const wetting = smoothStageRise(0, 2, 1);
    const drying = 2 - smoothStageRise(2, 0, 1);
    expect(wetting).toBeGreaterThan(1);
    expect(drying).toBeLessThan(0.2);
  });

  it('holds still with no time step', () => {
    expect(smoothStageRise(0.5, 3, 0)).toBe(0.5);
  });
});
