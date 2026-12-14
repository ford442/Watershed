/**
 * vehicleAboard.ts — is the player aboard the mounted vehicle? (#624 A)
 *
 * One flag per run, mirrored from the raft's vehicle mode by its swimmer system
 * (vehicles/swimmer/swimmerSimSystem.ts: aboard ⇔ mode `raft`) every step, so a system below
 * vehicles/ can ask without importing the machine: the vehicle tuner does not boost, drift or
 * wall-ride a capsized, empty or carried raft. A run with no raft (the runner) reads aboard.
 */
import { defineRunState, type Run } from '../../sim/core/runScope';

const slot = defineRunState('vehicle-aboard', () => ({ aboard: true }));

export function setVehicleAboard(aboard: boolean, run?: Run): void {
  slot(run).aboard = aboard;
}

/** True unless the raft's swimmer system said otherwise this run. */
export function isVehicleAboard(run?: Run): boolean {
  return slot.peek(run)?.aboard ?? true;
}
