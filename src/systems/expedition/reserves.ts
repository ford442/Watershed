/**
 * reserves.ts — the two things an expedition spends: warmth and time (#684 B). Pure.
 *
 * Survival's own core temperature follows the air within seconds, so it says how cold it is here
 * and now; `warmth` is what that has cost so far, and only a pool or a cache gives any back. Time
 * is an allowance per reach, by its length and the vehicle's pace, and what is left over carries.
 */
import { clamp01 } from '../../math/scalar';
import type { VehicleKind } from '../../vehicles/vehicleKind';
import { at } from './channelPlan';
import { RESERVES } from './expeditionTables';
import type { ExpeditionEnd } from './expeditionRun';

export interface Reserves {
  warmth: number;
  time: number;
  caches: number;
  wipeouts: number;
}

/** Seconds a reach of `length` metres is given at difficulty `d`. */
export function reachAllowance(length: number, d: number, vehicle: VehicleKind): number {
  return Math.round(length / at(RESERVES.time.pace[vehicle], d));
}

export function launchReserves(allowance: number, vehicle: VehicleKind): Reserves {
  return { warmth: 1, time: RESERVES.time.spare[vehicle] + allowance, caches: 0, wipeouts: 0 };
}

/** One step of being out there: the clock, and the cold. */
export function spendReserves(r: Reserves, dt: number, coreTemp: number, vehicle: VehicleKind): void {
  const { comfort, drain } = RESERVES.warmth;
  r.time = Math.max(0, r.time - dt);
  if (coreTemp < comfort) r.warmth = clamp01(r.warmth - drain[vehicle] * (1 - coreTemp / comfort) * dt);
}

/** A wipeout: a cache carried pays for it, else warmth and time do. */
export function payForWipeout(r: Reserves): 'cache' | 'reserves' {
  r.wipeouts += 1;
  if (r.caches > 0) {
    r.caches -= 1;
    return 'cache';
  }
  r.warmth = clamp01(r.warmth - RESERVES.warmth.wipeout);
  r.time = Math.max(0, r.time - RESERVES.time.wipeout);
  return 'reserves';
}

/** A cache picked up: warm now, and one wipeout paid for. */
export function takeCache(r: Reserves): void {
  r.caches += 1;
  r.warmth = clamp01(r.warmth + RESERVES.warmth.cache);
}

/** Through a fork: the pool's rest, and the next reach's allowance. */
export function restAtPool(r: Reserves, allowance: number): void {
  r.warmth = clamp01(r.warmth + RESERVES.warmth.pool);
  r.time += allowance;
}

export function reservesEnd(r: Readonly<Reserves>): ExpeditionEnd | null {
  if (r.warmth <= 0) return 'warmth';
  return r.time <= 0 ? 'time' : null;
}
