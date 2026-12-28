import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ frames: [] as number[], plans: [] as number[], beds: [] as number[], erosion: [] as number[] }));
vi.mock('../../systems/map/segmentFrames', () => ({ getSegmentFrames: () => state.frames.map((index) => ({ index })) }));
vi.mock('../../physics/levelWorld/levelPlans', () => ({ publishedPlans: () => new Map(state.plans.map((id) => [id, {}])) }));
vi.mock('../../systems/water/bathymetrySampler', () => ({
  getRegisteredBathymetryCount: () => state.beds.length,
  getRegisteredBathymetrySource: (id: number) => (state.beds.includes(id) ? {} : undefined),
}));
vi.mock('../../systems/water/erosionField', () => ({ getSegmentErosion: (id: number) => (state.erosion.includes(id) ? {} : undefined) }));

import { isTreadmillSettled } from './treadmillSettled';

describe('isTreadmillSettled', () => {
  beforeEach(() => Object.assign(state, { frames: [3, 4, 5], plans: [3, 4, 5], beds: [3, 4, 5], erosion: [3, 4, 5] }));

  it('is true once every segment has its colliders, its bed and its erosion plane', () => {
    expect(isTreadmillSettled()).toBe(true);
  });

  it.each(['plans', 'beds', 'erosion'] as const)('is false while an appended segment has no %s', (part) => {
    state[part] = [3, 4];
    expect(isTreadmillSettled()).toBe(false);
  });

  it('is false while a retired segment is still standing, and before there is a treadmill', () => {
    state.plans = [2, 3, 4, 5];
    expect(isTreadmillSettled()).toBe(false);
    Object.assign(state, { frames: [], plans: [], beds: [], erosion: [] });
    expect(isTreadmillSettled()).toBe(false);
  });
});
