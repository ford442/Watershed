/**
 * shelfLaunch.ts — the one-shot launch off a segment's authored `launchShelf`.
 *
 * The trigger box is on the segment's frame (systems/map/launchShelf.ts builds
 * it from the segment's own path); this is the test against it and the impulse.
 * All math is plain object-based so this file is cheap to unit-test.
 */

import { VEHICLE_TUNING } from '../../constants/vehicleTuning';
import type { ShelfTrigger, Vec3 } from '../../systems/map/launchShelf';

export interface ShelfLaunchResult {
  impulse: Vec3;
  downstreamDir: Vec3;
}

const UP: Vec3 = { x: 0, y: 1, z: 0 };

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function scale(v: Vec3, s: number): Vec3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

function isFiniteVec3(v: Vec3 | null | undefined): v is Vec3 {
  if (!v) return false;
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

/**
 * Test whether a world-space point lies inside the oriented trigger box.
 */
export function isInsideShelfTrigger(pos: Vec3, trigger: ShelfTrigger | null): boolean {
  if (!trigger || !isFiniteVec3(pos)) return false;

  // Inline sub + dot: this runs every step on a segment with a shelf.
  const dx = pos.x - trigger.center.x;
  const dy = pos.y - trigger.center.y;
  const dz = pos.z - trigger.center.z;
  const { xAxis, yAxis, zAxis } = trigger;
  const lx = Math.abs(dx * xAxis.x + dy * xAxis.y + dz * xAxis.z);
  const ly = Math.abs(dx * yAxis.x + dy * yAxis.y + dz * yAxis.z);
  const lz = Math.abs(dx * zAxis.x + dy * zAxis.y + dz * zAxis.z);

  return (
    lx <= trigger.halfWidth &&
    ly <= trigger.halfHeight &&
    lz <= trigger.halfLength
  );
}

/**
 * Compute the launch impulse for a vehicle crossing the shelf trigger, along the
 * trigger's `downstream`. `vehicleScale` is the per-vehicle multiplier (runnerScale / raftScale).
 */
export function computeShelfLaunchImpulse(downstream: Vec3, vehicleScale: number): ShelfLaunchResult {
  const impulse = add(
    scale(downstream, VEHICLE_TUNING.shelfLaunch.forwardMagnitude * vehicleScale),
    scale(UP, VEHICLE_TUNING.shelfLaunch.upMagnitude * vehicleScale),
  );
  return { impulse, downstreamDir: downstream };
}

/**
 * Convenience: downstream speed along the launch direction.
 */
export function getShelfDownstreamSpeed(velocity: Vec3, trigger: ShelfTrigger): number {
  if (!isFiniteVec3(velocity)) return 0;
  return Math.max(0, dot(velocity, trigger.downstream));
}

/**
 * Check if the launch should fire this frame; `trigger` is the shelf of the
 * segment the vehicle is on (null: none, which re-arms). Mutates the fired flag.
 */
export function tryFireShelfLaunch(args: {
  position: Vec3;
  velocity: Vec3;
  trigger: ShelfTrigger | null;
  firedRef: { current: boolean };
  speedThreshold: number;
  vehicleScale: number;
}): ShelfLaunchResult | null {
  const { position, velocity, trigger, firedRef, speedThreshold, vehicleScale } = args;

  if (!trigger) {
    firedRef.current = false;
    return null;
  }

  if (firedRef.current) return null;

  const downstreamSpeed = getShelfDownstreamSpeed(velocity, trigger);
  if (downstreamSpeed < speedThreshold) return null;
  if (!isInsideShelfTrigger(position, trigger)) return null;

  firedRef.current = true;
  return computeShelfLaunchImpulse(trigger.downstream, vehicleScale);
}
