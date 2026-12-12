/**
 * swimmerPhysics.ts — what the player adds to the water's own push while swimming (#624 A).
 *
 * The SWE field floats the swimmer and drags it with the current (a floating water body,
 * swimmerBody.ts); this is the rest, as velocity changes on the sim clock:
 *   - a kick from the stick, continuous;
 *   - a stroke on the `stroke` action (or either raft paddle), one burst per STROKE_PERIOD;
 *   - on the non-lethal assist, a tether: past TETHER_LENGTH from the hull a spring pulls the
 *     swimmer back, so the raft never leaves them behind;
 *   - the meters: breath drains with the head under the surface and refills above it, cold
 *     accrues faster the colder the segment (GameplayProfile.ambientTemp). Out of breath or
 *     hypothermic is the swim lost (a wipeout), unless non-lethal survival is on: then both
 *     stop short of it.
 *
 * Directions are the follow camera's: it sits upstream of the player looking downstream (−z),
 * so stick-up swims −z and stick-right +x, as the raft's own steering reads.
 *
 * Pure: plain numbers in, written into caller-owned objects; no allocation.
 */
import type { Vec3Like } from '../../physics/rapierTypes';
import type { SwimMeters } from '../vehicleModeRun';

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

/** How cold the water is for a swimmer, 0 warm to 1 freezing, from a segment's ambient temperature (0–1). */
export function swimColdness(ambientTemp: number): number {
  if (!Number.isFinite(ambientTemp)) return 0;
  return Math.min(1, Math.max(0, (0.8 - ambientTemp) / 0.8));
}

export interface SwimInput {
  /** Stick, −1..1 (right, up). */
  moveX: number;
  moveY: number;
  /** A stroke is held. */
  stroke: boolean;
}

/**
 * This step's velocity change from the player into `out` (m/s, horizontal). `toRaft` is the
 * unit direction to the hull (or null with none), what a stroke with no stick aims at.
 * Returns the stroke cooldown left after the step.
 */
export function swimDeltaV(
  input: Readonly<SwimInput>,
  toRaftX: number,
  toRaftZ: number,
  cooldown: number,
  dt: number,
  out: Vec3Like,
): number {
  out.x = 0;
  out.y = 0;
  out.z = 0;
  let mx = Number.isFinite(input.moveX) ? input.moveX : 0;
  let mz = Number.isFinite(input.moveY) ? -input.moveY : 0;
  const m = Math.hypot(mx, mz);
  if (m > 1) {
    mx /= m;
    mz /= m;
  }
  out.x += mx * SWIM.KICK_ACCEL * dt;
  out.z += mz * SWIM.KICK_ACCEL * dt;

  let left = Math.max(0, cooldown - dt);
  if (input.stroke && left === 0) {
    let dx = mx;
    let dz = mz;
    let d = Math.hypot(dx, dz);
    if (d < 1e-3) {
      dx = toRaftX;
      dz = toRaftZ;
      d = Math.hypot(dx, dz);
    }
    if (d < 1e-3) {
      dx = 0;
      dz = -1;
      d = 1;
    }
    out.x += (dx / d) * SWIM.STROKE_DV;
    out.z += (dz / d) * SWIM.STROKE_DV;
    left = SWIM.STROKE_PERIOD;
  }
  return left;
}

/** The tether's pull toward the hull this step into `out` (added to it), given the offset hull − swimmer. */
export function addTetherDeltaV(dx: number, dz: number, dt: number, out: Vec3Like): void {
  const d = Math.hypot(dx, dz);
  if (!(d > SWIM.TETHER_LENGTH)) return;
  const accel = Math.min(SWIM.TETHER_MAX_ACCEL, (d - SWIM.TETHER_LENGTH) * SWIM.TETHER_RATE);
  out.x += (dx / d) * accel * dt;
  out.z += (dz / d) * accel * dt;
}

/**
 * Integrate the meters by `dt`. `headUnder`: the head is below the surface. Returns true when
 * the swim is lost (out of breath or hypothermic) — never on non-lethal.
 */
export function stepSwimMeters(
  m: SwimMeters,
  headUnder: boolean,
  coldness: number,
  nonLethal: boolean,
  dt: number,
): boolean {
  if (headUnder) m.breath -= dt / SWIM.BREATH_SEC;
  else m.breath += dt / SWIM.BREATH_REFILL_SEC;
  m.cold += dt * (SWIM.COLD_BASE_PER_SEC + SWIM.COLD_GAIN_PER_SEC * coldness);
  m.breath = Math.min(1, Math.max(nonLethal ? SWIM.NON_LETHAL_BREATH_FLOOR : 0, m.breath));
  m.cold = Math.max(0, Math.min(nonLethal ? SWIM.NON_LETHAL_COLD_CAP : 1, m.cold));
  return !nonLethal && (m.breath <= 0 || m.cold >= 1);
}
