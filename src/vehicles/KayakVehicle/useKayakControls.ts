/**
 * useKayakControls — the kayak's host half: registers `vehicle-kayak` and its `vehicle-swimmer`
 * (#624) for the mount, on the page's Rapier world, and follows the hull with the camera once a
 * frame. No `useFrame` here steps gameplay.
 */
import { useEffect, useMemo, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import type * as THREE from 'three';
import { runSimCore } from '../../sim/core/SimCore';
import { usePhysics } from '../../physics/PhysicsStage';
import { getComfort } from '../../systems/settings/comfortRuntime';
import { createSwimmerSimSystem, type SwimmerSimSystem } from '../swimmer/swimmerSimSystem';
import { swimmerWorldBinding } from '../swimmer/swimmerBody';
import { VEHICLE_FOLLOW_PRIORITY } from '../../constants/framePriority';
import { createKayakSimSystem, type KayakRapierBody, type KayakSimSystem } from './kayakSimSystem';
import { createKayakCameraState, syncKayakCamera } from './kayakCameraSync';
import { kayakBoulderSolid } from './kayakBody';
import { kayakRunState } from './kayakState';

export function useKayakControls(
  bodyRef: { current: KayakRapierBody | null },
  camera: THREE.Camera,
): { kayak: KayakSimSystem; swimmer: SwimmerSimSystem } {
  const { world, rapier } = usePhysics();
  const [cameraState] = useState(createKayakCameraState);
  const systems = useMemo(() => {
    const kayak = createKayakSimSystem({
      getBody: () => bodyRef.current,
      addBoulder: (boulder) => kayakBoulderSolid(rapier, world, boulder),
    });
    const swimmer = createSwimmerSimSystem({
      ...swimmerWorldBinding(rapier, world, () => bodyRef.current),
      takeOverboard: () => kayak.takeOverboard(),
    });
    return { kayak, swimmer };
  }, [bodyRef, world, rapier]);

  useEffect(() => {
    const offKayak = runSimCore().register(systems.kayak);
    const offSwimmer = runSimCore().register(systems.swimmer);
    return () => {
      offKayak();
      offSwimmer();
      systems.kayak.dispose();
      systems.swimmer.dispose();
    };
  }, [systems]);

  useFrame(() => {
    const body = bodyRef.current;
    if (!body) return;
    const swimming = systems.swimmer.swimmer();
    syncKayakCamera(camera, swimming ?? body, cameraState, swimming ? null : kayakRunState(), getComfort());
  }, VEHICLE_FOLLOW_PRIORITY);

  return systems;
}
