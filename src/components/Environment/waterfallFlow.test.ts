import { describe, expect, it } from 'vitest';
import {
  WATERFALL_GPU_CAPACITY,
  WATERFALL_SHEET_CAPACITY,
  gpuWaterfallDensity,
  isWaterfallSheet,
  waterfallCapacity,
  waterfallDropletScale,
  waterfallTargetCounts,
} from './waterfallFlow';

/** LODManager's maxParticles per preset. */
const MAX = { low: 200, medium: 500, high: 700, ultra: 2000 } as const;

describe('waterfall sheet (#595 C B.1)', () => {
  it('is High / Ultra on native WebGPU only', () => {
    expect(isWaterfallSheet(MAX.high, true)).toBe(true);
    expect(isWaterfallSheet(MAX.ultra, true)).toBe(true);
    expect(isWaterfallSheet(MAX.medium, true)).toBe(false);
    expect(isWaterfallSheet(MAX.ultra, false)).toBe(false);
  });

  it('holds 20 000 there and 4096 everywhere else', () => {
    expect(waterfallCapacity(MAX.ultra, true)).toBe(WATERFALL_SHEET_CAPACITY);
    expect(WATERFALL_SHEET_CAPACITY).toBe(20_000);
    expect(waterfallCapacity(MAX.ultra, false)).toBe(WATERFALL_GPU_CAPACITY);
    expect(waterfallCapacity(MAX.medium, true)).toBe(WATERFALL_GPU_CAPACITY);
  });

  it('reaches the preset capacity at the densest fall, never past it', () => {
    for (const native of [false, true]) {
      for (const max of Object.values(MAX)) {
        const counts = waterfallTargetCounts(1, max, native);
        const cap = max <= 200 ? 100 : waterfallCapacity(max, native);
        expect(counts.fast).toBeLessThanOrEqual(cap);
        expect(counts.cruise).toBeLessThanOrEqual(counts.fast);
      }
    }
    // Ultra's densest fall fills the sheet; High's flies 14 400.
    expect(waterfallTargetCounts(1, MAX.ultra, true).fast).toBe(WATERFALL_SHEET_CAPACITY);
    expect(waterfallTargetCounts(1, MAX.high, true).fast).toBe(14_400);
  });

  it('keeps the WebGL2 densities as they were', () => {
    expect(gpuWaterfallDensity(MAX.low)).toBe(1);
    expect(gpuWaterfallDensity(MAX.medium)).toBe(2);
    expect(gpuWaterfallDensity(MAX.high)).toBe(3);
    expect(gpuWaterfallDensity(MAX.ultra)).toBe(4);
    expect(gpuWaterfallDensity(MAX.ultra, true)).toBeGreaterThan(4);
  });

  it('shrinks the droplets of a denser sheet so it reads as a sheet, not a white wall', () => {
    expect(waterfallDropletScale(4)).toBe(1);
    const sheet = gpuWaterfallDensity(MAX.ultra, true);
    expect(waterfallDropletScale(sheet)).toBeLessThan(1);
    // Area per droplet × droplets stays near the 4× tier's coverage.
    expect(sheet * waterfallDropletScale(sheet) ** 2).toBeCloseTo(3, 5);
  });
});
