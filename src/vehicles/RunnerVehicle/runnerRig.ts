/** The runner's rig (vehicleRig.ts): `vehicle-runner`, and the first-person camera on its body. */
import type { RapierNamespace, RapierWorld } from '../../physics/rapierTypes';
import { registerAll, type VehicleRig, type VehicleRigDeps } from '../vehicleRig';
import { createRunnerPhysicsState, type RunnerPhysicsState } from './hooks/runnerPhysicsState';
import { syncRunnerCamera } from './runnerCameraSync';
import { createRunnerSimSystem } from './runnerSimSystem';

export interface RunnerRig extends VehicleRig {
  readonly state: RunnerPhysicsState;
}

export function createRunnerRig(
  { world, rapier, getBody, camera }: VehicleRigDeps,
  state: RunnerPhysicsState = createRunnerPhysicsState(),
): RunnerRig {
  const step = createRunnerSimSystem({
    world: world as unknown as RapierWorld,
    rapier: rapier as unknown as RapierNamespace,
    getBody,
    camera,
    vehicleState: state,
    shelfLaunchFiredRef: { current: false },
  });
  return {
    state,
    mount: (sim) => registerAll(sim, [step]),
    follow(view) {
      const body = getBody();
      // Only after a step that reached its camera stage.
      if (!body || !state.stepScratch.followCamera) return false;
      syncRunnerCamera(view, body, state);
      return true;
    },
  };
}
