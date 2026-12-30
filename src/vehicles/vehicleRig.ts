/**
 * vehicleRig.ts — what steps a vehicle and moves its camera, in one shape for both of its hosts
 * (#682 C): its mount on the page and a headless run. A vehicle's `create<Kind>Rig` lives in its
 * own folder; the page's mounts call theirs directly (each is its own chunk), a headless run
 * picks a row of rigs.ts.
 */
import type * as THREE from 'three';
import type { Rapier, RapierPhysicsWorld, RapierRigidBody } from '../physics/rapierModule';
import type { SimCore, SimSystem } from '../sim/core/SimCore';

export interface VehicleRigDeps {
  world: RapierPhysicsWorld;
  rapier: Rapier;
  /** The vehicle's body, or null before it exists. */
  getBody(): RapierRigidBody | null;
  /** The camera a first-person step moves relative to. */
  camera: THREE.PerspectiveCamera;
}

export interface VehicleRig {
  /** Register the vehicle's systems, in order; returns what removes them and frees what they hold. */
  mount(sim: SimCore): () => void;
  /** The camera onto the vehicle, once a frame after SimCore. False when it was left alone. */
  follow(camera: THREE.PerspectiveCamera): boolean;
}

/** Register `systems` in order; returns what unregisters them all. */
export function registerAll(sim: SimCore, systems: readonly SimSystem[]): () => void {
  const offs = systems.map((system) => sim.register(system));
  return () => {
    for (const off of offs) off();
  };
}
