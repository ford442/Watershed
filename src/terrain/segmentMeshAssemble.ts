/**
 * segmentMeshAssemble — all of a segment's meshes in one call, and the transfer
 * list for posting them. Split out of segmentMeshBuild.ts as a pure move (the
 * wall shell lives in segmentMeshWall.ts, which segmentMeshBuild cannot import
 * without a cycle).
 */
import {
  bedFromHull,
  buildCanyonBuffers,
  buildWaterBuffers,
  collisionFromHull,
  hullTile,
  type GeometryBuildContext,
  type SegmentMeshBuffers,
} from './segmentMeshBuild';
import { buildWallShellBuffers } from './segmentMeshWall';

/** Build all four meshes of a segment and its bed grid; the hull tile is built once for both. */
export function buildSegmentMeshBuffers(ctx: GeometryBuildContext): SegmentMeshBuffers {
  const hull = hullTile(ctx);
  return {
    canyon: buildCanyonBuffers(ctx),
    collision: hull ? collisionFromHull(ctx, hull) : null,
    wallShell: buildWallShellBuffers(ctx),
    water: buildWaterBuffers(ctx),
    bed: hull ? bedFromHull(ctx, hull) : null,
  };
}

/** Every array buffer in `meshes` (bed included), once, for postMessage's transfer list. */
export function segmentMeshTransferables(meshes: SegmentMeshBuffers): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>();
  for (const mesh of [meshes.canyon, meshes.collision, meshes.wallShell, meshes.water]) {
    if (!mesh) continue;
    for (const { array } of Object.values(mesh.attributes)) out.add(array.buffer as ArrayBuffer);
    if (mesh.index) out.add(mesh.index.buffer as ArrayBuffer);
  }
  if (meshes.bed) {
    out.add(meshes.bed.h.buffer as ArrayBuffer);
    out.add(meshes.bed.rows.buffer as ArrayBuffer);
  }
  return [...out];
}
