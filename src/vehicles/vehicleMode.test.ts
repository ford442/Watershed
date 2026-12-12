import { describe, expect, it } from 'vitest';
import {
  boardVehicleMode,
  createVehicleModeInputs,
  createVehicleModeState,
  isInWater,
  raftHasPaddler,
  resetVehicleModeState,
  stepVehicleMode,
  VEHICLE_MODE_TUNING as T,
  type VehicleModeInputs,
  type VehicleModeState,
  type VehicleModeStepResult,
} from './vehicleMode';

const DT = 1 / 60;
const DEG = Math.PI / 180;

/** Step `seconds` at SIM_DT with `inputs`; the transitions and cues that fired, in order. */
function run(s: VehicleModeState, seconds: number, inputs: Partial<VehicleModeInputs> = {}) {
  const i = { ...createVehicleModeInputs(), dt: DT, ...inputs };
  const out: VehicleModeStepResult = { transition: null, cueRaised: false };
  const fired: string[] = [];
  for (let n = 0; n < Math.round(seconds / DT); n += 1) {
    stepVehicleMode(s, i, out);
    if (out.cueRaised) fired.push('cue');
    if (out.transition) fired.push(`${out.transition.to}:${out.transition.cause}`);
  }
  return fired;
}

describe('vehicleMode (#624 A)', () => {
  it('starts aboard, paddling', () => {
    const s = createVehicleModeState();
    expect(s.mode).toBe('raft');
    expect(raftHasPaddler(s.mode)).toBe(true);
    expect(isInWater(s.mode)).toBe(false);
  });

  it('capsizes on a roll past 70° held 0.4 s, the cue first', () => {
    const s = createVehicleModeState();
    expect(run(s, 0.3, { rollRad: 75 * DEG })).toEqual(['cue']);
    expect(s.mode).toBe('raft');
    expect(run(s, 0.2, { rollRad: 75 * DEG })).toEqual(['capsizing:roll']);
    expect(s.capsizes).toBe(1);
    expect(s.cues).toBe(1);
  });

  it('a wobble past 70° that rights itself is only a cue', () => {
    const s = createVehicleModeState();
    expect(run(s, 0.3, { rollRad: 80 * DEG })).toEqual(['cue']);
    expect(run(s, 2, { rollRad: 45 * DEG })).toEqual([]);
    expect(run(s, 0.3, { rollRad: 80 * DEG })).toEqual([]);
    expect(run(s, 2, { rollRad: 10 * DEG })).toEqual([]);
    expect(s.mode).toBe('raft');
    // The cue clears under 40° and goes up again past 50°.
    expect(run(s, 0.1, { rollRad: 55 * DEG })).toEqual(['cue']);
    expect(s.cues).toBe(2);
  });

  it('never capsizes on a roll without the cue up CUE_LEAD_SEC first', () => {
    const s = createVehicleModeState();
    // Already up for the lead: holding past 70° is the only clock.
    run(s, T.CUE_LEAD_SEC, { rollRad: 60 * DEG });
    const fired = run(s, T.CAPSIZE_HOLD_SEC + DT, { rollRad: 89 * DEG });
    expect(fired).toEqual(['capsizing:roll']);
    // A hull that snaps straight to 89°: the cue goes up the same step, the capsize not before its lead.
    const t = createVehicleModeState();
    const quick = run(t, Math.max(T.CUE_LEAD_SEC, T.CAPSIZE_HOLD_SEC) + 2 * DT, { rollRad: 89 * DEG });
    expect(quick).toEqual(['cue', 'capsizing:roll']);
  });

  it('a hazard kick capsizes inside its active reach, never in the grace after a telegraph', () => {
    const s = createVehicleModeState();
    expect(run(s, DT, { hazardKick: T.HAZARD_KICK_MS + 1, hazardGrace: true })).toEqual([]);
    expect(run(s, DT, { hazardKick: T.HAZARD_KICK_MS - 0.5 })).toEqual([]);
    expect(run(s, DT, { hazardKick: T.HAZARD_KICK_MS + 1 })).toEqual(['capsizing:hazard']);
    // Nor a roll in the grace.
    const g = createVehicleModeState();
    expect(run(g, 2, { rollRad: 85 * DEG, hazardGrace: true })).toEqual(['cue']);
  });

  it('goes capsizing → swimming → reboarding → raft, and lets go out of reach', () => {
    const s = createVehicleModeState();
    run(s, 1, { rollRad: 85 * DEG });
    expect(s.mode).toBe('capsizing');
    expect(raftHasPaddler(s.mode)).toBe(false);
    expect(run(s, T.CAPSIZE_SEC + DT)).toEqual(['swimming:flipped']);
    expect(isInWater(s.mode)).toBe(true);
    // Holding the climb out of reach does nothing; in reach it starts the climb.
    expect(run(s, 1, { climbHeld: true })).toEqual([]);
    expect(run(s, 0.5, { climbHeld: true, swimmerNear: true })).toEqual(['reboarding:climb']);
    // Let go half way: back to swimming, the climb starts over.
    expect(run(s, DT, { climbHeld: false, swimmerNear: true })).toEqual(['swimming:let-go']);
    expect(run(s, T.CLIMB_SEC + 2 * DT, { climbHeld: true, swimmerNear: true })).toEqual(['reboarding:climb', 'raft:climbed']);
    expect(s.reboards).toBe(1);
    expect(s.capsizes).toBe(1);
  });

  it('gives REBOARD_GRACE_SEC aboard before a roll can capsize again', () => {
    const s = createVehicleModeState();
    run(s, 1, { rollRad: 85 * DEG });
    run(s, T.CAPSIZE_SEC + DT);
    run(s, T.CLIMB_SEC + 2 * DT, { climbHeld: true, swimmerNear: true });
    expect(s.mode).toBe('raft');
    // Still heeled right after the climb: the cue, but no capsize until the grace runs out.
    expect(run(s, T.REBOARD_GRACE_SEC - 0.1, { rollRad: 85 * DEG })).toEqual(['cue']);
    expect(run(s, 0.2, { rollRad: 85 * DEG })).toEqual(['capsizing:roll']);
  });

  it('takes an offered portage on the press, for exactly its seconds', () => {
    const s = createVehicleModeState();
    expect(run(s, DT, { portageAccept: true, portageSeconds: 40 })).toEqual([]);
    expect(run(s, DT, { portageReady: true, portageSeconds: 40 })).toEqual([]);
    expect(run(s, DT, { portageReady: true, portageAccept: true, portageSeconds: 40 })).toEqual(['portage:portage']);
    expect(raftHasPaddler(s.mode)).toBe(false);
    // Rolled hard while carried: nothing.
    expect(run(s, 39.9, { rollRad: 89 * DEG })).toEqual([]);
    expect(run(s, 0.2)).toEqual(['raft:carried']);
    expect(s.portages).toBe(1);
  });

  it('ignores a non-finite roll and a bad dt', () => {
    const s = createVehicleModeState();
    expect(run(s, 2, { rollRad: Number.NaN })).toEqual([]);
    const before = { ...s };
    const out: VehicleModeStepResult = { transition: null, cueRaised: false };
    for (let n = 0; n < 120; n += 1) stepVehicleMode(s, { ...createVehicleModeInputs(), dt: Number.NaN, rollRad: 89 * DEG }, out);
    // The cue goes up (a reading), but no clock runs: no capsize however long.
    expect(s.mode).toBe('raft');
    expect(s.modeTime).toBe(before.modeTime);
    expect(s.rollTime).toBe(0);
  });

  it('boarding keeps the run\'s counts; a reset clears them', () => {
    const s = createVehicleModeState();
    run(s, 1, { rollRad: 85 * DEG });
    boardVehicleMode(s);
    expect(s.mode).toBe('raft');
    expect(s.capsizes).toBe(1);
    expect(s.rollTime).toBe(0);
    resetVehicleModeState(s);
    expect(s).toEqual(createVehicleModeState());
  });
});
