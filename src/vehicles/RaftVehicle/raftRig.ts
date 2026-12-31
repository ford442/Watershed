/**
 * The raft's rig (vehicleRig.ts): `vehicle-raft`, its `vehicle-swimmer` (capsize, swim, reboard,
 * portage — #624 A), and the camera, which follows the swimmer while the player is in the water.
 */
import { getComfort } from '../../systems/settings/comfortRuntime';
import { swimmerWorldBinding } from '../swimmer/swimmerBody';
import { createSwimmerSimSystem, type SwimmerSimSystem } from '../swimmer/swimmerSimSystem';
import { registerAll, type VehicleRig, type VehicleRigDeps } from '../vehicleRig';
import { createRaftCameraState, createRaftFollowSimSystem, syncRaftCamera } from './raftCameraSync';
import { createRaftSimSystem, type RaftSimBinding, type RaftSimSystem } from './raftSimSystem';

export interface RaftRig extends VehicleRig {
  readonly raft: RaftSimSystem;
  readonly swimmer: SwimmerSimSystem;
}

/** `presentation`: the page's own state and particle pools for the step to write. */
export function createRaftRig(
  { world, rapier, getBody }: Omit<VehicleRigDeps, 'camera'>,
  presentation: Pick<RaftSimBinding, 'state' | 'foamParticles' | 'shedParticles'> = {},
): RaftRig {
  const raft = createRaftSimSystem({ ...presentation, getBody });
  const swimmer = createSwimmerSimSystem(swimmerWorldBinding(rapier, world, getBody));
  const view = createRaftCameraState();
  const followed = () => swimmer.swimmer() ?? getBody();
  const cameraFollow = createRaftFollowSimSystem(view, followed);
  return {
    raft,
    swimmer,
    mount(sim) {
      // The tipping reset's first safe position is the spawn.
      const body = getBody();
      if (body) raft.state.tippingState.current.lastSafePosition.copy(body.translation());
      const off = registerAll(sim, [raft, swimmer, cameraFollow]);
      return () => {
        off();
        swimmer.dispose();
      };
    },
    follow(camera) {
      const body = followed();
      if (!body) return false;
      syncRaftCamera(camera, body, view, getComfort());
      return true;
    },
  };
}
