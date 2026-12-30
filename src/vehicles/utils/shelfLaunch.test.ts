/**
 * Unit tests for the launch-shelf helper.
 */

import {
  isInsideShelfTrigger,
  getShelfDownstreamSpeed,
  computeShelfLaunchImpulse,
  tryFireShelfLaunch,
} from './shelfLaunch';
import type { ShelfTrigger } from '../../systems/map/shelfTrigger';
import { VEHICLE_TUNING } from '../../constants/vehicleTuning';

const box: ShelfTrigger = {
  center: { x: 0, y: 0, z: 0 },
  xAxis: { x: 1, y: 0, z: 0 },
  yAxis: { x: 0, y: 1, z: 0 },
  zAxis: { x: 0, y: 0, z: 1 },
  halfWidth: 10,
  halfHeight: 10,
  halfLength: 10,
  downstream: { x: 0, y: 0, z: -1 },
};

describe('shelfLaunch', () => {
  describe('isInsideShelfTrigger', () => {
    const trigger: ShelfTrigger = {
      center: { x: 0, y: 0, z: 0 },
      xAxis: { x: 1, y: 0, z: 0 },
      yAxis: { x: 0, y: 1, z: 0 },
      zAxis: { x: 0, y: 0, z: 1 },
      halfWidth: 2,
      halfHeight: 2,
      halfLength: 2,
      downstream: { x: 0, y: 0, z: -1 },
    };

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
    it('returns the positive projection onto the downstream direction', () => {
      // Downstream direction is horizontal and roughly -Z.
      const speed = getShelfDownstreamSpeed({ x: 0, y: 10, z: -20 });
      expect(speed).toBeGreaterThan(0);
    });

    it('returns zero for upstream velocity', () => {
      const speed = getShelfDownstreamSpeed({ x: 0, y: 0, z: 20 });
      expect(speed).toBe(0);
    });

    it('returns zero for invalid velocity', () => {
      expect(getShelfDownstreamSpeed(null as any)).toBe(0);
      expect(getShelfDownstreamSpeed({ x: NaN, y: 0, z: 0 })).toBe(0);
    });
  });

  describe('computeShelfLaunchImpulse', () => {
    it('produces a forward+up impulse scaled by vehicle multiplier', () => {
      const result = computeShelfLaunchImpulse(1.0);
      expect(result.impulse.z).toBeLessThan(0);
      expect(result.impulse.y).toBeGreaterThan(0);
      expect(result.impulse.x).toBeCloseTo(0, 5);

      const scaled = computeShelfLaunchImpulse(0.5);
      expect(scaled.impulse.y).toBeCloseTo(result.impulse.y * 0.5, 5);
      expect(Math.abs(scaled.impulse.z)).toBeCloseTo(Math.abs(result.impulse.z) * 0.5, 5);
    });
  });

  describe('tryFireShelfLaunch', () => {
    const args = (velocity = { x: 0, y: 0, z: -20 }, position = { x: 0, y: 0, z: 0 }) => ({
      position,
      velocity,
      trigger: box as ShelfTrigger | null,
      firedRef: { current: false },
      speedThreshold: VEHICLE_TUNING.shelfLaunch.speedThreshold,
      vehicleScale: 1,
    });

    it('does nothing on a segment with no shelf', () => {
      const a = { ...args(), trigger: null };
      expect(tryFireShelfLaunch(a)).toBeNull();
      expect(a.firedRef.current).toBe(false);
    });

    it('fires only when speed is above threshold', () => {
      const a = args({ x: 0, y: 0, z: -2 });
      expect(tryFireShelfLaunch(a)).toBeNull();
      expect(a.firedRef.current).toBe(false);
    });

    it('fires only when inside the trigger box', () => {
      const a = args(undefined, { x: 100, y: 0, z: 0 });
      expect(tryFireShelfLaunch(a)).toBeNull();
      expect(a.firedRef.current).toBe(false);
    });

    it('fires once, and pushes along the shelf downstream', () => {
      const trigger = { ...box, downstream: { x: -1, y: 0, z: 0 } };
      const a = { ...args({ x: -20, y: 0, z: 0 }), trigger };
      const fired = tryFireShelfLaunch(a);
      expect(fired?.impulse.x).toBeLessThan(0);
      expect(fired?.impulse.z).toBeCloseTo(0, 6);
      expect(a.firedRef.current).toBe(true);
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
