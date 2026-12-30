/**
 * useRaftControls — the raft's host half (#577 A.1): its rig (raftRig.ts) on the page's SimCore,
 * and what a frame draws, the camera follow and the wet-hull tint. No `useFrame` here steps
 * gameplay.
 */
import { useMemo, type RefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import type * as THREE from 'three';
import { VEHICLE_FOLLOW_PRIORITY } from '../../../constants/framePriority';
import { usePhysics } from '../../../physics/PhysicsStage';
import type { RapierRigidBody } from '../../../physics/rapierModule';
import type { SwimmerSimSystem } from '../../swimmer/swimmerSimSystem';
import { useVehicleRig } from '../../useVehicleHost';
import { createRaftRig } from '../raftRig';
import type { RaftMountState } from './useRaftPhysicsState';

export interface UseRaftControlsParams {
  bodyRef: RefObject<RapierRigidBody | null>;
  camera: THREE.Camera;
  mount: RaftMountState;
  /** The hull material the wet tint drives and its dry colour (authored mesh or primitive). */
  hullTintRef: { current: { material: THREE.MeshStandardMaterial; dryColor: THREE.Color } | null };
}

/** Darken the hull with how wet it is (submersion + spray at speed). */
function tintWetHull(p: UseRaftControlsParams, body: RapierRigidBody): void {
  const tint = p.hullTintRef.current;
  if (!tint) return;
  const submergedRatio = p.mount.physics.buoyancyState.current.submergedRatio;
  const vel = body.linvel();
  const speed = Math.sqrt(vel.x * vel.x + vel.z * vel.z);
  const wetnessLevel = submergedRatio * 0.6 + (speed > 4 ? Math.min(0.25, (speed - 4) * 0.03) : 0);
  tint.material.color.copy(tint.dryColor).multiplyScalar(1.0 - wetnessLevel * 0.35);
}

/** Mounts the raft and its swimmer; returns the swimmer system (the figure draws from it). */
export function useRaftControls(params: UseRaftControlsParams): SwimmerSimSystem {
  const { bodyRef, mount } = params;
  const { world, rapier } = usePhysics();
  const rig = useMemo(
    () =>
      createRaftRig(
        { world, rapier, getBody: () => bodyRef.current },
        { state: mount.physics, foamParticles: mount.foamParticles, shedParticles: mount.shedParticles },
      ),
    [bodyRef, mount, world, rapier],
  );
  useVehicleRig(rig);

  // Presentation, once per frame after SimCore: the follow and the hull tint.
  useFrame(() => {
    const body = bodyRef.current;
    if (!body) return;
    rig.follow(params.camera as THREE.PerspectiveCamera);
    tintWetHull(params, body);
  }, VEHICLE_FOLLOW_PRIORITY);

  return rig.swimmer;
}
