/**
 * kayakState.ts — what the kayak's sim system knows, in the run's `kayak` slot (#659): the edge,
 * the roll machine, the stroke, the eddy. The hull mesh, the HUD, the camera and the report read
 * it; only the sim system writes it.
 */
import { defineRunState, type Run } from '../../sim/core/runScope';
import { createKayakRollState, type KayakRollState } from './kayakRoll';

export interface KayakRunState {
  /** The paddler's edge (rad), right positive. */
  edge: number;
  roll: KayakRollState;
  /** The last stroke: which blade (−1 left, +1 right) and seconds since it entered. */
  strokeSide: -1 | 0 | 1;
  strokeAge: number;
  strokeReverse: boolean;
  /** In an eddy now (caught, not yet peeled out). */
  inEddy: boolean;
  strokes: number;
  catches: number;
  peels: number;
  rolls: number;
  missedRolls: number;
  /** Bumps when something the HUD shows changes. */
  version: number;
}

export function createKayakRunState(): KayakRunState {
  return {
    edge: 0,
    roll: createKayakRollState(),
    strokeSide: 0,
    strokeAge: 1,
    strokeReverse: false,
    inEddy: false,
    strokes: 0,
    catches: 0,
    peels: 0,
    rolls: 0,
    missedRolls: 0,
    version: 0,
  };
}

const slot = defineRunState('kayak', createKayakRunState);

export function kayakRunState(run?: Run): KayakRunState {
  return slot(run);
}

export function resetKayakRunState(s: KayakRunState): void {
  const version = s.version;
  Object.assign(s, createKayakRunState());
  s.version = version + 1;
}
