/**
 * vehicleRigs.ts — how a headless run mounts each vehicle (vehicles/registry.ts, #659 A): its
 * body, its SimCore systems in the page's order, and the camera follow its host does once a
 * frame. The page's side of the same table is experience/VehicleMount.tsx.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import type * as THREE from 'three';
import { createRunnerBody } from '../../vehicles/RunnerVehicle/runnerBody';
import { createRunnerSimSystem } from '../../vehicles/RunnerVehicle/runnerSimSystem';
import type { createRunnerPhysicsState } from '../../vehicles/RunnerVehicle/hooks/runnerPhysicsState';
import { syncRunnerCamera } from '../../vehicles/RunnerVehicle/runnerCameraSync';
import { createRaftBody } from '../../vehicles/RaftVehicle/raftBody';
import { createRaftSimSystem, type RaftSimSystem } from '../../vehicles/RaftVehicle/raftSimSystem';
import { createRaftCameraState, syncRaftCamera } from '../../vehicles/RaftVehicle/raftCameraSync';
import { createKayakBody, kayakBoulderSolid } from '../../vehicles/KayakVehicle/kayakBody';
import { createKayakSimSystem, type KayakRapierBody, type KayakSimSystem } from '../../vehicles/KayakVehicle/kayakSimSystem';
import { createKayakCameraState, syncKayakCamera } from '../../vehicles/KayakVehicle/kayakCameraSync';
import { kayakRunState } from '../../vehicles/KayakVehicle/kayakState';
import { swimmerWorldBinding } from '../../vehicles/swimmer/swimmerBody';
import { createSwimmerSimSystem, type SwimmerSimSystem } from '../../vehicles/swimmer/swimmerSimSystem';
import type { ShelfTrigger } from '../../vehicles/utils/shelfLaunch';
import { getComfort } from '../../systems/settings/comfortRuntime';
import type { SimCore } from '../core/SimCore';
import type { Rapier, RapierPhysicsWorld, RapierRigidBody } from '../../physics/rapierModule';
import type { RapierBody, RapierNamespace, RapierWorld } from '../../physics/rapierTypes';
import type { WatershedNativeModule } from '../../systems/water/wasmAbi';
import type { VehicleKind } from '../../vehicles/vehicleKind';
import { assertNever } from '../../utils/assertNever';

export const HEADLESS_BODY: Record<VehicleKind, typeof createRunnerBody> = {
  runner: createRunnerBody,
  raft: createRaftBody,
  kayak: createKayakBody,
};

export interface HeadlessVehicleDeps {
  sim: SimCore;
  world: RapierPhysicsWorld;
  rapier: Rapier;
  body: RapierRigidBody;
  camera: THREE.PerspectiveCamera;
  native: WatershedNativeModule;
  runnerState: ReturnType<typeof createRunnerPhysicsState>;
  /** The waterfall shelf's trigger (the runner's and the raft's launch), set as segment 14 spawns. */
  shelfTriggerRef: { current: ShelfTrigger | null };
}

export interface HeadlessVehicle {
  readonly raft: RaftSimSystem | null;
  readonly kayak: KayakSimSystem | null;
  /** Capsize, swim, reboard, portage (#624 A), on a floating vehicle. */
  readonly swimmer: SwimmerSimSystem | null;
  /** The host's camera follow, once a frame after SimCore. */
  follow(): void;
  dispose(): void;
}

function mountRunner(d: HeadlessVehicleDeps): HeadlessVehicle {
  const body = d.body as unknown as RapierBody;
  d.sim.register(
    createRunnerSimSystem({
      world: d.world as unknown as RapierWorld,
      rapier: d.rapier as unknown as RapierNamespace,
      getBody: () => body,
      camera: d.camera,
      vehicleState: d.runnerState,
      shelfLaunchFiredRef: { current: false },
      shelfTriggerRef: d.shelfTriggerRef,
    }),
  );
  return {
    raft: null,
    kayak: null,
    swimmer: null,
    // Once its step reached the camera stage.
    follow: () => {
      if (d.runnerState.stepScratch.followCamera) syncRunnerCamera(d.camera, body, d.runnerState);
    },
    dispose: () => {},
  };
}

function mountRaft(d: HeadlessVehicleDeps): HeadlessVehicle {
  const body = d.body as unknown as RapierBody;
  const raft = createRaftSimSystem({
    getBody: () => body,
    shelfLaunchFiredRef: { current: false },
    shelfTriggerRef: d.shelfTriggerRef,
    worker: null,
  });
  // mountRaftSession: the tipping reset's first safe position is the spawn.
  raft.state.tippingState.current.lastSafePosition.copy(d.body.translation());
  d.sim.register(raft);
  const swimmer = createSwimmerSimSystem(swimmerWorldBinding(d.rapier, d.world, () => body));
  d.sim.register(swimmer);
  const cameraState = createRaftCameraState();
  return {
    raft,
    kayak: null,
    swimmer,
    // Every frame (useRaftControls' useFrame).
    follow: () => syncRaftCamera(d.camera, swimmer.swimmer() ?? body, cameraState, getComfort()),
    dispose: () => {},
  };
}

function mountKayak(d: HeadlessVehicleDeps): HeadlessVehicle {
  const body = d.body as unknown as KayakRapierBody;
  const kayak = createKayakSimSystem({
    getBody: () => body,
    addBoulder: (boulder) => kayakBoulderSolid(d.rapier, d.world, boulder),
  });
  d.sim.register(kayak);
  const swimmer = createSwimmerSimSystem({
    ...swimmerWorldBinding(d.rapier, d.world, () => body),
    takeOverboard: () => kayak.takeOverboard(),
  });
  d.sim.register(swimmer);
  const cameraState = createKayakCameraState();
  return {
    raft: null,
    kayak,
    swimmer,
    follow: () => {
      const swimming = swimmer.swimmer();
      syncKayakCamera(d.camera, swimming ?? body, cameraState, swimming ? null : kayakRunState(), getComfort());
    },
    dispose: () => {
      kayak.dispose();
      swimmer.dispose();
    },
  };
}

/** Mount `kind`'s systems on the run's core (one vehicle is mounted at a time, as on the page). */
export function mountHeadlessVehicle(kind: VehicleKind, deps: HeadlessVehicleDeps): HeadlessVehicle {
  switch (kind) {
    case 'runner':
      return mountRunner(deps);
    case 'raft':
      return mountRaft(deps);
    case 'kayak':
      return mountKayak(deps);
    default:
      return assertNever(kind, 'vehicle kind');
  }
}
