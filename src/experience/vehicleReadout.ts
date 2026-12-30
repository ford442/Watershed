/**
 * vehicleReadout.ts — where the vehicle is and how fast, into the run's store, for whatever shows
 * it (the HUD, the F3 readout, a run report). Once a frame, on the page and headless; the sim
 * reads the body, never this.
 */
import { batchFrameUpdate, useGameStore } from '../systems/GameState';
import type { PlayerBody } from './outOfBoundsSimSystem';

/** Metres down the river per metre of −Z. */
const DISTANCE_PER_Z = 0.5;

/** Returns the horizontal speed (m/s), or null for a body whose velocity is not a number. */
export function publishVehicleReadout(body: PlayerBody): number | null {
  const vel = body.linvel();
  if (!Number.isFinite(vel.x) || !Number.isFinite(vel.z)) return null;
  const pos = body.translation();
  const posOk = Number.isFinite(pos.x) && Number.isFinite(pos.y) && Number.isFinite(pos.z);
  const speed = Math.sqrt(vel.x * vel.x + vel.z * vel.z);
  batchFrameUpdate(
    { x: posOk ? pos.x : 0, y: posOk ? pos.y : 0, z: posOk ? pos.z : 0 },
    speed,
    useGameStore.getState().currentSegmentIndex,
  );
  // Only notifies when the whole metre changes; the HUD / F3 leaves that show it are its only readers (#574 E.3).
  useGameStore.getState().setDistance(Math.floor((posOk ? Math.abs(pos.z) : 0) * DISTANCE_PER_Z));
  return speed;
}
