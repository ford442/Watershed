/**
 * useRaftControls — the raft's host half (#577 A.1).
 *
 * The raft's physics is SimCore's `vehicle-raft` (raftSimSystem.ts); this hook
 * registers it for the mount, with its `vehicle-swimmer` (capsize, swim, reboard,
 * portage — #624 A; the swimmer is a capsule on the page's Rapier world), and keeps
 * what a frame draws: the camera follow and FOV (raftCameraSync.ts; onto the
 * swimmer while the player is in the water) and the wet-hull tint. No `useFrame`
 * here steps gameplay.
 */
import { useEffect, useMemo, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import type * as THREE from 'three';
import { runSimCore } from '../../../sim/core/SimCore';
import { getComfort } from '../../../systems/settings/comfortRuntime';
import { usePhysics } from '../../../physics/PhysicsStage';
import type { RapierBody } from '../../../physics/rapierTypes';
import type { ShelfTrigger } from '../../utils/shelfLaunch';
import { VEHICLE_FOLLOW_PRIORITY } from '../../../constants/framePriority';
import { createRaftSimSystem, type RaftWorkerLink } from '../raftSimSystem';
import { createSwimmerSimSystem, poseRaftBody, type SwimmerSimSystem } from '../../swimmer/swimmerSimSystem';
import { swimmerWorldBinding } from '../../swimmer/swimmerBody';
import { createRaftCameraState, syncRaftCamera } from '../raftCameraSync';
import type { RaftMountState } from './useRaftPhysicsState';

export interface UseRaftControlsParams {
  bodyRef: { current: RapierBody | null };
  camera: THREE.Camera;
  mount: RaftMountState;
  /** The Rapier worker's half, or null on main-thread physics. Stable for the mount. */
  worker: RaftWorkerLink | null;
  /** The hull material the wet tint drives and its dry colour (authored mesh or primitive). */
  hullTintRef: { current: { material: THREE.MeshStandardMaterial; dryColor: THREE.Color } | null };
  shelfLaunchFiredRef: { current: boolean };
  shelfTriggerRef: { current: ShelfTrigger | null };
}

/** Darken the hull with how wet it is (submersion + spray at speed). */
function tintWetHull(p: UseRaftControlsParams, body: RapierBody): void {
  const tint = p.hullTintRef.current;
  if (!tint) return;
  const submergedRatio = p.mount.physics.buoyancyState.current.submergedRatio;
  const vel = body.linvel();
  const speed = Math.sqrt(vel.x * vel.x + vel.z * vel.z);
  const wetnessLevel = submergedRatio * 0.6 + (speed > 4 ? Math.min(0.25, (speed - 4) * 0.03) : 0);
  tint.material.color.copy(tint.dryColor).multiplyScalar(1.0 - wetnessLevel * 0.35);
}

/** The raft's swimmer on the page's Rapier world; a pose goes to the worker too when it owns the hull. */
function useSwimmerSystem(bodyRef: { current: RapierBody | null }, worker: RaftWorkerLink | null): SwimmerSimSystem {
  const { world, rapier } = usePhysics();
  return useMemo(
    () =>
      createSwimmerSimSystem({
        ...swimmerWorldBinding(rapier, world, () => bodyRef.current),
        setRaftPose: (body, pos, rot) => {
          poseRaftBody(body, pos, rot);
          if (worker?.ownsBody()) worker.setPose?.(pos, rot);
        },
      }),
    [bodyRef, worker, world, rapier],
  );
}

/** Registers the raft and its swimmer; returns the swimmer system (the figure draws from it). */
export function useRaftControls(params: UseRaftControlsParams): SwimmerSimSystem {
  const [cameraState] = useState(createRaftCameraState);
  const { bodyRef, mount, worker, shelfLaunchFiredRef, shelfTriggerRef } = params;
  const swimmer = useSwimmerSystem(bodyRef, worker);

  useEffect(
    () =>
      runSimCore().register(
        createRaftSimSystem({
          getBody: () => bodyRef.current,
          state: mount.physics,
          foamParticles: mount.foamParticles,
          shedParticles: mount.shedParticles,
          shelfLaunchFiredRef,
          shelfTriggerRef,
          worker,
        }),
      ),
    [bodyRef, mount, worker, shelfLaunchFiredRef, shelfTriggerRef],
  );

  useEffect(() => {
    const off = runSimCore().register(swimmer);
    return () => {
      off();
      swimmer.dispose();
    };
  }, [swimmer]);

  // Presentation, once per frame after SimCore: the follow and the hull tint.
  useFrame(() => {
    const body = params.bodyRef.current;
    if (!body) return;
    syncRaftCamera(params.camera, swimmer.swimmer() ?? body, cameraState, getComfort());
    tintWetHull(params, body);
  }, VEHICLE_FOLLOW_PRIORITY);

  return swimmer;
}
