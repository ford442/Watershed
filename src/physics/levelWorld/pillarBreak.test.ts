import { buildPillarFragments, MAX_LIVE_PILLAR_FRAGMENTS, pillarFragmentCount } from './pillarBreak';

const ARGS = {
  center: { x: 1, y: 2, z: 3 },
  columnScale: { x: 2, y: 3, z: 2 },
  impactDir: { x: 0, y: 0, z: -1 },
  seed: 22,
  count: 8,
};

describe('pillarBreak', () => {
  it('throws the asked number of fragments, each with a size and an impulse', () => {
    const fragments = buildPillarFragments(ARGS);
    expect(fragments).toHaveLength(8);
    for (const { impulse, scale } of fragments) {
      expect(Math.hypot(impulse.x, impulse.y, impulse.z)).toBeGreaterThan(0);
      expect(Math.min(scale.x, scale.y, scale.z)).toBeGreaterThan(0);
    }
  });

  it('is a function of its seed', () => {
    expect(buildPillarFragments(ARGS)).toEqual(buildPillarFragments(ARGS));
    expect(buildPillarFragments({ ...ARGS, seed: 23 })).not.toEqual(buildPillarFragments(ARGS));
  });

  it('counts 6–10 fragments a pillar, well inside the pool', () => {
    for (let i = 0; i < 50; i += 1) {
      const n = pillarFragmentCount(i, i % 4);
      expect(n).toBeGreaterThanOrEqual(6);
      expect(n).toBeLessThanOrEqual(10);
      expect(n).toBeLessThan(MAX_LIVE_PILLAR_FRAGMENTS);
    }
  });
});
