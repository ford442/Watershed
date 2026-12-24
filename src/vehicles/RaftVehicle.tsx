import React, { useRef, useEffect, useLayoutEffect, forwardRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { usePhysics } from '../physics/PhysicsStage';
import type { LevelPhysicsWorld } from '../physics/levelWorld/LevelPhysicsWorld';
import type { RapierRigidBody } from '../physics/rapierModule';
import type { RapierBody } from '../physics/rapierTypes';
import * as THREE from 'three';
import { ParticlePoolMesh } from '../components/CollisionParticles';
import { PLAYER_SPAWN } from '../constants/game';
import { createRapierWorkerProxy } from '../physics/createRapierWorkerProxy';
import { buildRaftWorkerWaterForceConfig } from '../physics/physicsWorkerConfig';
import { computeHullMirrorForce } from '../physics/hullMirrorForce';
import { getVehicleWaterLevel } from '../systems/water/vehicleWaterDatum';
import {
  getPhysicsWorkerTickParams,
  setPhysicsWorkerActive,
  setPhysicsWorkerDecision,
  setPhysicsWorkerDiagnostics,
} from '../physics/physicsWorkerRegistry';
import type { RapierWorkerProxy } from '../physics/RapierWorkerProxy';
import type { Vec3Tuple, WorkerRaftState } from '../physics/rapierWorkerProtocol';
import { resolvePhysicsWorker } from '../utils/physicsWorkerFlag';
import { linkPhysicsToSim } from '../sim/linkPhysicsToSim';
import { startRaftWorkerSession, type RaftWorkerSession } from './RaftVehicle/raftWorkerSession';
import { useSettingsStore } from '../systems/settings/useSettingsStore';
import { WATER_PHYSICS } from '../constants/waterPhysics';
import { useRaftPhysicsState } from './RaftVehicle/hooks/useRaftPhysicsState';
import type { TippingState } from './RaftVehicle/constants';
import { useRaftControls } from './RaftVehicle/hooks/useRaftControls';
import type { RaftWorkerLink } from './RaftVehicle/raftSimSystem';
import { subscribeRaftCues } from './RaftVehicle/raftCues';
import { computeShelfTrigger } from './utils/shelfLaunch';
import { gameEvents } from '../systems/events/GameEvents';
import { setDebugTap } from '../debug/debugTaps';
import { useAssetInstance } from '../assets/useAssetInstance';
import { requestAsset } from '../assets/AssetRegistry';
import { createRaftBody } from './RaftVehicle/raftBody';
import { raftHandle } from './RaftVehicle/raftHandle';
import { buildRaftHullPrimitive } from './RaftVehicle/raftHull';
import { RaftPaddles, useRaftHullDryColor } from './RaftVehicle/RaftCosmetics';
import { SwimmerFigure } from './swimmer/SwimmerFigure';
import type { QuatLike, Vec3Like } from '../physics/rapierTypes';

/** Mirror the worker's post-step raft state onto the main-thread body. */
function syncBodyFromWorkerState(body: RapierBody | null, workerState: WorkerRaftState | null) {
  if (!body || !workerState) return;
  const [px, py, pz] = workerState.position;
  const [rx, ry, rz, rw] = workerState.rotation;
  const [vx, vy, vz] = workerState.velocity;
  const [avx, avy, avz] = workerState.angularVelocity;
  body.setTranslation({ x: px, y: py, z: pz }, true);
  body.setRotation({ x: rx, y: ry, z: rz, w: rw }, true);
  body.setLinvel({ x: vx, y: vy, z: vz }, true);
  body.setAngvel({ x: avx, y: avy, z: avz }, true);
}

/** Put the worker's raft at a pose (#624 A); the body mirrors the answer. */
function setRaftWorkerPose(refs: Pick<RaftWorkerStepRefs, 'bodyRef' | 'workerProxyRef' | 'workerReadyRef'>, pos: Vec3Like, rot: QuatLike): void {
  const proxy = refs.workerProxyRef.current;
  if (!proxy || !refs.workerReadyRef.current) return;
  proxy.setPose([pos.x, pos.y, pos.z], [rot.x, rot.y, rot.z, rot.w]).then((state) => {
    syncBodyFromWorkerState(refs.bodyRef.current, state);
  }).catch((error) => {
    if (refs.workerProxyRef.current === proxy) console.warn('[RaftVehicle] Rapier worker pose failed', error);
  });
}

/** The refs the worker step reads (one raft's; the component builds it per render). */
interface RaftWorkerStepRefs {
  bodyRef: { current: RapierBody | null };
  workerProxyRef: { current: RapierWorkerProxy | null };
  workerReadyRef: { current: boolean };
  workerStepPendingRef: { current: boolean };
  getR3fState: () => { clock: { elapsedTime: number } };
  level: LevelPhysicsWorld;
}

/**
 * Post one physics step to the Rapier worker (one in flight at a time). `delta` is
 * SimCore's step: game speed (#558 D.1) is already in how often it steps.
 */
function stepRaftWorker(refs: RaftWorkerStepRefs, body: RapierBody, delta: number, impulses: Vec3Tuple[]) {
  const proxy = refs.workerProxyRef.current;
  if (!proxy || !refs.workerReadyRef.current || refs.workerStepPendingRef.current) return;

  refs.workerStepPendingRef.current = true;
  const tickParams = getPhysicsWorkerTickParams();
  const waterForceConfig = buildRaftWorkerWaterForceConfig(
    tickParams,
    refs.getR3fState().clock.elapsedTime,
    true,
  );
  // The TS mirror for the state this step starts from (the body mirrors the
  // worker's last post-step state). The worker applies it only when the hull
  // link has no fresh sim-worker force (#467).
  const waterForce = {
    ...waterForceConfig,
    mirror: computeHullMirrorForce(
      { position: body.translation(), velocity: body.linvel() },
      waterForceConfig,
      getVehicleWaterLevel(),
    ),
  };

  proxy.step(delta, { impulses, waterForce, debris: refs.level.debrisStates() }).then(({ state: workerState, waterForce: diagnostics }) => {
    if (workerState) syncBodyFromWorkerState(refs.bodyRef.current, workerState);
    if (diagnostics) {
      setPhysicsWorkerDiagnostics(diagnostics);
      if (import.meta.env.DEV) {
        setDebugTap('physicsWorker', {
          simLinked: proxy.isSimLinked,
          waterForce: diagnostics,
          tickOrder: [
            'take-sim-hull-force (or the main thread\'s TS mirror force)',
            'apply-impulses',
            'rapier-step',
            'post-hull-to-sim',
            'post-snapshot',
          ],
        });
      }
    }
  }).catch((error) => {
    // A step in flight when the session stops rejects with "disposed".
    if (refs.workerProxyRef.current === proxy) console.warn('[RaftVehicle] Rapier worker step failed', error);
  }).finally(() => {
    refs.workerStepPendingRef.current = false;
  });
}

/** What the mount effect wires: the body, the worker refs, and the shelf / biome listeners' targets. */
interface RaftSessionMount {
  bodyRef: { current: RapierBody | null };
  level: LevelPhysicsWorld;
  useWorkerPhysics: boolean;
  workerProxyRef: { current: RapierWorkerProxy | null };
  workerReadyRef: { current: boolean };
  workerStepPendingRef: { current: boolean };
  tippingState: { current: TippingState };
  shelfSpawnPointRef: { current: { x: number; y: number; z: number } | null };
  shelfTriggerRef: { current: ReturnType<typeof computeShelfTrigger> };
}

/**
 * Mount: start the worker session (when enabled) and
 * the biome / shelf listeners. Returns the unmount cleanup.
 */
function mountRaftSession(m: RaftSessionMount): () => void {
  let workerSession: RaftWorkerSession<RapierWorkerProxy> | null = null;
  if (m.bodyRef.current) {
    // The main-thread body owns the raft until the worker session is ready:
    // the worker world is the streamed level, so it waits for the track (#465 C2).
    if (m.useWorkerPhysics) {
      workerSession = startRaftWorkerSession({
        createProxy: createRapierWorkerProxy,
        level: m.level,
        raft: {
          halfExtents: [WATER_PHYSICS.RAFT_WIDTH * 0.5, WATER_PHYSICS.RAFT_HEIGHT * 0.5, WATER_PHYSICS.RAFT_LENGTH * 0.5],
          mass: WATER_PHYSICS.RAFT_BODY_MASS,
          linearDamping: WATER_PHYSICS.LINEAR_DAMPING,
          angularDamping: WATER_PHYSICS.ANGULAR_DAMPING,
        },
        getRaftPosition: () => {
          const t = m.bodyRef.current?.translation?.();
          return t ? [t.x, t.y, t.z] : [...PLAYER_SPAWN.position];
        },
        linkSim: linkPhysicsToSim,
        onReady: (proxy) => {
          m.workerProxyRef.current = proxy;
          m.workerReadyRef.current = true;
          setPhysicsWorkerActive(true);
          // The page's raft kept moving while the worker started (or was teleported,
          // respawned): the worker takes over from where it is now, not from INIT's pose.
          const body = m.bodyRef.current;
          if (body) setRaftWorkerPose(m, body.translation(), body.rotation());
        },
        onFallback: (error) => {
          console.warn('[RaftVehicle] Rapier worker init failed; using main-thread physics', error);
          m.workerReadyRef.current = false;
          setPhysicsWorkerActive(false);
        },
      });
    }
    m.tippingState.current.lastSafePosition.copy(m.bodyRef.current.translation());
  }

  const offSegmentSpawn = gameEvents.on('segment-spawn', ({ segmentIndex, spawnPoint }) => {
    if (segmentIndex === 14) {
      m.shelfSpawnPointRef.current = spawnPoint;
      m.shelfTriggerRef.current = computeShelfTrigger(spawnPoint);
    }
  });

  return () => {
    offSegmentSpawn();
    if (workerSession) {
      workerSession.stop();
      if (m.workerProxyRef.current === workerSession.proxy) m.workerProxyRef.current = null;
    }
    m.workerReadyRef.current = false;
    m.workerStepPendingRef.current = false;
    setPhysicsWorkerActive(false);
    setPhysicsWorkerDiagnostics(null);
  };
}

/**
 * Default-on: the worker runs unless the browser can't host it, the player
 * turned it off, or ?physicsWorker=0 is set. Read once per mount — switching
 * mid-session would strand the Rapier body between two authorities.
 */
function useRaftWorkerDecision(): boolean {
  const physicsWorkerPreference = useSettingsStore((s) => s.physicsWorker);
  const workerDecision = React.useMemo(
    () => resolvePhysicsWorker({ preference: physicsWorkerPreference }),
    [physicsWorkerPreference],
  );
  const useWorkerPhysics = workerDecision.enabled;

  useEffect(() => {
    setPhysicsWorkerDecision(workerDecision.enabled, workerDecision.reason);
  }, [workerDecision]);

  return useWorkerPhysics;
}

/** Start the authored hull's pack load (raftVehicleChunk calls it when this chunk lands). */
export function prefetchRaftHull(): void {
  requestAsset('raft.hull.default');
}

const RaftVehicle = forwardRef((props, forwardedRef) => {
  const bodyRef = useRef<RapierRigidBody>(null);
  const { world, rapier, level } = usePhysics();
  // Before every effect that reads the ref: the body is this mount's, made at spawn.
  useLayoutEffect(() => {
    const body = createRaftBody(rapier, world);
    bodyRef.current = body;
    const release = level.trackPlayer(body);
    return () => {
      release();
      bodyRef.current = null;
      world.removeRigidBody(body);
    };
  }, [rapier, world, level]);
  const visualRef = useRef<THREE.Group>(null);
  // The hull onto its body, right after SimCore (−90) stepped it.
  useFrame(() => {
    const body = bodyRef.current;
    if (!body || !visualRef.current) return;
    visualRef.current.position.copy(body.translation());
    visualRef.current.quaternion.copy(body.rotation() as THREE.Quaternion);
  }, -89);
  // Authored hull from the `core` pack once it lands; the primitive boxes until then (#536 A.3).
  const hull = useAssetInstance('raft.hull.default', buildRaftHullPrimitive, { castShadow: true, receiveShadow: true });
  const hullTintRef = useRef<{ material: THREE.MeshStandardMaterial; dryColor: THREE.Color } | null>(null);
  // The Journey's hull finish (#611), when one is equipped: the wet tint darkens from it.
  const dryColor = useRaftHullDryColor(hull.dryColor);
  useEffect(() => {
    hullTintRef.current = hull.tintMaterial ? { material: hull.tintMaterial, dryColor } : null;
    hull.tintMaterial?.color.copy(dryColor);
  }, [hull, dryColor]);
  const { camera } = useThree();
  // R3F's clock: the fixed sim clock under `frameloop="never"` (scripted / replay).
  const getR3fState = useThree((state) => state.get);
  const useWorkerPhysics = useRaftWorkerDecision();

  const workerProxyRef = useRef<RapierWorkerProxy | null>(null);
  const workerReadyRef = useRef(false);
  const workerStepPendingRef = useRef(false);

  const mount = useRaftPhysicsState();
  const { foamParticles, shedParticles, collisionParticles } = mount;
  // Sounds, shake and collision bursts from the step's cues (#556 A).
  useEffect(() => subscribeRaftCues(collisionParticles), [collisionParticles]);

  // Waterfall launch-shelf v2: cache segment-14 spawn point and one-shot flag.
  const shelfSpawnPointRef = useRef<{ x: number; y: number; z: number } | null>(null);
  const shelfLaunchFiredRef = useRef(false);
  const shelfTriggerRef = useRef<ReturnType<typeof computeShelfTrigger>>(null);

  // The Rapier worker's half of the step (#577 A.1): one link per worker decision,
  // so the SimCore system is registered once per session, not per render.
  const worker = React.useMemo<RaftWorkerLink | null>(() => {
    if (!useWorkerPhysics) return null;
    const refs: RaftWorkerStepRefs = { bodyRef, workerProxyRef, workerReadyRef, workerStepPendingRef, getR3fState, level };
    return {
      ownsBody: () => workerProxyRef.current !== null && workerReadyRef.current,
      step: (body, delta, impulses) => stepRaftWorker(refs, body, delta, impulses),
      setPose: (pos, rot) => setRaftWorkerPose(refs, pos, rot),
    };
  }, [useWorkerPhysics, getR3fState, level]);

  React.useImperativeHandle(forwardedRef, () => raftHandle(bodyRef.current as RapierRigidBody, worker));

  const tippingState = mount.physics.tippingState;
  useEffect(() => mountRaftSession({
    bodyRef, level, useWorkerPhysics, workerProxyRef, workerReadyRef, workerStepPendingRef,
    tippingState, shelfSpawnPointRef, shelfTriggerRef,
    // tippingState is the mount's step state: stable for the mount, so the
    // session still restarts only on a worker decision change.
  }), [useWorkerPhysics, tippingState, level]);

  const swimmer = useRaftControls({
    bodyRef,
    camera,
    mount,
    worker,
    hullTintRef,
    shelfLaunchFiredRef,
    shelfTriggerRef,
  });

  return (
    <group>
      {/* The visual never feeds physics: the colliders are raftBody.ts's, so swapping
          primitive → authored moves nothing. */}
      <group ref={visualRef} position={PLAYER_SPAWN.position}>
        <primitive object={hull.object} />
        <RaftPaddles />

        {/* Bounced-light catch from the water surface — gives the hull a
            believable cool wet-rim glow along the waterline. */}
        <pointLight
          position={[0, -0.15, 0]}
          color="#bcdfff"
          intensity={0.6}
          distance={3}
          decay={2}
        />
      </group>

      {/* Stepped and drawn in useFrame: physics spawns, nothing re-renders (#503 B). */}
      <ParticlePoolMesh pool={foamParticles} opacity={0.85} />
      <ParticlePoolMesh pool={shedParticles} opacity={0.6} />
      <ParticlePoolMesh pool={collisionParticles} />
      <SwimmerFigure system={swimmer} />
    </group>
  );
});

export default RaftVehicle;
