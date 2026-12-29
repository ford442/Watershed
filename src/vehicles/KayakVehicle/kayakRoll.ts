/**
 * kayakRoll.ts — balance, capsize and the hip-snap roll, as a state machine on the sim clock
 * (#659 B.3).
 *
 *   upright ──lean held past CAPSIZE, cued──▶ capsized ──(SETUP_SEC)──▶ roll-window ──snap──▶ upright
 *                                                │                          │
 *                                                └─ early snap: wasted ─────┴─ no snap ──▶ overboard
 *
 * Pure: no Rapier, no store. The kayak's sim system hands it how hard the water is turning the
 * hull over and whether a hip snap was pressed this step. From `overboard` the #624 flow (swim,
 * reboard, portage) takes over; climbing back in calls `boardKayak`.
 */
import { KAYAK_ROLL } from './kayakTuning';

export type RollPhase = 'upright' | 'capsized' | 'roll-window' | 'overboard';

export interface KayakRollState {
  phase: RollPhase;
  /** Lean beyond the paddler's edge (rad): positive = right side down. */
  lean: number;
  /** Seconds the capsize cue has been up; 0 = down. */
  cueTime: number;
  /** Seconds the lean has been past CAPSIZE_DEG. */
  tipTime: number;
  /** Seconds since going over. */
  overTime: number;
  /** A snap was spent before the window: this capsize cannot be rolled. */
  spent: boolean;
  /** Seconds left with no capsize. */
  grace: number;
}

export interface KayakRollInputs {
  dt: number;
  /** Lean rate the water and knocks are forcing (rad/s), signed like `lean`. */
  drive: number;
  /** A lean added at once (rad): a sideways knock. */
  knock: number;
  /** A hip snap pressed this step. */
  snap: boolean;
  /** Roll as soon as the window opens (the auto-jump assist). */
  auto: boolean;
}

/** What one step did. */
export type KayakRollEvent = 'cue' | 'capsize' | 'window' | 'rolled' | 'overboard' | null;

export function createKayakRollState(): KayakRollState {
  return { phase: 'upright', lean: 0, cueTime: 0, tipTime: 0, overTime: 0, spent: false, grace: 0 };
}

/** Back in the boat, upright (a climb aboard, a portage, a respawn, a run reset). */
export function boardKayak(s: KayakRollState, grace: number = KAYAK_ROLL.GRACE_SEC): void {
  s.phase = 'upright';
  s.lean = 0;
  s.cueTime = 0;
  s.tipTime = 0;
  s.overTime = 0;
  s.spent = false;
  s.grace = grace;
}

const DEG = Math.PI / 180;

/** Go over now (a lesson's deliberate capsize, systems/lessons): false unless upright. */
export function forceCapsize(s: KayakRollState): boolean {
  if (s.phase !== 'upright') return false;
  s.phase = 'capsized';
  s.lean = s.lean < 0 ? -Math.PI : Math.PI;
  s.overTime = 0;
  s.spent = false;
  s.cueTime = 0;
  s.tipTime = 0;
  return true;
}

function stepUpright(s: KayakRollState, i: Readonly<KayakRollInputs>, dt: number): KayakRollEvent {
  const t = KAYAK_ROLL;
  s.lean += (i.drive - s.lean * t.STIFFNESS) * dt + i.knock;
  s.lean = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, s.lean));
  const tilt = Math.abs(s.lean);
  let event: KayakRollEvent = null;
  if (tilt > t.CUE_DEG * DEG || (s.cueTime > 0 && tilt >= t.CUE_CLEAR_DEG * DEG)) {
    if (s.cueTime === 0) event = 'cue';
    s.cueTime += dt;
  } else {
    s.cueTime = 0;
  }
  s.tipTime = tilt > t.CAPSIZE_DEG * DEG ? s.tipTime + dt : 0;
  if (s.grace > 0) {
    s.grace = Math.max(0, s.grace - dt);
    return event;
  }
  if (s.tipTime >= t.CAPSIZE_HOLD_SEC && s.cueTime >= t.CUE_LEAD_SEC) {
    s.phase = 'capsized';
    s.lean = Math.sign(s.lean) * Math.PI;
    s.overTime = 0;
    s.spent = false;
    s.cueTime = 0;
    s.tipTime = 0;
    return 'capsize';
  }
  return event;
}

/** Advance one step. Allocation-free. */
export function stepKayakRoll(s: KayakRollState, i: Readonly<KayakRollInputs>): KayakRollEvent {
  const dt = Number.isFinite(i.dt) && i.dt > 0 ? i.dt : 0;
  const t = KAYAK_ROLL;
  switch (s.phase) {
    case 'upright':
      return stepUpright(s, i, dt);
    case 'capsized':
      s.overTime += dt;
      if (i.snap) s.spent = true;
      if (s.overTime >= t.SETUP_SEC) {
        s.phase = 'roll-window';
        return 'window';
      }
      return null;
    case 'roll-window':
      s.overTime += dt;
      if (!s.spent && (i.snap || i.auto)) {
        boardKayak(s);
        return 'rolled';
      }
      if (s.overTime >= t.SETUP_SEC + t.WINDOW_SEC) {
        s.phase = 'overboard';
        return 'overboard';
      }
      return null;
    case 'overboard':
      return null;
  }
}

/**
 * The lean rate water moving across the hull forces (rad/s). `across` is the water's velocity
 * relative to the hull along its right axis (m/s), `shear` the bow–stern difference of the same,
 * `edge` the paddler's edge as −1…1 (right positive). Edging toward where the water is going
 * (downstream) is safe; edging into it catches the upstream rail.
 */
export function capsizeDrive(across: number, shear: number, edge: number): number {
  const t = KAYAK_ROLL;
  const e = Math.max(-1, Math.min(1, edge));
  // Water pushing right (across > 0) rolls the hull left unless it is edged right.
  const upstream = -Math.sign(across) * e;
  const exposure = upstream >= 0
    ? t.FLAT_EXPOSURE + upstream * t.UPSTREAM_EXPOSURE
    : t.FLAT_EXPOSURE * (1 + upstream);
  const toward = -Math.sign(across);
  return toward * (Math.abs(across) * t.FLOW_GAIN + Math.abs(shear) * t.SHEAR_GAIN) * exposure * DEG;
}
