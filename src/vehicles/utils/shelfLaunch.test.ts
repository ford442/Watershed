/**
 * Unit tests for the launch-shelf test and impulse. Where a shelf's box sits is
 * systems/map/launchShelf.ts (launchShelf.test.ts).
 */

import {
  isInsideShelfTrigger,
  getShelfDownstreamSpeed,
  computeShelfLaunchImpulse,
  tryFireShelfLaunch,
} from './shelfLaunch';
import { VEHICLE_TUNING } from '../../constants/vehicleTuning';
import type { ShelfTrigger, Vec3 } from '../../systems/map/launchShelf';

const boxAt = (half: number): ShelfTrigger => ({
  center: { x: 0, y: 0, z: 0 },
  xAxis: { x: 1, y: 0, z: 0 },
  yAxis: { x: 0, y: 1, z: 0 },
  zAxis: { x: 0, y: 0, z: 1 },
  halfWidth: half,
  halfHeight: half,
  halfLength: half,
  downstream: { x: 0, y: 0, z: -1 },
});

describe('shelfLaunch', () => {
  describe('isInsideShelfTrigger', () => {
    const trigger = boxAt(2);

    it('returns true for a point at the center', () => {
      expect(isInsideShelfTrigger({ x: 0, y: 0, z: 0 }, trigger)).toBe(true);
    });

    it('returns true for a point inside the box', () => {
      expect(isInsideShelfTrigger({ x: 1, y: 1, z: 1 }, trigger)).toBe(true);
    });

    it('returns false for a point outside the box', () => {
      expect(isInsideShelfTrigger({ x: 5, y: 0, z: 0 }, trigger)).toBe(false);
      expect(isInsideShelfTrigger({ x: 0, y: 5, z: 0 }, trigger)).toBe(false);
      expect(isInsideShelfTrigger({ x: 0, y: 0, z: 5 }, trigger)).toBe(false);
    });

    it('returns false for a null trigger', () => {
      expect(isInsideShelfTrigger({ x: 0, y: 0, z: 0 }, null)).toBe(false);
    });
  });

  describe('getShelfDownstreamSpeed', () => {
    const trigger = boxAt(2);

    it("returns the positive projection onto the trigger's downstream", () => {
      expect(getShelfDownstreamSpeed({ x: 0, y: 10, z: -20 }, trigger)).toBe(20);
      expect(getShelfDownstreamSpeed({ x: 20, y: 0, z: 0 }, { ...trigger, downstream: { x: 1, y: 0, z: 0 } })).toBe(20);
    });

    it('returns zero for upstream velocity', () => {
      expect(getShelfDownstreamSpeed({ x: 0, y: 0, z: 20 }, trigger)).toBe(0);
    });

    it('returns zero for invalid velocity', () => {
      expect(getShelfDownstreamSpeed(null as unknown as Vec3, trigger)).toBe(0);
      expect(getShelfDownstreamSpeed({ x: NaN, y: 0, z: 0 }, trigger)).toBe(0);
    });
  });

  describe('computeShelfLaunchImpulse', () => {
    it('produces a forward+up impulse scaled by vehicle multiplier', () => {
      const downstream = { x: 0.6, y: 0, z: -0.8 };
      const result = computeShelfLaunchImpulse(downstream, 1.0);
      const forward = VEHICLE_TUNING.shelfLaunch.forwardMagnitude;
      expect(result.impulse.x).toBeCloseTo(0.6 * forward, 5);
      expect(result.impulse.z).toBeCloseTo(-0.8 * forward, 5);
      expect(result.impulse.y).toBeCloseTo(VEHICLE_TUNING.shelfLaunch.upMagnitude, 5);

      const scaled = computeShelfLaunchImpulse(downstream, 0.5);
      expect(scaled.impulse.y).toBeCloseTo(result.impulse.y * 0.5, 5);
      expect(scaled.impulse.z).toBeCloseTo(result.impulse.z * 0.5, 5);
    });
  });

  describe('tryFireShelfLaunch', () => {
    const args = (over: Partial<Parameters<typeof tryFireShelfLaunch>[0]> = {}) => ({
      position: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: -20 },
      trigger: boxAt(10),
      firedRef: { current: false },
      speedThreshold: VEHICLE_TUNING.shelfLaunch.speedThreshold,
      vehicleScale: 1,
      ...over,
    });

    it('does nothing on a segment with no shelf', () => {
      const a = args({ trigger: null });
      expect(tryFireShelfLaunch(a)).toBeNull();
      expect(a.firedRef.current).toBe(false);
    });

    it('fires only when speed is above threshold', () => {
      const a = args({ velocity: { x: 0, y: 0, z: -2 } });
      expect(tryFireShelfLaunch(a)).toBeNull();
      expect(a.firedRef.current).toBe(false);
    });

    it('fires only when inside the trigger box', () => {
      const a = args({ position: { x: 100, y: 0, z: 0 } });
      expect(tryFireShelfLaunch(a)).toBeNull();
      expect(a.firedRef.current).toBe(false);
    });

    it('fires and sets the one-shot flag when all conditions are met', () => {
      const a = args();
      expect(tryFireShelfLaunch(a)).not.toBeNull();
      expect(a.firedRef.current).toBe(true);
    });

    it('is one-shot: second call returns null even when still inside and fast', () => {
      const a = args();
      expect(tryFireShelfLaunch(a)).not.toBeNull();
      expect(tryFireShelfLaunch(a)).toBeNull();
    });

    it('re-arms on leaving the shelf segment', () => {
      const a = args();
      expect(tryFireShelfLaunch(a)).not.toBeNull();
      tryFireShelfLaunch({ ...a, trigger: null });
      expect(a.firedRef.current).toBe(false);
    });
  });
});
