/**
 * racer.ts — the fast line (#577 C.2).
 *
 * The centreline pursuit tuned the way a player who knows the river runs it: a longer look ahead
 * (smoother lines through a bend), a higher speed to hold, a sprint that starts on any stamina and
 * runs the bar down, speed carried through drops instead of braking in the air, and authored gaps
 * jumped late, a few metres before the lip (`gapJumpLead`).
 * It ignores hazard telegraphs: the racer is the time a run can be done in, not a safe one.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import { centrelinePolicy, type CentrelineOptions } from './centreline';
import { createPilot, type Pilot, type PilotPolicy } from './pilot';
import type { HeadlessRun } from '../createHeadlessRun';

/** The racer's defaults over the centreline's (each still overridable). */
export const RACER_DEFAULTS: Readonly<CentrelineOptions> = Object.freeze({
  lookahead: 12,
  targetSpeed: 40,
  sprintOn: 0.25,
  sprintOff: 0.02,
  // Carry speed through the air where the river ahead is gentle; brake to the plain pilot's 8 m/s
  // over a drop steeper than the runner falls (where carried speed overshoots the line).
  fastAirSpeed: 16,
  fastAirSlope: 1.0,
  dropAbove: 8,
  gapJumpLead: 2.5,
});

export function racerPolicy(options: CentrelineOptions = {}): PilotPolicy {
  return centrelinePolicy({ ...RACER_DEFAULTS, ...options });
}

/** A racer over `run`. */
export function racerPilot(run: HeadlessRun, options: CentrelineOptions = {}): Pilot {
  return createPilot(run, 'racer', racerPolicy(options));
}
