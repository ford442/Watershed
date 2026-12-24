/**
 * WaterForceRegistry — bodies that receive WASM buoyancy / current-drag each frame.
 *
 * The level's world registers floating debris (LevelPhysicsWorld); WaterForceSystem registers
 * the active player vehicle.
 */

import { defineRunState } from '../../sim/core/runScope';

export interface WaterForceBody {
  handle?: number;
  translation: () => { x: number; y: number; z: number };
  linvel: () => { x: number; y: number; z: number };
  applyImpulse: (impulse: { x: number; y: number; z: number }, wake: boolean) => void;
  mass?: number;
  volume?: number;
  dragCoefficient?: number;
  frontalArea?: number;
  sideArea?: number;
}

const registry = defineRunState('water-force-registry', () => ({
  systemActive: false,
  vehicleBody: { current: null } as { current: WaterForceBody | null },
  floatingBodies: new Map<number, WaterForceBody>(),
  sweReadiness: 'pending' as SweReadiness,
}));


export function setWaterForceSystemActive(active: boolean): void {
  const reg = registry();
  reg.systemActive = active;
}

export function isWaterForceSystemActive(): boolean {
  const reg = registry();
  return reg.systemActive;
}

/**
 * The SWE field's boot state: 'pending' while a module / worker / grid is
 * still coming up, 'ready' once a grid is installed, 'off' once the session
 * has settled on the analytic surface + TS forces (native init failed,
 * `low` quality, a dead worker). A scripted run waits for it to leave
 * 'pending' (isScriptedReady): forces sample a different field before and
 * after, so going live mid-load makes the run depend on load time.
 */
export type SweReadiness = 'pending' | 'ready' | 'off';


export function setSweReadiness(next: SweReadiness): void {
  const reg = registry();
  reg.sweReadiness = next;
}

export function getSweReadiness(): SweReadiness {
  const reg = registry();
  return reg.sweReadiness;
}

/** True once the field is definitive: ready, off, or no WaterForceSystem mounted at all. */
export function isSweSettled(): boolean {
  const reg = registry();
  return !reg.systemActive || reg.sweReadiness !== 'pending';
}

export function registerVehicleWaterBody(body: WaterForceBody | null): void {
  const reg = registry();
  reg.vehicleBody.current = body;
}

export function registerFloatingWaterBody(handle: number, body: WaterForceBody): void {
  const reg = registry();
  reg.floatingBodies.set(handle, body);
}

export function unregisterFloatingWaterBody(handle: number): void {
  const reg = registry();
  reg.floatingBodies.delete(handle);
}

export function clearFloatingWaterBodies(): void {
  const reg = registry();
  reg.floatingBodies.clear();
}

export function collectWaterForceBodies(): WaterForceBody[] {
  const reg = registry();
  const bodies: WaterForceBody[] = [];
  if (reg.vehicleBody.current) bodies.push(reg.vehicleBody.current);
  reg.floatingBodies.forEach((body) => bodies.push(body));
  return bodies;
}
