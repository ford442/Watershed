import React, { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { WATER_LEVEL } from '../constants/game';
import type { NativeWaterForceConfig, NativeWaterForceResult } from '../systems/water/wasmAbi';
import { createWaterForceBatch, type NativeWaterForceBatch } from '../systems/water/WatershedWasm';
import { getWasm } from '../systems/water/wasmLoader';
import { calculateWaterForceFallback } from '../systems/water/waterForceFallback';
import { setDebugTap } from '../debug/debugTaps';
import { usePhysics } from '../physics/PhysicsStage';
import type { RapierRigidBody } from '../physics/rapierModule';
import type { VehicleRigidBodyRef } from '../experience/types';

const TEST_CONFIG: NativeWaterForceConfig = {
  flowSpeed: 5.2,
  waterLevel: WATER_LEVEL,
  raftMass: 150,
  raftVolume: 1.2,
  dragCoefficient: 0.47,
  frontalArea: 1.05,
  sideArea: 0.7,
  timeSeconds: 0,
  turbulenceStrength: 0.1,
  turbulenceFrequency: 2.4,
};

type Triple = [number, number, number];

/** The flume: two walls and a rock, each `[collider half-extents, position]`. */
const FLUME: ReadonlyArray<readonly [Triple, Triple]> = [
  [[0.25, 1.2, 34], [-4.8, WATER_LEVEL + 0.6, -18]],
  [[0.25, 1.2, 34], [4.8, WATER_LEVEL + 0.6, -18]],
  [[0.9, 0.45, 0.9], [1.8, WATER_LEVEL + 0.15, -18]],
];
const RAFT_HALF_EXTENTS: Triple = [1.0, 0.175, 1.5];

/** Chase-camera target, rewritten each frame (#521 F). */
const _cameraTarget = new THREE.Vector3();

const WasmWaterForceTest = forwardRef<VehicleRigidBodyRef>((_props, forwardedRef) => {
  const bodyRef = useRef<RapierRigidBody | null>(null);
  // One-sample batch: the native force path the game uses (ABI 15 has no single-body export).
  const batchRef = useRef<NativeWaterForceBatch | null>(null);
  const statusRef = useRef<'loading' | 'ready' | 'fallback'>('loading');
  const lastForceRef = useRef<NativeWaterForceResult | null>(null);
  const loggedRef = useRef(false);
  const { camera } = useThree();
  const { rapier, world } = usePhysics();
  const raftRef = useRef<THREE.Group>(null);

  useLayoutEffect(() => {
    const bodies = FLUME.map(([half, at]) => {
      const wall = world.createRigidBody(rapier.RigidBodyDesc.fixed().setTranslation(...at));
      world.createCollider(rapier.ColliderDesc.cuboid(...half), wall);
      return wall;
    });
    const raft = world.createRigidBody(
      rapier.RigidBodyDesc.dynamic().setTranslation(0, WATER_LEVEL + 0.05, -2).setLinearDamping(0.35).setAngularDamping(2.2),
    );
    world.createCollider(rapier.ColliderDesc.cuboid(...RAFT_HALF_EXTENTS), raft);
    bodyRef.current = raft;
    return () => {
      bodyRef.current = null;
      for (const body of [...bodies, raft]) world.removeRigidBody(body);
    };
  }, [rapier, world]);

  // Read once the body mounts (VehicleMount only reads the handle from frames after that).
  useImperativeHandle(forwardedRef, () => bodyRef.current!);

  useEffect(() => {
    let cancelled = false;
    getWasm()
      .then((wasm) => {
        if (cancelled) return;
        batchRef.current = createWaterForceBatch(wasm, 1);
        statusRef.current = 'ready';
      })
      .catch((error) => {
        if (cancelled) return;
        statusRef.current = 'fallback';
        console.warn('[WasmWaterForceTest] using TypeScript fallback', error);
      });

    return () => {
      cancelled = true;
      batchRef.current?.dispose();
      batchRef.current = null;
    };
  }, []);

  useFrame((state, delta) => {
    const body = bodyRef.current;
    if (!body) return;

    const pos = body.translation();
    const vel = body.linvel();
    raftRef.current?.position.copy(pos);
    raftRef.current?.quaternion.copy(body.rotation() as THREE.Quaternion);
    const config = {
      ...TEST_CONFIG,
      timeSeconds: state.clock.elapsedTime,
    };

    const sample = { position: pos, velocity: vel, flowDirection: { x: 0, z: -1 } };
    const batch = batchRef.current;
    let force: NativeWaterForceResult;
    if (batch) {
      batch.setSample(0, sample);
      batch.compute(config);
      force = batch.readResult(0);
    } else {
      force = calculateWaterForceFallback(sample, config);
    }

    lastForceRef.current = force;
    body.applyImpulse({
      x: force.forceX * delta * 0.001,
      y: force.forceY * delta * 0.001,
      z: force.forceZ * delta * 0.001,
    }, true);

    camera.position.lerp(_cameraTarget.set(pos.x + 4, pos.y + 4, pos.z + 8), 0.06);
    camera.lookAt(pos.x, pos.y, pos.z - 4);

    setDebugTap('wasmWaterTest', {
      status: statusRef.current,
      position: { x: pos.x, y: pos.y, z: pos.z },
      velocity: { x: vel.x, y: vel.y, z: vel.z },
      force,
    });

    if (!loggedRef.current && statusRef.current === 'ready') {
      loggedRef.current = true;
      console.info('[WasmWaterForceTest] native force is moving test raft', {
        force,
        position: pos,
      });
    }
  });

  return (
    <group>
      <mesh position={[0, WATER_LEVEL - 0.04, -10]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[18, 80, 1, 1]} />
        <meshStandardMaterial color="#1b83a6" roughness={0.28} metalness={0.05} transparent opacity={0.72} />
      </mesh>

      {FLUME.slice(0, 2).map(([, at], i) => (
        <mesh key={i} position={at} receiveShadow>
          <boxGeometry args={[0.5, 2.4, 68]} />
          <meshStandardMaterial color="#8b5a3c" roughness={0.85} />
        </mesh>
      ))}
      <mesh position={FLUME[2]![1]} castShadow receiveShadow>
        <dodecahedronGeometry args={[1.1, 0]} />
        <meshStandardMaterial color="#5f6468" roughness={0.92} />
      </mesh>

      <group ref={raftRef}>
        <mesh castShadow receiveShadow>
          <boxGeometry args={[2.0, 0.35, 3.0]} />
          <meshStandardMaterial color="#7a4a2a" roughness={0.7} />
        </mesh>
        <mesh position={[0, 0.24, 0]}>
          <boxGeometry args={[1.55, 0.08, 2.35]} />
          <meshStandardMaterial color="#4a2c18" roughness={0.8} />
        </mesh>
      </group>
    </group>
  );
});

export default WasmWaterForceTest;
