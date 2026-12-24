/**
 * rapierModule.ts — the one place `src/` names the Rapier package (#657).
 *
 * The page, the raft's Rapier worker, a headless run and the tests all take the
 * module from here, so they cannot end up on two builds of the solver.
 */
import RAPIER from '@dimforge/rapier3d-compat';

export type Rapier = typeof RAPIER;
export type RapierRigidBody = RAPIER.RigidBody;
export type RapierCollider = RAPIER.Collider;
export type RapierColliderDesc = RAPIER.ColliderDesc;
export type RapierPhysicsWorld = RAPIER.World;
export type RapierEventQueue = RAPIER.EventQueue;

// run-state: session — one module instance per thread
let ready: Promise<Rapier> | null = null;

/** The initialised module (once per thread). */
export function loadRapier(): Promise<Rapier> {
  ready ??= RAPIER.init().then(() => RAPIER);
  return ready;
}
