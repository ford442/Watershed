/**
 * raftCameraSync.ts — the third-person camera onto the raft (#577 A.1).
 *
 * The raft's frame used to end its physics stage by moving the camera (the
 * follow lerp behind the hull, the speed FOV). The physics is a SimCore step
 * now and can run 0..N times in a render frame, so the camera is the host's:
 * `useRaftControls` calls this once per frame, after SimCore. Gameplay reads
 * the camera's position (the treadmill, the segment under it), so a headless
 * raft run calls it too, on a plain three camera.
 *
 * The follow lags the hull by its velocity, and takes it from before the water's impulse
 * (`createRaftFollowSimSystem`, ahead of `water`): the camera, the treadmill behind it and so
 * every recorded raft run have followed that number since the water ran after the camera (#682).
 */
import * as THREE from 'three';
import { CAMERA } from './constants';
import { raftTargetFov, type ComfortEffective } from '../../systems/settings/comfort';
import type { RapierBody } from '../../physics/rapierTypes';
import type { SimSystem } from '../../sim/core/SimCore';

/** What the follow carries between frames. */
export interface RaftCameraState {
  fov: number;
  /** The followed body's velocity as the vehicle's step left it. */
  vx: number;
  vz: number;
}

export function createRaftCameraState(): RaftCameraState {
  return { fov: 75, vx: 0, vz: 0 };
}

/**
 * Past this the raft was sent somewhere (a restart, a teleport), not carried there: cut to it
 * instead of gliding for seconds. Longer than a segment, so a respawn inside one still eases.
 */
const CUT_DISTANCE = 150;

export const RAFT_FOLLOW_SIM_ORDER = 98;

/** Samples what the camera will follow, after everything that moves the hull but the water (100). */
export function createRaftFollowSimSystem(state: RaftCameraState, getFollowed: () => RapierBody | null): SimSystem {
  return {
    id: 'raft-follow',
    order: RAFT_FOLLOW_SIM_ORDER,
    step() {
      const vel = getFollowed()?.linvel();
      if (!vel) return;
      state.vx = vel.x;
      state.vz = vel.z;
    },
  };
}

// run-state: scratch — written before every read, inside one call
const target = new THREE.Vector3();

/** Follow the body; ease the FOV toward the speed's (comfort-scaled). */
export function syncRaftCamera(
  camera: THREE.Camera,
  body: RapierBody,
  state: RaftCameraState,
  comfort: Readonly<ComfortEffective>,
): void {
  const pos = body.translation();
  if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) return;
  const { vx, vz } = state;
  const speed = Math.sqrt(vx * vx + vz * vz);
  const angVel = body.angvel();
  const leanOffset = -angVel.y * CAMERA.LEAN_FACTOR;

  target.set(
    pos.x - vx * CAMERA.VELOCITY_LAG + leanOffset,
    pos.y + CAMERA.BASE_OFFSET_Y,
    pos.z + CAMERA.BASE_OFFSET_Z - vz * CAMERA.VELOCITY_LAG,
  );
  camera.position.lerp(target, camera.position.distanceTo(target) > CUT_DISTANCE ? 1 : CAMERA.LERP_SPEED);
  camera.lookAt(pos.x, pos.y, pos.z);

  // Base FOV and kick strength are the player's comfort settings (#486 D); the
  // authored headroom (FOV_MAX − FOV_BASE) still caps the kick.
  const targetFov = raftTargetFov(
    speed,
    CAMERA.FOV_SPEED_REFERENCE,
    CAMERA.FOV_SPEED_SCALE,
    CAMERA.FOV_MAX - CAMERA.FOV_BASE,
    comfort,
  );
  state.fov += (targetFov - state.fov) * CAMERA.FOV_LERP;
  if (camera instanceof THREE.PerspectiveCamera) {
    camera.fov = state.fov;
    camera.updateProjectionMatrix();
  }
}
