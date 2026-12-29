/**
 * respawnPoint.ts — where a wiped-out body is put back (page and headless alike).
 *
 * A segment's spawn point is its path's first point, and the bed is not always below that: a folded
 * tube's floor lies above its path. A body put on the bare path point there starts *under* the
 * floor and slides down the outside of the river. So the point is lifted to stand on the bed.
 */
import { clamp } from '../../math/scalar';
import type { SpawnPoint } from '../GameState';
import { getRegisteredBathymetrySource } from '../water/bathymetrySampler';

/** Body centre above the bed: the runner's capsule (0.9 m to its foot) and a little air. */
export const RESPAWN_CLEARANCE = 1;

/** The bed's world height at the point, over the segment and the one it joins; −∞ where neither is mounted. */
function bedHeight(segmentIndex: number, { x, z }: SpawnPoint): number {
  let best = Number.NEGATIVE_INFINITY;
  for (const id of [segmentIndex - 1, segmentIndex]) {
    const source = getRegisteredBathymetrySource(id);
    if (!source) continue;
    // The point is on the seam: rounding puts it a hair outside either segment.
    const zIn = clamp(z, source.minZ, source.maxZ);
    const path = source.samplePathY(x, zIn);
    const floor = source.sampleFloorHeight(x, zIn);
    if (path !== null && floor !== null) best = Math.max(best, path + floor);
  }
  return best;
}

/** The respawn point of `segmentIndex`, clear of the floor; undefined when the treadmill published none. */
export function respawnPoint(points: Readonly<Record<number, SpawnPoint>>, segmentIndex: number): SpawnPoint | undefined {
  const spawn = points[segmentIndex];
  if (!spawn) return undefined;
  return { x: spawn.x, y: Math.max(spawn.y, bedHeight(segmentIndex, spawn) + RESPAWN_CLEARANCE), z: spawn.z };
}

/** The part of a rigid body a placement writes. */
interface Placeable {
  setTranslation(at: SpawnPoint, wake: boolean): void;
  setLinvel(velocity: SpawnPoint, wake: boolean): void;
  setAngvel(velocity: SpawnPoint, wake: boolean): void;
}

/**
 * Put `body` still at the start of `segmentIndex` (a lesson's rewind, systems/lessons). Unlike a
 * respawn nothing else is touched: the run's clock, splits and ghost carry on.
 */
export function standAtSegmentStart(
  body: Placeable,
  points: Readonly<Record<number, SpawnPoint>>,
  segmentIndex: number,
): void {
  const target = respawnPoint(points, segmentIndex);
  if (!target) return;
  const still = { x: 0, y: 0, z: 0 };
  body.setTranslation(target, true);
  body.setLinvel(still, true);
  body.setAngvel(still, true);
}
