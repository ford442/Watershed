import React, { useRef, useEffect, useLayoutEffect, forwardRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { usePhysics } from '../physics/PhysicsStage';
import type { RapierRigidBody } from '../physics/rapierModule';
import * as THREE from 'three';
import { ParticlePoolMesh } from '../components/CollisionParticles';
import { PLAYER_SPAWN } from '../constants/game';
import { useRaftPhysicsState } from './RaftVehicle/hooks/useRaftPhysicsState';
import { useRaftControls } from './RaftVehicle/hooks/useRaftControls';
import { subscribeRaftCues } from './RaftVehicle/raftCues';
import { useAssetInstance } from '../assets/useAssetInstance';
import { requestAsset } from '../assets/AssetRegistry';
import { createRaftBody } from './RaftVehicle/raftBody';
import { buildRaftHullPrimitive } from './RaftVehicle/raftHull';
import { RaftPaddles, useRaftHullDryColor } from './RaftVehicle/RaftCosmetics';
import { SwimmerFigure } from './swimmer/SwimmerFigure';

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
  React.useImperativeHandle(forwardedRef, () => bodyRef.current as RapierRigidBody);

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
  const mount = useRaftPhysicsState();
  const { foamParticles, shedParticles, collisionParticles } = mount;
  // Sounds, shake and collision bursts from the step's cues (#556 A).
  useEffect(() => subscribeRaftCues(collisionParticles), [collisionParticles]);

  // Waterfall launch-shelf: the one-shot flag (the trigger is on the segment's frame).
  const shelfLaunchFiredRef = useRef(false);

  const { tippingState } = mount.physics;
  useEffect(() => {
    if (bodyRef.current) tippingState.current.lastSafePosition.copy(bodyRef.current.translation());
  }, [tippingState, world]);

  const swimmer = useRaftControls({
    bodyRef,
    camera,
    mount,
    hullTintRef,
    shelfLaunchFiredRef,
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
