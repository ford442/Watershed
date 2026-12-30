/**
 * launchShelf.ts — a segment's `launchShelf`, as a trigger box in world space.
 *
 * Built from the segment's own path, so it works on any authored segment: the
 * box hangs off the shelf rock, which placement puts at path parameter
 * `0.5 + localZ / length` and `localX` along the path's lateral
 * (terrain/placement/authored.ts, `snap: false`). `buildSegmentFrame` puts the
 * result on the segment's frame; the vehicle steps read it from there
 * (vehicles/utils/shelfLaunch.ts).
 */
import type { LaunchShelfConfig } from './MapSystem.types';
import { clamp01 } from '../../math/scalar';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface ShelfTrigger {
  center: Vec3;
  xAxis: Vec3; // the path's lateral at the rock
  yAxis: Vec3; // world up
  zAxis: Vec3; // the path's tangent at the rock
  halfWidth: number;
  halfHeight: number;
  halfLength: number;
  /** Horizontal launch direction: from the rock toward where the segment ends (its landing). */
  downstream: Vec3;
}

interface PointSource {
  getPoint(t: number): Vec3;
}

/** Path parameter of the shelf rock on a segment `length` metres long. */
export function shelfRockT(config: { rockRef: { localZ: number } }, length: number): number {
  return clamp01(0.5 + config.rockRef.localZ / length);
}

function unit(x: number, y: number, z: number, fallback: Vec3): Vec3 {
  const len = Math.sqrt(x * x + y * y + z * z);
  return len < 1e-6 ? { ...fallback } : { x: x / len, y: y / len, z: z / len };
}

/** The trigger box of `config` on the segment whose path is `curve`, `length` metres long. */
export function buildShelfTrigger(curve: PointSource, length: number, config: LaunchShelfConfig): ShelfTrigger {
  const t = shelfRockT(config, length);
  const point = curve.getPoint(t);
  // three's Curve.getTangent, as placement computes it (frame.ts `pathTangent`).
  const before = curve.getPoint(Math.max(0, t - 0.0001));
  const after = curve.getPoint(Math.min(1, t + 0.0001));
  const tangent = unit(after.x - before.x, after.y - before.y, after.z - before.z, { x: 0, y: 0, z: -1 });
  const lateral = unit(-tangent.z, 0, tangent.x, { x: 1, y: 0, z: 0 });
  const end = curve.getPoint(1);
  const downstream = unit(end.x - point.x, 0, end.z - point.z, { x: 0, y: 0, z: -1 });
  const side = config.rockRef.localX;
  const along = config.triggerDownstreamOffset;
  return {
    center: {
      x: point.x + lateral.x * side + tangent.x * along,
      y: point.y + tangent.y * along + config.triggerYOffset,
      z: point.z + lateral.z * side + tangent.z * along,
    },
    xAxis: lateral,
    yAxis: { x: 0, y: 1, z: 0 },
    zAxis: tangent,
    halfWidth: config.triggerHalfWidth,
    halfHeight: config.triggerHeight * 0.5,
    halfLength: config.triggerHalfLength,
    downstream,
  };
}
