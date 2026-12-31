/**
 * The kayak's rig (vehicleRig.ts): `vehicle-kayak`, its `vehicle-swimmer` (#624) after a missed
 * roll, and the camera on whichever of the two the player is.
 */
import { getComfort } from '../../systems/settings/comfortRuntime';
import { swimmerWorldBinding } from '../swimmer/swimmerBody';
import { createSwimmerSimSystem, type SwimmerSimSystem } from '../swimmer/swimmerSimSystem';
import { registerAll, type VehicleRig, type VehicleRigDeps } from '../vehicleRig';
import { kayakBoulderSolid } from './kayakBody';
import { createKayakCameraState, syncKayakCamera } from './kayakCameraSync';
import { createKayakSimSystem, type KayakSimSystem } from './kayakSimSystem';
import { kayakRunState } from './kayakState';

export interface KayakRig extends VehicleRig {
  readonly kayak: KayakSimSystem;
  readonly swimmer: SwimmerSimSystem;
}

export function createKayakRig({ world, rapier, getBody }: Omit<VehicleRigDeps, 'camera'>): KayakRig {
  const kayak = createKayakSimSystem({
    getBody,
    addBoulder: (boulder) => kayakBoulderSolid(rapier, world, boulder),
  });
  const swimmer = createSwimmerSimSystem({
    ...swimmerWorldBinding(rapier, world, getBody),
    takeOverboard: () => kayak.takeOverboard(),
  });
  const view = createKayakCameraState();
  return {
    kayak,
    swimmer,
    mount(sim) {
      const off = registerAll(sim, [kayak, swimmer]);
      return () => {
        off();
        kayak.dispose();
        swimmer.dispose();
      };
    },
    follow(camera) {
      const swimming = swimmer.swimmer();
      const body = swimming ?? getBody();
      if (!body) return false;
      syncKayakCamera(camera, body, view, swimming ? null : kayakRunState(), getComfort());
      return true;
    },
  };
}
