/**
 * vehicleMode.ts — what the player is riding, as a state machine on the sim clock (#624 A).
 *
 *   raft ──capsize──▶ capsizing ──(CAPSIZE_SEC)──▶ swimming ──climb──▶ reboarding ──(CLIMB_SEC)──▶ raft
 *     │                                              ▲                     │
 *     │                                              └──── let go / drift ─┘
 *     └──accept a portage──▶ portage ──(the span's seconds)──▶ raft
 *
 * Pure: no Rapier, no three, no store. The swimmer system (swimmer/swimmerSimSystem.ts) reads the
 * hull, the hazards and the input each `SIM_DT`, hands this module plain numbers, and acts on the
 * transition it returns. The state itself lives in the run's `vehicle-mode` slot
 * (vehicleModeRun.ts), so a restart starts on the raft and a headless run owns its own.
 *
 * Capsize, and its fairness rules:
 *   - roll: the hull past CAPSIZE_ROLL_DEG for CAPSIZE_HOLD_SEC, and only once the capsize cue
 *     (the hull past CUE_ROLL_DEG) has been up for CUE_LEAD_SEC. The cue is the forecast: the
 *     HUD's warning glyph and word, a caption and a sound. No roll capsize without it.
 *   - hazard: an upward kick above HAZARD_KICK_MS in one step, inside an active hazard's reach.
 *     The hazard's telegraph is its cue; for HAZARD_GRACE_SEC after a nearby telegraph ends no
 *     capsize of either kind fires, so a hazard never flips a raft the instant it goes live.
 *   - reboard: for REBOARD_GRACE_SEC after climbing back aboard no roll capsize fires, so a hull
 *     righted against the wall it went over on gives the player a moment to paddle off it.
 */

import type { VehicleMode } from '../systems/vehicle/vehicleModeTypes';

export type { VehicleMode };

/** Why a transition fired (the report's and the caption's reason). */
export type VehicleModeCause =
  | 'roll'
  | 'hazard'
  | 'flipped'
  | 'climb'
  | 'climbed'
  | 'let-go'
  | 'portage'
  | 'carried'
  | 'reset';

/** The machine's numbers. Plain (not `as const`) so a balance run can `--set` them. */
export const VEHICLE_MODE_TUNING = {
  /** Roll past which the hull is going over (deg). */
  CAPSIZE_ROLL_DEG: 70,
  /** How long it must stay past it (s). */
  CAPSIZE_HOLD_SEC: 0.4,
  /** Roll that raises the capsize cue (deg)… */
  CUE_ROLL_DEG: 50,
  /** …and below which it clears (deg): hysteresis, so a wobble at 50° does not flicker it. */
  CUE_CLEAR_DEG: 40,
  /** A roll capsize needs the cue up at least this long (s). */
  CUE_LEAD_SEC: 0.4,
  /** Upward velocity change in one step that flips a raft inside an active hazard's reach (m/s). */
  HAZARD_KICK_MS: 4,
  /** No capsize for this long after a nearby telegraph ends (s). */
  HAZARD_GRACE_SEC: 1.5,
  /** The flip, before the player is in the water (s). */
  CAPSIZE_SEC: 0.8,
  /** The swimmer can climb aboard within this distance of the hull (m, horizontal)… */
  REBOARD_DISTANCE: 2.4,
  /** …and at most this speed relative to it (m/s). */
  REBOARD_REL_SPEED: 2.5,
  /** Holding the climb this long puts the player back aboard (s). */
  CLIMB_SEC: 1,
  /** No roll capsize for this long after climbing back aboard (s). */
  REBOARD_GRACE_SEC: 2.5,
};

/**
 * The swim's numbers (swimmer/swimmerPhysics.ts reads them): the machine's `swimming` state,
 * beside its capsize and reboard. Here rather than in the swimmer's module so the run record's
 * gameplay fingerprint (experience/simTunables.ts) reads them from the chunk the raft and the
 * harness both load, without splitting the swimmer into a chunk of its own.
 */
export const SWIM = {
  /**
   * Velocity change per second from a full stick (m/s²). With the stroke held, about 1.1 m/s in
   * still water and 0.5 m/s of headway up a 1.2 m/s current (the drift drags twice: toward the
   * water's velocity and against the body's own, forces.cpp): a hull that went into an eddy
   * upstream of its swimmer is reachable, slowly.
   */
  KICK_ACCEL: 2.2,
  /** Velocity change of one stroke (m/s). */
  STROKE_DV: 1.8,
  /** Seconds between strokes while the stroke is held. */
  STROKE_PERIOD: 0.55,
  /** Non-lethal tether: free length (m)… */
  TETHER_LENGTH: 4,
  /** …spring rate past it (1/s²)… */
  TETHER_RATE: 3,
  /** …and the most it adds in one second (m/s²). */
  TETHER_MAX_ACCEL: 6,
  /** The head is this far above the body's centre (m): under the surface, breath drains. */
  HEAD_HEIGHT: 0.3,
  /** Within this of the floor (m) the swimmer is standing, head out, whatever the surface. */
  STAND_CLEARANCE: 0.15,
  /** Seconds of breath with the head under. */
  BREATH_SEC: 12,
  /** Seconds to refill an empty breath. */
  BREATH_REFILL_SEC: 3,
  /** Cold per second in a warm segment… */
  COLD_BASE_PER_SEC: 1 / 150,
  /** …plus this much per second at the coldest. */
  COLD_GAIN_PER_SEC: 1 / 40,
  /** Non-lethal: the meters stop here. */
  NON_LETHAL_COLD_CAP: 0.85,
  NON_LETHAL_BREATH_FLOOR: 0.15,
} as const;

export interface VehicleModeState {
  mode: VehicleMode;
  /** Seconds in the current mode. */
  modeTime: number;
  /** Seconds the hull has been past CAPSIZE_ROLL_DEG (raft mode). */
  rollTime: number;
  /** Seconds the capsize cue has been up; 0 = down. */
  cueTime: number;
  /** Seconds of climbing (reboarding). */
  climbTime: number;
  /** The carry's cost while in portage (s). */
  portageSeconds: number;
  /** Seconds of the post-climb grace left (raft mode; REBOARD_GRACE_SEC). */
  graceLeft: number;
  /** Counts for the run (the report's columns). */
  capsizes: number;
  cues: number;
  reboards: number;
  portages: number;
}

export function createVehicleModeState(): VehicleModeState {
  return {
    mode: 'raft',
    modeTime: 0,
    rollTime: 0,
    cueTime: 0,
    climbTime: 0,
    portageSeconds: 0,
    graceLeft: 0,
    capsizes: 0,
    cues: 0,
    reboards: 0,
    portages: 0,
  };
}

/** Back on the raft at the start of a run (or a respawn): the counts too. */
export function resetVehicleModeState(s: VehicleModeState): void {
  Object.assign(s, createVehicleModeState());
}

/** Back aboard mid-run (a respawn): the clocks cleared, the run's counts kept. */
export function boardVehicleMode(s: VehicleModeState): void {
  s.mode = 'raft';
  s.modeTime = 0;
  s.rollTime = 0;
  s.cueTime = 0;
  s.climbTime = 0;
  s.portageSeconds = 0;
  s.graceLeft = 0;
}

/** One step's observations, plain numbers (the system fills one object per step). */
export interface VehicleModeInputs {
  dt: number;
  /** |roll| of the hull (rad): the tilt that sends it over. */
  rollRad: number;
  /** Upward velocity change of the hull this step inside an active hazard's reach (m/s); 0 outside. */
  hazardKick: number;
  /** Within HAZARD_GRACE_SEC of a nearby telegraph ending: no capsize. */
  hazardGrace: boolean;
  /** The swimmer is within reach of the hull (distance and relative speed). */
  swimmerNear: boolean;
  /** The climb input (held, or latched under the toggle setting). */
  climbHeld: boolean;
  /** The raft is in a portage's approach. */
  portageReady: boolean;
  /** The player accepted the portage this step (a press). */
  portageAccept: boolean;
  /** What the offered carry costs (s). */
  portageSeconds: number;
  /**
   * The vehicle has gone over by its own rules (the kayak's missed roll, #659 B.3), cue and
   * grace included: the player is out.
   */
  overboard: boolean;
}

export function createVehicleModeInputs(): VehicleModeInputs {
  return {
    dt: 0,
    rollRad: 0,
    hazardKick: 0,
    hazardGrace: false,
    swimmerNear: false,
    climbHeld: false,
    portageReady: false,
    portageAccept: false,
    portageSeconds: 0,
    overboard: false,
  };
}

export interface VehicleModeTransition {
  from: VehicleMode;
  to: VehicleMode;
  cause: VehicleModeCause;
}

/** What one step did: a transition (or null), and whether the capsize cue went up this step. */
export interface VehicleModeStepResult {
  transition: VehicleModeTransition | null;
  cueRaised: boolean;
}

const DEG = Math.PI / 180;

function enter(s: VehicleModeState, to: VehicleMode, cause: VehicleModeCause, out: VehicleModeStepResult): void {
  out.transition = { from: s.mode, to, cause };
  s.mode = to;
  s.modeTime = 0;
  s.rollTime = 0;
  s.climbTime = 0;
  if (to !== 'raft') s.cueTime = 0;
  s.graceLeft = to === 'raft' && cause === 'climbed' ? VEHICLE_MODE_TUNING.REBOARD_GRACE_SEC : 0;
  if (to === 'capsizing') s.capsizes += 1;
  if (to === 'raft' && cause === 'climbed') s.reboards += 1;
  if (to === 'portage') s.portages += 1;
}

/** The raft's half: the cue, the two capsizes, and the portage offer. */
function stepRaft(s: VehicleModeState, i: Readonly<VehicleModeInputs>, dt: number, out: VehicleModeStepResult): void {
  const t = VEHICLE_MODE_TUNING;
  const roll = Number.isFinite(i.rollRad) ? Math.abs(i.rollRad) : 0;
  if (roll > t.CUE_ROLL_DEG * DEG || (s.cueTime > 0 && roll >= t.CUE_CLEAR_DEG * DEG)) {
    if (s.cueTime === 0) {
      out.cueRaised = true;
      s.cues += 1;
    }
    s.cueTime += dt;
  } else {
    s.cueTime = 0;
  }
  s.rollTime = roll > t.CAPSIZE_ROLL_DEG * DEG ? s.rollTime + dt : 0;
  const reboarded = s.graceLeft > 0;
  if (reboarded) s.graceLeft = Math.max(0, s.graceLeft - dt);

  if (i.overboard) {
    enter(s, 'capsizing', 'roll', out);
    return;
  }
  if (!i.hazardGrace) {
    if (!reboarded && s.rollTime >= t.CAPSIZE_HOLD_SEC && s.cueTime >= t.CUE_LEAD_SEC) {
      enter(s, 'capsizing', 'roll', out);
      return;
    }
    if (i.hazardKick > t.HAZARD_KICK_MS) {
      enter(s, 'capsizing', 'hazard', out);
      return;
    }
  }
  if (i.portageReady && i.portageAccept && i.portageSeconds > 0) {
    s.portageSeconds = i.portageSeconds;
    enter(s, 'portage', 'portage', out);
  }
}

/**
 * Advance the machine one step. Writes `out` (reused by the caller) and returns it.
 * Allocation-free except the transition record, which is made only when one fires.
 */
export function stepVehicleMode(
  s: VehicleModeState,
  i: Readonly<VehicleModeInputs>,
  out: VehicleModeStepResult,
): VehicleModeStepResult {
  out.transition = null;
  out.cueRaised = false;
  const dt = Number.isFinite(i.dt) && i.dt > 0 ? i.dt : 0;
  s.modeTime += dt;
  const t = VEHICLE_MODE_TUNING;
  switch (s.mode) {
    case 'raft':
      stepRaft(s, i, dt, out);
      break;
    case 'capsizing':
      if (s.modeTime >= t.CAPSIZE_SEC) enter(s, 'swimming', 'flipped', out);
      break;
    case 'swimming':
      if (i.swimmerNear && i.climbHeld) enter(s, 'reboarding', 'climb', out);
      break;
    case 'reboarding':
      if (!i.swimmerNear || !i.climbHeld) {
        enter(s, 'swimming', 'let-go', out);
        break;
      }
      s.climbTime += dt;
      if (s.climbTime >= t.CLIMB_SEC) enter(s, 'raft', 'climbed', out);
      break;
    case 'portage':
      if (s.modeTime >= s.portageSeconds) enter(s, 'raft', 'carried', out);
      break;
  }
  return out;
}

/** The player is out of the raft (the swimmer body exists). */
export function isInWater(mode: VehicleMode): boolean {
  return mode === 'swimming' || mode === 'reboarding';
}

/** The raft takes the player's paddle input in this mode. */
export function raftHasPaddler(mode: VehicleMode): boolean {
  return mode === 'raft';
}
