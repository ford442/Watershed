/**
 * waterForceAuthority.test.ts — two water-force paths, one owner per tick (#467).
 */

import { describe, expect, it } from 'vitest';
import { calculateWaterForceFallback } from '../systems/water/waterForceFallback';
import { WATER_FORCE_FIXTURES } from './__tests__/waterForceFixtures';
import { waterImpulseScale } from '../systems/water/waterForceBridge';
import {
  resolveWaterForceOwner,
  WATER_FORCE_IMPULSE_SCALE,
  type WaterForceOwner,
} from './waterForceAuthority';

describe('resolveWaterForceOwner — the two-way choice', () => {
  const cases: Array<{ simWorkerForces: boolean; expected: WaterForceOwner }> = [
    { simWorkerForces: true, expected: 'sim-worker' },
    { simWorkerForces: false, expected: 'ts-mirror' },
  ];
  for (const { simWorkerForces, expected } of cases) {
    it(`simWorkerForces=${simWorkerForces} → ${expected}`, () => {
      expect(resolveWaterForceOwner({ simWorkerForces })).toBe(expected);
    });
  }

  it('has exactly two owners', () => {
    const owners = new Set([true, false].map((simWorkerForces) => resolveWaterForceOwner({ simWorkerForces })));
    expect([...owners].sort()).toEqual(['sim-worker', 'ts-mirror']);
  });
});

describe('waterImpulseScale', () => {
  it('gives the raft one impulse scale on every path: its body / model mass ratio', () => {
    expect(WATER_FORCE_IMPULSE_SCALE).toBe(0.001);
    expect(waterImpulseScale(true, 'raft')).toBeCloseTo((2.568 / 150) * (20 / 9.80665), 6);
    expect(waterImpulseScale(true, 'runner')).toBe(WATER_FORCE_IMPULSE_SCALE);
    expect(waterImpulseScale(false, 'raft')).toBe(WATER_FORCE_IMPULSE_SCALE);
  });
});

describe('SWE velocity into calculateWaterForceFallback', () => {
  const fixture = WATER_FORCE_FIXTURES[0];
  const plusXSample = {
    ...fixture.sample,
    velocity: { x: 0, y: 0, z: 0 },
    flowDirection: { x: 1, z: 0 },
  };
  const downstreamSample = {
    ...plusXSample,
    flowDirection: { x: 0, z: -1 },
  };

  it('a body in a SWE cell with u>0, w=0 receives force along +X, not (0, −1)', () => {
    const plusX = calculateWaterForceFallback(plusXSample, fixture.config);
    const downstream = calculateWaterForceFallback(downstreamSample, fixture.config);
    expect(plusX.submergedRatio).toBeGreaterThan(0);
    expect(plusX.forceX).toBeGreaterThan(0);
    expect(Math.abs(plusX.forceX)).toBeGreaterThan(Math.abs(plusX.forceZ));
    expect(plusX.forceX).not.toBeCloseTo(downstream.forceX, 2);
    expect(downstream.forceZ).toBeLessThan(0);
  });
});
