/**
 * KayakVehicle — the third vehicle's host (#659): makes the body, registers the sim systems
 * (useKayakControls), and draws the hull, the paddle, the swimmer and the channel's boulders.
 */
import React, { forwardRef, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type * as THREE from 'three';
import { usePhysics } from '../physics/PhysicsStage';
import type { RapierRigidBody } from '../physics/rapierModule';
import { ParticlePoolMesh } from '../components/CollisionParticles';
import { ParticlePool } from '../components/particlePool';
import { PLAYER_SPAWN } from '../constants/game';
import { useAssetInstance } from '../assets/useAssetInstance';
import { requestAsset } from '../assets/AssetRegistry';
import { createKayakBody } from './KayakVehicle/kayakBody';
import { buildKayakHullPrimitive, KayakBoulders, KayakPaddle } from './KayakVehicle/kayakVisual';
import { useKayakControls } from './KayakVehicle/useKayakControls';
import { subscribeKayakCues } from './KayakVehicle/kayakCues';
import { kayakRunState } from './KayakVehicle/kayakState';
import { SwimmerFigure } from './swimmer/SwimmerFigure';

/** Collision bursts at once (the raft's pool is bigger: it also throws foam). */
const PARTICLES = 96;

/** Start the authored hull's pack load (kayakVehicleChunk calls it when this chunk lands). */
export function prefetchKayakHull(): void {
  requestAsset('kayak.hull.default');
  requestAsset('kayak.paddle.default');
}

const KayakVehicle = forwardRef((_props, forwardedRef) => {
  const bodyRef = useRef<RapierRigidBody>(null);
  const { world, rapier, level } = usePhysics();
  // Before every effect that reads the ref: the body is this mount's, made at spawn.
  useLayoutEffect(() => {
    const body = createKayakBody(rapier, world);
    bodyRef.current = body;
    const release = level.trackPlayer(body);
    return () => {
      release();
      bodyRef.current = null;
      world.removeRigidBody(body);
    };
  }, [rapier, world, level]);
  React.useImperativeHandle(forwardedRef, () => bodyRef.current as RapierRigidBody);

  const visualRef = useRef<THREE.Group>(null);
  // The hull onto its body after SimCore, with the edge and any roll on top (the body never leans).
  useFrame(() => {
    const body = bodyRef.current;
    const group = visualRef.current;
    if (!body || !group) return;
    group.position.copy(body.translation());
    group.quaternion.copy(body.rotation() as THREE.Quaternion);
    const k = kayakRunState();
    group.rotateZ(-(k.edge + k.roll.lean));
  }, -89);

  const hull = useAssetInstance('kayak.hull.default', buildKayakHullPrimitive, { castShadow: true, receiveShadow: true });
  const { camera } = useThree();
  const [particles] = useState(() => new ParticlePool(PARTICLES));
  useEffect(() => subscribeKayakCues(particles), [particles]);
  const { kayak, swimmer } = useKayakControls(bodyRef, camera);

  return (
    <group>
      <group ref={visualRef} position={PLAYER_SPAWN.position}>
        <primitive object={hull.object} />
        <KayakPaddle />
      </group>
      <KayakBoulders system={kayak} />
      <ParticlePoolMesh pool={particles} />
      <SwimmerFigure system={swimmer} />
    </group>
  );
});

export default KayakVehicle;
