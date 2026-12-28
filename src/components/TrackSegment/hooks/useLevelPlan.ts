/**
 * useLevelPlan — a mounted segment's physics plan, published for the run's level world (#657 C):
 * the sim worker's when the tile came from there, else built here from the same inputs. When the
 * river has worked the floor (#487 E) the eroded hull goes out with it; the world swaps the floor
 * between two steps.
 */
import { useLayoutEffect, useMemo } from 'react';
import { publishLevelFloor, publishLevelPlan, withdrawLevelPlan } from '../../../physics/levelWorld/levelPlans';
import { buildSegmentPhysicsPlan } from '../../../physics/levelWorld/planBuilder';
import { hullFloor, readPlan, type LevelPhysicsPlan } from '../../../physics/levelWorld/planFormat';
import type { GeometryBuildContext, SegmentMeshBuffers } from '../../../terrain/segmentMeshBuild';
import { isSpareSlot } from '../spareSlot';

export function useLevelPlan(args: {
  ctx: GeometryBuildContext | null;
  /** The meshes as built (null while the worker is still at it). */
  built: SegmentMeshBuffers | null;
  /** The meshes as the river has left them; `built` itself while nothing is eroded. */
  meshes: SegmentMeshBuffers | null;
  placements: ArrayBuffer | null;
  workerPlan: ArrayBuffer | null;
}): LevelPhysicsPlan | null {
  const { ctx, built, meshes, placements, workerPlan } = args;
  const plan = useMemo(() => {
    if (!ctx?.physics || !built || isSpareSlot(ctx.segmentId)) return null;
    return readPlan(workerPlan ?? buildSegmentPhysicsPlan(ctx, ctx.physics, built.collision, placements));
  }, [ctx, built, placements, workerPlan]);

  useLayoutEffect(() => {
    if (!plan) return undefined;
    publishLevelPlan(plan);
    return () => withdrawLevelPlan(plan);
  }, [plan]);

  const eroded = meshes !== built ? (meshes?.collision ?? null) : null;
  useLayoutEffect(() => {
    if (plan) publishLevelFloor(plan.segmentId, hullFloor(eroded));
  }, [plan, eroded]);

  return plan;
}
