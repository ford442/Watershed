/**
 * rigs.ts — every vehicle's body and rig by kind, for a host that takes any of them without its
 * scene: a headless run. All three are loaded together, so the page never imports it (its mounts
 * are vehicleChunks.ts).
 */
import type { Rapier, RapierPhysicsWorld, RapierRigidBody } from '../physics/rapierModule';
import { createKayakBody } from './KayakVehicle/kayakBody';
import { createKayakRig, type KayakRig } from './KayakVehicle/kayakRig';
import { createRaftBody } from './RaftVehicle/raftBody';
import { createRaftRig, type RaftRig } from './RaftVehicle/raftRig';
import { createRunnerBody } from './RunnerVehicle/runnerBody';
import { createRunnerRig, type RunnerRig } from './RunnerVehicle/runnerRig';
import type { VehicleKind } from './vehicleKind';
import type { VehicleRigDeps } from './vehicleRig';

export type AnyVehicleRig = RunnerRig | RaftRig | KayakRig;

interface VehicleRigRow {
  createBody(rapier: Rapier, world: RapierPhysicsWorld): RapierRigidBody;
  createRig(deps: VehicleRigDeps): AnyVehicleRig;
}

export const VEHICLE_RIGS: Readonly<Record<VehicleKind, VehicleRigRow>> = {
  runner: { createBody: createRunnerBody, createRig: (deps) => createRunnerRig(deps) },
  raft: { createBody: createRaftBody, createRig: (deps) => createRaftRig(deps) },
  kayak: { createBody: createKayakBody, createRig: createKayakRig },
};
