/**
 * useKayakControls — the kayak's host half: its rig (kayakRig.ts) on the page's SimCore, and the
 * camera on the hull once a frame. No `useFrame` here steps gameplay.
 */
import { useMemo, type RefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import type * as THREE from 'three';
import { VEHICLE_FOLLOW_PRIORITY } from '../../constants/framePriority';
import { usePhysics } from '../../physics/PhysicsStage';
import type { RapierRigidBody } from '../../physics/rapierModule';
import { useVehicleRig } from '../useVehicleHost';
import { createKayakRig, type KayakRig } from './kayakRig';

export function useKayakControls(bodyRef: RefObject<RapierRigidBody | null>, camera: THREE.Camera): KayakRig {
  const { world, rapier } = usePhysics();
  const rig = useMemo(
    () => createKayakRig({ world, rapier, getBody: () => bodyRef.current }),
    [bodyRef, world, rapier],
  );
  useVehicleRig(rig);
  useFrame(() => {
    rig.follow(camera as THREE.PerspectiveCamera);
  }, VEHICLE_FOLLOW_PRIORITY);
  return rig;
}
