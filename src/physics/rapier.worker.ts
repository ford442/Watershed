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
import { RAFT } from '../constants/game';
import {
  DEFAULT_RAFT_WORKER_INIT,
  RAPIER_WORKER_PROTOCOL_VERSION,
  type LevelMirrorCommand,
  type RapierWorkerCommand,
  type RapierWorkerInitPayload,
  type RapierWorkerResponse,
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
import {
  addSegmentBodies,
  removeSegmentBodies,
  removeSegmentBody,
  setSegmentFloor,
  writeDebrisStates,
  type SegmentBodies,
} from './levelWorld/levelBodies';
import { readPlan } from './levelWorld/planFormat';
import { loadRapier, type Rapier, type RapierPhysicsWorld, type RapierRigidBody } from './rapierModule';

// run-state: session — worker-local: the worker is its page's, one run in shape
let rapier: Rapier | null = null;
// run-state: session — worker-local
let world: RapierPhysicsWorld | null = null;
// run-state: session — worker-local
let raftBody: RapierRigidBody | null = null;
// run-state: session — worker-local
let hullLink: HullLinkClient | null = null;
/** The main thread's level, by segment id (levelMirror.ts). */
// run-state: session — worker-local
const level = new Map<number, SegmentBodies>();

const ctx = self as DedicatedWorkerGlobalScope;

const vec3 = (value: Vec3Tuple) => ({ x: value[0], y: value[1], z: value[2] });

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

const applyLevelChange = (change: LevelMirrorCommand): void => {
  if (!rapier || !world) throw new Error('Rapier worker has not been initialized');
  if (change.type === 'add') {
    const plan = readPlan(change.plan);
    if (!plan) throw new Error('Rapier worker got a buffer that is no physics plan');
    const previous = level.get(plan.segmentId);
    if (previous) removeSegmentBodies(world, previous);
    level.set(plan.segmentId, addSegmentBodies(rapier, world, plan, change.floor));
    return;
  }
  const segment = level.get(change.segmentId);
  if (!segment) return;
  if (change.type === 'floor') setSegmentFloor(rapier, world, segment, change.floor);
  else if (change.type === 'drop') removeSegmentBody(world, segment, change.index);
  else {
    removeSegmentBodies(world, segment);
    level.delete(change.segmentId);
  }
};

const initWorld = async (payload: RapierWorkerInitPayload = {}) => {
  rapier = await loadRapier();

  const raft = {
    ...DEFAULT_RAFT_WORKER_INIT.raft!,
    ...(payload.raft ?? {}),
  };
  const gravity = payload.gravity ?? DEFAULT_RAFT_WORKER_INIT.gravity!;

  world?.free?.();
  world = new rapier.World(vec3(gravity));
  level.clear();

  const [px, py, pz] = raft.position!;
  const [hx, hy, hz] = raft.halfExtents!;
  const bodyDesc = rapier.RigidBodyDesc.dynamic()
    .setTranslation(px, py, pz)
    .setLinearDamping(raft.linearDamping!)
    .setAngularDamping(raft.angularDamping!);

  raftBody = world.createRigidBody(bodyDesc);
  world.createCollider(
    rapier.ColliderDesc.cuboid(hx, hy, hz)
      .setMass(raft.mass!)
      .setRestitution(RAFT.HULL_RESTITUTION)
      .setFriction(RAFT.HULL_FRICTION)
      .setFrictionCombineRule(rapier.CoefficientCombineRule.Min),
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
  debris?: Float32Array | null,
): WaterForceDiagnostics | undefined => {
  if (!world) throw new Error('Rapier worker has not been initialized');
  if (!raftBody) throw new Error('Rapier worker raft body is missing');

  if (debris) writeDebrisStates(level, debris);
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
 * Commands run strictly in arrival order. INIT awaits Rapier's wasm, and the
 * main thread streams the level as it goes live — without this queue a LEVEL
 * posted during INIT would throw "not initialized" (#465 C2).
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
        const diagnostics = stepWorld(command.delta, command.impulses ?? [], command.waterForce, command.debris);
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
      case 'LEVEL':
        applyLevelChange(command.change);
        respond({ id: command.id, type: 'ACK', latencyMs: telemetryNowMs() - receivedAt });
        return;
      case 'CONNECT_SIM':
        hullLink?.close();
        hullLink = createHullLinkClient(command.port as unknown as RapierHullPort);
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
