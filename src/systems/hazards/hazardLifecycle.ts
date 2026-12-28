/**
 * hazardLifecycle — one hazard's `dormant → armed → telegraph → active → spent`
 * as a pure step function (#522 A).
 *
 * No world access: the sim system (hazardSimSystem.ts) samples what a hazard
 * reads — whether it is live at the launch hour, the player's horizontal
 * distance to its anchor, the SWE stage there — and hands it in. So the
 * lifecycle is the same code in a real frame, a replay and a unit test.
 *
 * At most one thing happens per step: a phase change, or the player being
 * reached by an active hazard (once per activation). A hazard enters `active`
 * on one step and can reach the player from the next.
 */
import {
  HAZARD_DEFAULT_RELEASE_RAMP_SECONDS,
  HAZARD_DEFAULT_ACTIVE_SECONDS,
  HAZARD_DEFAULT_ARM_DISTANCE,
  HAZARD_DEFAULT_MELT_ABOVE,
  HAZARD_DEFAULT_MELT_GAIN,
  HAZARD_DEFAULT_RADIUS,
  HAZARD_DEFAULT_TELEGRAPH_SECONDS,
  HAZARD_MIN_TELEGRAPH_SECONDS,
  HAZARD_RELEASE_RECESSION,
  type HazardConfig,
  type HazardPhase,
  type HazardTrigger,
} from './hazardTypes';

/** A phase's clock this close under its length still ends it (float residue of 1/60 sums). */
const PHASE_EPSILON = 1e-6;

export interface HazardRuntime {
  readonly config: HazardConfig;
  phase: HazardPhase;
  /** Sim seconds spent in `phase`. */
  phaseTime: number;
  /** The player has been reached during this activation. */
  hit: boolean;
  /** A `load` trigger's strain while armed, in sim seconds of plain load (0 otherwise). */
  strain: number;
}

/** What the sim sampled for one hazard this step. */
export interface HazardStepInput {
  /** Live at the run's launch hour (its `hours`, or its hydro event's). */
  live: boolean;
  /** Horizontal metres from the player to the anchor; null when either is unknown. */
  distance: number | null;
  /** SWE stage η (m) at the anchor; null with no field there. */
  stage: number | null;
  /**
   * The hour's melt flow, as a multiple of the router's nominal head discharge
   * (a `load` trigger's melt term). Absent / null = no melt term.
   */
  flow?: number | null;
  /**
   * Whether an active hazard can reach the player where they are (#578 A): a
   * release reaches only once its water has (the stage under the player has
   * risen). Absent = yes — the radius alone decides, as before.
   */
  reachable?: boolean;
}

/** What a step did: entered a phase, reached the player, or nothing. */
export type HazardStepEvent = HazardPhase | 'hit' | null;

export function createHazardRuntime(config: HazardConfig): HazardRuntime {
  return { config, phase: 'dormant', phaseTime: 0, hit: false, strain: 0 };
}

/** Back to the top of a run. */
export function resetHazardRuntime(rt: HazardRuntime): void {
  rt.phase = 'dormant';
  rt.phaseTime = 0;
  rt.hit = false;
  rt.strain = 0;
}

/**
 * Send a hazard into its telegraph whatever its trigger says (#658 B: the Workshop's preview has
 * no vehicle to set one off). From the top of the lifecycle, so a spent hazard can go again.
 */
export function forceTelegraph(rt: HazardRuntime): HazardPhase {
  resetHazardRuntime(rt);
  return enter(rt, 'telegraph');
}

const within = (distance: number | null, limit: number): boolean => distance !== null && distance <= limit;

/**
 * Strain a `load` trigger takes in one step (#610): none without the player
 * within `distance`; 1 per second under load, faster when the hour's melt runs
 * above `meltAbove`.
 */
export function loadStrainRate(
  trigger: Extract<HazardTrigger, { type: 'load' }>,
  distance: number | null,
  flow: number | null | undefined,
): number {
  if (!within(distance, trigger.distance)) return 0;
  const excess = flow == null ? 0 : Math.max(0, flow - (trigger.meltAbove ?? HAZARD_DEFAULT_MELT_ABOVE));
  return 1 + (trigger.meltGain ?? HAZARD_DEFAULT_MELT_GAIN) * excess;
}

function triggerFires(rt: HazardRuntime, trigger: HazardTrigger, input: HazardStepInput, dt: number): boolean {
  const armedFor = rt.phaseTime;
  switch (trigger.type) {
    case 'proximity':
      return within(input.distance, trigger.distance);
    case 'stage':
      if (input.stage === null) {
        // No field to read (SWE off at Low): a gated stage trigger still fires on proximity.
        return trigger.distance !== undefined && within(input.distance, trigger.distance);
      }
      return (
        input.stage >= trigger.above &&
        (trigger.distance === undefined || within(input.distance, trigger.distance))
      );
    case 'delay':
      return armedFor >= trigger.seconds - PHASE_EPSILON;
    case 'load':
      rt.strain += loadStrainRate(trigger, input.distance, input.flow) * dt;
      return rt.strain >= trigger.seconds - PHASE_EPSILON;
  }
}

function enter(rt: HazardRuntime, phase: HazardPhase): HazardPhase {
  rt.phase = phase;
  rt.phaseTime = 0;
  rt.strain = 0;
  return phase;
}

/** Advance one hazard by one fixed step of `dt` seconds. */
export function stepHazard(rt: HazardRuntime, input: HazardStepInput, dt: number): HazardStepEvent {
  const c = rt.config;
  rt.phaseTime += dt;
  switch (rt.phase) {
    case 'dormant':
      return input.live && within(input.distance, c.armDistance ?? HAZARD_DEFAULT_ARM_DISTANCE)
        ? enter(rt, 'armed')
        : null;
    case 'armed':
      return triggerFires(rt, c.trigger, input, dt) ? enter(rt, 'telegraph') : null;
    case 'telegraph': {
      const warn = Math.max(HAZARD_MIN_TELEGRAPH_SECONDS, c.telegraphSeconds ?? HAZARD_DEFAULT_TELEGRAPH_SECONDS);
      if (rt.phaseTime < warn - PHASE_EPSILON) return null;
      rt.hit = false;
      return enter(rt, 'active');
    }
    case 'active':
      if (rt.phaseTime >= (c.activeSeconds ?? HAZARD_DEFAULT_ACTIVE_SECONDS) - PHASE_EPSILON) {
        return enter(rt, 'spent');
      }
      if (!rt.hit && input.reachable !== false && within(input.distance, c.radius ?? HAZARD_DEFAULT_RADIUS)) {
        rt.hit = true;
        return 'hit';
      }
      return null;
    case 'spent':
      return null;
  }
}

/** Sim length (s) of the hazard's current phase, or null for one with no fixed end (dormant, armed, spent). */
export function hazardPhaseLength(rt: HazardRuntime): number | null {
  const c = rt.config;
  switch (rt.phase) {
    case 'telegraph':
      return Math.max(HAZARD_MIN_TELEGRAPH_SECONDS, c.telegraphSeconds ?? HAZARD_DEFAULT_TELEGRAPH_SECONDS);
    case 'active':
      return c.activeSeconds ?? HAZARD_DEFAULT_ACTIVE_SECONDS;
    default:
      return null;
  }
}

/**
 * Seconds left in the hazard's current phase on the sim clock: the telegraph's
 * countdown, the active phase's remaining danger. Null for a phase with no
 * fixed end (dormant, armed, spent).
 */
export function hazardPhaseSecondsLeft(rt: HazardRuntime): number | null {
  const length = hazardPhaseLength(rt);
  return length === null ? null : Math.max(0, length - rt.phaseTime);
}

/**
 * The discharge (m³/s) a hazard's release adds right now (#578 A): 0 unless it
 * is active and authors a `release`. The gates open over `rampSeconds` at the
 * start of `active` and close over the same at its end (a kind that recedes — a
 * jam's water, a flash flood's runoff — drains toward `1 - recession` of its peak
 * in between), so the routed stage rises and falls instead of stepping (a step would bore a shock through the
 * window). A pure function of the runtime, so a replay releases the same water
 * on the same step.
 */
export function hazardReleaseDischarge(rt: HazardRuntime): number {
  const release = rt.config.release;
  if (!release || rt.phase !== 'active') return 0;
  const ramp = Math.max(1e-3, release.rampSeconds ?? HAZARD_DEFAULT_RELEASE_RAMP_SECONDS);
  const length = rt.config.activeSeconds ?? HAZARD_DEFAULT_ACTIVE_SECONDS;
  const open = Math.min(1, rt.phaseTime / ramp);
  const closing = Math.min(1, Math.max(0, (length - rt.phaseTime) / ramp));
  // Water that arrives in a rush drains away (a jam's, a storm's); a dam's gates hold.
  const recede = 1 - (HAZARD_RELEASE_RECESSION[rt.config.kind] ?? 0) * Math.min(1, rt.phaseTime / length);
  return release.discharge * Math.min(open, closing) * recede;
}
