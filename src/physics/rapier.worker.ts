/// <reference lib="webworker" />
/**
 * The Rapier worker: rigid bodies only. It does not load watershed_native
 * (#455 Phase B) and computes no water force (#467): the raft's force is the
 * sim worker's, over the hull link (CONNECT_SIM; src/sim/hullLinkProtocol.ts),
 * or — without a fresh one — the TS mirror force the main thread sent with the
 * step (waterForceAuthority.ts pickHullForce). Tick order: physicsWorkerWaterForces.ts.
 */

import { telemetryNowMs } from '../utils/wallClock';
import { traceEnd, traceName, traceStart } from '../debug/trace/traceProbe';
import RAPIER from '@dimforge/rapier3d-compat';
import { RAFT } from '../constants/game';
import {
  DEFAULT_RAFT_WORKER_INIT,
  RAPIER_WORKER_PROTOCOL_VERSION,
  type RapierWorkerCommand,
  type RapierWorkerInitPayload,
  type RapierWorkerResponse,
  type StaticColliderSpec,
  type Vec3Tuple,
  type WaterForceDiagnostics,
  type WaterForceTickConfig,
  type WorkerRaftState,
} from './rapierWorkerProtocol';
import {
  applyImpulseList,
  applyWaterForceImpulse,
  DISABLED_WATER_FORCE,
  PHYSICS_WORKER_IMPULSE_SCALE,
} from './physicsWorkerWaterForces';
import { pickHullForce } from './waterForceAuthority';
import { createHullLinkClient, type HullLinkClient, type RapierHullPort } from './hullLinkClient';
import { createStaticColliderBody } from './staticColliderBody';

// run-state: session — worker-local: the worker is its page's, one run in shape
let world: RAPIER.World | null = null;
// run-state: session — worker-local
let raftBody: RAPIER.RigidBody | null = null;
// run-state: session — worker-local
let rapierReady: Promise<void> | null = null;
// run-state: session — worker-local
let hullLink: HullLinkClient | null = null;
// run-state: session — worker-local
let nextColliderHandle = 1;
// run-state: session — worker-local
const staticColliderBodies = new Map<number, RAPIER.RigidBody>();

const ctx = self as DedicatedWorkerGlobalScope;

const vec3 = (value: Vec3Tuple) => ({ x: value[0], y: value[1], z: value[2] });

const ensureRapier = async () => {
  if (!rapierReady) {
    rapierReady = RAPIER.init();
  }
  await rapierReady;
};

const serializeState = (): WorkerRaftState => {
  if (!raftBody) {
    return {
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      velocity: [0, 0, 0],
      angularVelocity: [0, 0, 0],
    };
  }

  const position = raftBody.translation();
  const rotation = raftBody.rotation();
  const velocity = raftBody.linvel();
  const angularVelocity = raftBody.angvel();

  return {
    position: [position.x, position.y, position.z],
    rotation: [rotation.x, rotation.y, rotation.z, rotation.w],
    velocity: [velocity.x, velocity.y, velocity.z],
    angularVelocity: [angularVelocity.x, angularVelocity.y, angularVelocity.z],
  };
};

const createStaticBody = (collider: StaticColliderSpec) =>
  world ? createStaticColliderBody(RAPIER, world, collider) : null;

const addStaticCollider = (collider: StaticColliderSpec, requestedHandle?: number) => {
  const body = createStaticBody(collider);
  if (!body) throw new Error('Rapier worker has not been initialized');

  const handle = requestedHandle ?? nextColliderHandle++;
  if (staticColliderBodies.has(handle)) {
    removeStaticCollider(handle);
  }
  staticColliderBodies.set(handle, body);
  if (handle >= nextColliderHandle) {
    nextColliderHandle = handle + 1;
  }
  return handle;
};

const removeStaticCollider = (handle: number) => {
  const body = staticColliderBodies.get(handle);
  if (!body || !world) return;
  world.removeRigidBody(body);
  staticColliderBodies.delete(handle);
};

const clearStaticColliders = () => {
  for (const handle of [...staticColliderBodies.keys()]) {
    removeStaticCollider(handle);
  }
};

const initWorld = async (payload: RapierWorkerInitPayload = {}) => {
  await ensureRapier();

  const raft = {
    ...DEFAULT_RAFT_WORKER_INIT.raft!,
    ...(payload.raft ?? {}),
  };
  const gravity = payload.gravity ?? DEFAULT_RAFT_WORKER_INIT.gravity!;
  const staticColliders = payload.staticColliders ?? DEFAULT_RAFT_WORKER_INIT.staticColliders;

  world?.free?.();
  world = new RAPIER.World(vec3(gravity));
  staticColliderBodies.clear();
  nextColliderHandle = 1;

  for (const collider of staticColliders) {
    const handle = nextColliderHandle++;
    const body = createStaticBody(collider);
    if (body) staticColliderBodies.set(handle, body);
  }

  const [px, py, pz] = raft.position!;
  const [hx, hy, hz] = raft.halfExtents!;
  const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
    .setTranslation(px, py, pz)
    .setLinearDamping(raft.linearDamping!)
    .setAngularDamping(raft.angularDamping!);

  raftBody = world.createRigidBody(bodyDesc);
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(hx, hy, hz)
      .setMass(raft.mass!)
      .setRestitution(RAFT.HULL_RESTITUTION)
      .setFriction(RAFT.HULL_FRICTION)
      .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min),
    raftBody,
  );
};

const applyWaterForcesBeforeStep = (
  delta: number,
  waterForce?: WaterForceTickConfig,
): WaterForceDiagnostics | undefined => {
  if (!raftBody || !waterForce) return undefined;

  // The sim worker's force for the state this tick starts from (posted after
  // the previous step); the main thread's TS mirror force when there is none
  // or it is stale. One of the two, never both, never computed here.
  if (!waterForce.enabled) return { ...DISABLED_WATER_FORCE };
  const fromSim = waterForce.simFlow ? hullLink?.latestForce() ?? null : null;
  const picked = pickHullForce(fromSim, waterForce.mirror);
  const diagnostics = picked?.force ?? { ...DISABLED_WATER_FORCE };

  applyWaterForceImpulse(
    raftBody,
    diagnostics,
    delta,
    waterForce.impulseScale ?? PHYSICS_WORKER_IMPULSE_SCALE,
  );

  return diagnostics;
};

/** The Rapier step on the trace timeline (#559 D); water forces and impulses are outside it. */
const WORLD_STEP_SPAN = traceName('world.step');
const STEP_COMMAND_SPAN = traceName('STEP');

const stepWorld = (
  delta: number,
  impulses: Vec3Tuple[] = [],
  waterForce?: WaterForceTickConfig,
): WaterForceDiagnostics | undefined => {
  if (!world) throw new Error('Rapier worker has not been initialized');
  if (!raftBody) throw new Error('Rapier worker raft body is missing');

  const clampedDelta = Math.max(1 / 240, Math.min(delta, 1 / 20));
  const waterDiagnostics = applyWaterForcesBeforeStep(clampedDelta, waterForce);

  if (impulses.length > 0) {
    applyImpulseList(raftBody, impulses);
  }

  world.timestep = clampedDelta;
  const traced = traceStart();
  world.step();
  traceEnd(WORLD_STEP_SPAN, traced);

  if (hullLink && waterForce?.enabled && waterForce.simFlow) {
    hullLink.postHull(serializeState(), waterForce);
  }

  return waterDiagnostics;
};

const respond = (response: RapierWorkerResponse) => {
  ctx.postMessage(response);
};

/**
 * Commands run strictly in arrival order. INIT awaits RAPIER.init(), and the
 * main thread streams segment colliders as they mount — without this queue an
 * ADD_STATIC_COLLIDER posted during INIT would throw "not initialized" (#465 C2).
 */
// run-state: session — worker-local
let commandQueue: Promise<void> = Promise.resolve();

ctx.addEventListener('message', (event: MessageEvent<RapierWorkerCommand>) => {
  const receivedAt = telemetryNowMs();
  const command = event.data;
  if (command.type === 'TRACE_CONNECT') {
    const { port } = command;
    void import('../debug/trace/traceWorkerSide').then((m) => m.attachWorkerTrace(port));
    return;
  }

  const run = async () => {
    switch (command.type) {
      case 'INIT':
        await initWorld(command.payload);
        respond({
          id: command.id,
          type: 'READY',
          state: serializeState(),
          protocolVersion: RAPIER_WORKER_PROTOCOL_VERSION,
          latencyMs: telemetryNowMs() - receivedAt,
        });
        return;
      case 'STEP': {
        const traced = traceStart();
        const diagnostics = stepWorld(command.delta, command.impulses ?? [], command.waterForce);
        traceEnd(STEP_COMMAND_SPAN, traced);
        respond({
          id: command.id,
          type: 'STATE',
          state: serializeState(),
          waterForce: diagnostics,
          latencyMs: telemetryNowMs() - receivedAt,
        });
        return;
      }
      case 'APPLY_IMPULSE':
        if (!raftBody) throw new Error('Rapier worker has not been initialized');
        raftBody.applyImpulse(vec3(command.impulse), command.wake ?? true);
        respond({ id: command.id, type: 'ACK', latencyMs: telemetryNowMs() - receivedAt });
        return;
      case 'SET_POSE': {
        if (!raftBody) throw new Error('Rapier worker has not been initialized');
        const [qx, qy, qz, qw] = command.rotation;
        raftBody.setTranslation(vec3(command.position), true);
        raftBody.setRotation({ x: qx, y: qy, z: qz, w: qw }, true);
        raftBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
        raftBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
        respond({ id: command.id, type: 'STATE', state: serializeState(), latencyMs: telemetryNowMs() - receivedAt });
        return;
      }
      case 'GET_STATE':
        if (!raftBody) throw new Error('Rapier worker has not been initialized');
        respond({ id: command.id, type: 'STATE', state: serializeState(), latencyMs: telemetryNowMs() - receivedAt });
        return;
      case 'ADD_STATIC_COLLIDER': {
        if (!world) throw new Error('Rapier worker has not been initialized');
        const handle = addStaticCollider(command.collider, command.handle);
        respond({ id: command.id, type: 'ACK', handle, latencyMs: telemetryNowMs() - receivedAt });
        return;
      }
      case 'REMOVE_STATIC_COLLIDER':
        removeStaticCollider(command.handle);
        respond({ id: command.id, type: 'ACK', latencyMs: telemetryNowMs() - receivedAt });
        return;
      case 'CONNECT_SIM':
        hullLink?.close();
        hullLink = createHullLinkClient(command.port as unknown as RapierHullPort);
        respond({ id: command.id, type: 'ACK', latencyMs: telemetryNowMs() - receivedAt });
        return;
      case 'CLEAR_STATIC_COLLIDERS':
        clearStaticColliders();
        respond({ id: command.id, type: 'ACK', latencyMs: telemetryNowMs() - receivedAt });
        return;
      default:
        throw new Error(`Unknown Rapier worker command: ${(command as RapierWorkerCommand).type}`);
    }
  };

  commandQueue = commandQueue.then(run).catch((error) => {
    respond({
      id: command.id,
      type: 'ERROR',
      error: error instanceof Error ? error.message : String(error),
      latencyMs: telemetryNowMs() - receivedAt,
    });
  });
});

// Best-effort cleanup if the worker is terminated mid-session.
self.addEventListener('close', () => {
  hullLink?.close();
  hullLink = null;
});

export {};
