/**
 * levelPlans.ts — the run's published physics plans, by segment id (#657).
 *
 * What the bathymetry registry is to the SWE bed: whoever builds a segment
 * (`useLevelPlan` in the page, `SegmentWorld` in a headless run) publishes its
 * plan here, and the eroded floor when the river has worked it. The run's
 * `LevelPhysicsWorld` reads the table inside its own sim step, so a publish
 * that lands a frame early or late moves nothing.
 */
import { defineRunState } from '../../sim/core/runScope';
import type { LevelFloor, LevelPhysicsPlan } from './planFormat';

export interface PublishedPlan {
  readonly plan: LevelPhysicsPlan;
  /** Null while the floor is as built. */
  floor: LevelFloor | null;
}

const levelPlans = defineRunState('level-plans', () => new Map<number, PublishedPlan>());

/** Publish `plan` for its segment, replacing the slot's previous one. */
export function publishLevelPlan(plan: LevelPhysicsPlan): void {
  levelPlans().set(plan.segmentId, { plan, floor: null });
}

/** The segment's floor as the river has left it; null puts the plan's own back. */
export function publishLevelFloor(segmentId: number, floor: LevelFloor | null): void {
  const entry = levelPlans().get(segmentId);
  if (entry) entry.floor = floor;
}

/** Withdraw `plan` (a no-op when another plan has taken the id since). */
export function withdrawLevelPlan(plan: LevelPhysicsPlan): void {
  const plans = levelPlans();
  if (plans.get(plan.segmentId)?.plan === plan) plans.delete(plan.segmentId);
}

export function publishedPlans(): ReadonlyMap<number, PublishedPlan> {
  return levelPlans();
}
