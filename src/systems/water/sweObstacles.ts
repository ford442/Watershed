/**
 * sweObstacles — solid things standing in the river that the solver should flow around (#659 B).
 *
 * The SWE bed is rasterized from the canyon floor alone, so a rock in the channel is invisible to
 * the water. Whoever stands one there registers its footprint here and `refreshBed` raises those
 * cells to dry bank: the slack water behind it, and the eddy lines, then come out of the solver.
 *
 * Empty unless registered, so a run that registers nothing has the bed it always had.
 */
import { defineRunState } from '../../sim/core/runScope';

/** A circular footprint in world XZ. */
export interface SweObstacle {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
}

/** A dry bed, a little above the still level (bathymetry's datum is 0 there). */
const OBSTACLE_BED = 0.15;

const obstacles = defineRunState('swe-obstacles', () => ({
  groups: new Map<number, readonly SweObstacle[]>(),
  revision: 0,
}));

/** Replace group `key`'s footprints (a segment's rocks); an empty list removes the group. */
export function setSweObstacles(key: number, list: readonly SweObstacle[]): void {
  const state = obstacles();
  if (list.length === 0) {
    if (state.groups.delete(key)) state.revision += 1;
    return;
  }
  state.groups.set(key, list);
  state.revision += 1;
}


/** Bumps on every change, so the bed is rasterized again. */
export function getSweObstacleRevision(): number {
  return obstacles().revision;
}

/** Raise the cells under every footprint. Cell (0, 0) is at world (originX, originZ). */
export function stampSweObstacles(
  bed: Float32Array,
  originX: number,
  originZ: number,
  cellSize: number,
  width: number,
  height: number,
): void {
  for (const list of obstacles().groups.values()) {
    for (const o of list) {
      const x0 = Math.max(0, Math.ceil((o.x - o.radius - originX) / cellSize));
      const x1 = Math.min(width - 1, Math.floor((o.x + o.radius - originX) / cellSize));
      const z0 = Math.max(0, Math.ceil((o.z - o.radius - originZ) / cellSize));
      const z1 = Math.min(height - 1, Math.floor((o.z + o.radius - originZ) / cellSize));
      for (let gz = z0; gz <= z1; gz += 1) {
        const dz = originZ + gz * cellSize - o.z;
        for (let gx = x0; gx <= x1; gx += 1) {
          const dx = originX + gx * cellSize - o.x;
          if (dx * dx + dz * dz > o.radius * o.radius) continue;
          const i = gz * width + gx;
          if (bed[i]! < OBSTACLE_BED) bed[i] = OBSTACLE_BED;
        }
      }
    }
  }
}
