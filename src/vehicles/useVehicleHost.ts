/**
 * useVehicleHost.ts — what every vehicle's mount does around its drawing: one body in the page's
 * Rapier world, and the vehicle's rig (vehicleRig.ts) on the page's SimCore.
 */
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref, type RefObject } from 'react';
import { usePhysics } from '../physics/PhysicsStage';
import type { Rapier, RapierPhysicsWorld, RapierRigidBody } from '../physics/rapierModule';
import { runSimCore } from '../sim/core/SimCore';
import type { VehicleRig } from './vehicleRig';

/**
 * This mount's body, made at spawn before any effect or ref handle reads it, and removed with it.
 * Its `userData` lives as long (the runner's step keeps its boot latches there).
 */
export function useVehicleBody(
  createBody: (rapier: Rapier, world: RapierPhysicsWorld) => RapierRigidBody,
  forwardedRef: Ref<unknown>,
): RefObject<RapierRigidBody | null> {
  const bodyRef = useRef<RapierRigidBody>(null);
  const { world, rapier, level } = usePhysics();
  useLayoutEffect(() => {
    const body = createBody(rapier, world);
    bodyRef.current = body;
    const release = level.trackPlayer(body);
    return () => {
      release();
      bodyRef.current = null;
      world.removeRigidBody(body);
    };
  }, [createBody, rapier, world, level]);
  useImperativeHandle(forwardedRef, () => bodyRef.current as RapierRigidBody);
  return bodyRef;
}

/** Step `rig` on the page's SimCore for as long as the vehicle is mounted. */
export function useVehicleRig(rig: VehicleRig): void {
  useEffect(() => rig.mount(runSimCore()), [rig]);
}
