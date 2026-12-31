/** splashSpawnMath — the splash VFX gates and counts as tables (#535 D). */
import {
  CRUISE_BASE_COUNT,
  CRUISE_MAX_COUNT,
  cruiseSplashCount,
  detectWaterContactEdge,
  entryExitSplashCount,
  isFoamEligible,
  mistSpawnCount,
  raftSubmergedRatio,
} from './splashSpawnMath';

describe('detectWaterContactEdge', () => {
  it.each([
    [false, false, 'none'],
    [false, true, 'entry'],
    [true, false, 'exit'],
    [true, true, 'none'],
  ] as const)('was %s, is %s → %s', (was, is, edge) => {
    expect(detectWaterContactEdge(was, is)).toBe(edge);
  });
});

describe('cruiseSplashCount', () => {
  it.each([
    // speed, maxVelocity, flow, density, count
    [0.5, 10, 1, 1, 0], // below CRUISE_MIN_SPEED
    [1.0, 10, 1, 1, 0], // at it (strict >)
    [10, 10, 1, 1, CRUISE_MAX_COUNT], // full speed, full flow
    [40, 10, 1, 1, CRUISE_MAX_COUNT], // t clamps at 1
    [10, 10, 0, 1, Math.floor(CRUISE_MAX_COUNT * 0.5)], // still water halves it
    [10, 10, 1, 0.5, Math.floor(CRUISE_MAX_COUNT * 0.5)], // LOD density scales it
    [1.0000001, 10, 1, 1, CRUISE_BASE_COUNT], // just over the gate: the base count
  ])('speed %f / max %f, flow %f, density %f → %i', (speed, max, flow, density, count) => {
    expect(cruiseSplashCount(speed, max, flow, density)).toBe(count);
  });

  it('survives maxVelocity at the minimum speed (no divide by zero)', () => {
    expect(cruiseSplashCount(2, 1, 1, 1)).toBe(CRUISE_MAX_COUNT);
  });
});

describe('mistSpawnCount', () => {
  it.each([
    // isRaft, submerged, speed, flow, density, count
    [false, 1, 10, 1, 1, 0], // runner: never
    [true, 0.5, 10, 1, 1, 0], // not deep enough
    [true, 1, 2, 1, 1, 0], // too slow (strict >)
    [true, 1, 7, 1, 1, 2], // opacity 1 → 2 per unit flow
    [true, 1, 4.5, 2, 1, 2], // opacity 0.5, flow 2
    [true, 1, 7, 1, 0.4, 0], // floor(0.8)
  ])('raft %s, submerged %f, speed %f, flow %f, density %f → %i', (raft, sub, speed, flow, density, count) => {
    expect(mistSpawnCount(raft, sub, speed, flow, density)).toBe(count);
  });
});

describe('isFoamEligible', () => {
  it.each([
    [true, 2.5, true],
    [true, 2, false], // at the foam speed (strict >)
    [false, 9, false],
  ])('in water %s, speed %f → %s', (inWater, speed, foams) => {
    expect(isFoamEligible(inWater, speed)).toBe(foams);
  });
});

describe('raftSubmergedRatio', () => {
  it.each([
    [0.5, 0.5, 1], // centred on the surface: (0.15 / 0.3) + 0.5
    [0.8, 0.5, 0], // a hull height above: clamps at 0
    [-1, 0.5, 1], // deep: clamps at 1
    [0.65, 0.5, 0.5],
  ])('body y %f, water %f → %f', (y, water, ratio) => {
    expect(raftSubmergedRatio(y, water)).toBeCloseTo(ratio, 12);
  });
});

describe('entryExitSplashCount', () => {
  it.each([
    [0, 1, 10],
    [1, 1, 25],
    [1, 0.5, 12],
    [0, 0, 1], // never below one particle
  ])('intensity %f, density %f → %i', (intensity, density, count) => {
    expect(entryExitSplashCount(intensity, density)).toBe(count);
  });
});
