import React, { useRef, useEffect, useMemo, useState, forwardRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { usePhysics } from '../physics/PhysicsStage';
import type { RapierRigidBody } from '../physics/rapierModule';
import { createRunnerBody } from './RunnerVehicle/runnerBody';
import * as THREE from 'three';
import { COLLISION_PARTICLE_CAPACITY, ParticlePoolMesh } from '../components/CollisionParticles';
import { ParticlePool } from '../components/particlePool';
import { createRunnerPhysicsState } from './RunnerVehicle/hooks/runnerPhysicsState';
import { subscribeRunnerCues } from './RunnerVehicle/runnerCues';
import { createRunnerRig } from './RunnerVehicle/runnerRig';
import { updateRunnerFovKick } from './RunnerVehicle/runnerFovKick';
import { useVehicleBody, useVehicleRig } from './useVehicleHost';
import { useGameStore } from '../systems/GameState';
import { liveSetPieceAt } from '../systems/map/liveChunkManager';
import { VEHICLE_FOLLOW_PRIORITY } from '../constants/framePriority';
import { gameEvents } from '../systems/events/GameEvents';
import { queryFlags } from '../config/queryFlags';

const isNoPointerLock = queryFlags().noPointerLock;

function HeadlessPlayerMarker({ bodyRef }: { bodyRef: React.RefObject<RapierRigidBody | null> }) {
  const meshRef = useRef<THREE.Mesh>(null);
  useFrame(() => {
    if (meshRef.current && bodyRef.current) {
      const pos = bodyRef.current.translation();
      meshRef.current.position.set(pos.x, pos.y, pos.z);
    }
  });
  return (
    <mesh ref={meshRef}>
      <sphereGeometry args={[2.5, 16, 16]} />
      <meshBasicMaterial color="#ff2a6d" />
    </mesh>
  );
}

/** The FOV kick's argument object, rewritten per frame (#521 D). */
// run-state: scratch — written before every read, inside one call
const fovArgs = {} as Parameters<typeof updateRunnerFovKick>[0];

const RunnerVehicle = forwardRef((props, forwardedRef) => {
  const bodyRef = useVehicleBody(createRunnerBody, forwardedRef);
  const { world, rapier } = usePhysics();
  // The runner is first-person: R3F's default camera is a PerspectiveCamera.
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const [state] = useState(createRunnerPhysicsState);
  const rig = useMemo(
    () => createRunnerRig({ world, rapier, getBody: () => bodyRef.current, camera }, state),
    [world, rapier, bodyRef, camera, state],
  );
  const { collisionState } = state;
  // Collision bursts: presentation, fed by the step's `vehicle-impact` cue (#556 A).
  const [particles] = useState(() => new ParticlePool(COLLISION_PARTICLE_CAPACITY));
  useEffect(() => subscribeRunnerCues(particles), [particles]);

  useEffect(() => {
    // Footstep timbre follows the biome (audio).
    const offBiomeChange = gameEvents.on('biome-change', ({ biome }) => {
      collisionState.current.currentBiome = biome;
    });

    return offBiomeChange;
    // collisionState is created once per mount (useRunnerPhysicsState's lazy state).
  }, [collisionState]);

  // The step is SimCore's `vehicle-runner` system for this mount (#556 A): it
  // runs at the fixed sim step with the hub's frame, not in a useFrame.
  useVehicleRig(rig);

  // The camera onto the body and the speed FOV kick, once per frame where the
  // step used to run (and, as there, only after a step that reached its camera stage).
  useFrame((_frame, delta) => {
    const body = bodyRef.current;
    if (!body || !rig.follow(camera)) return;
    const fa = fovArgs;
    fa.camera = camera;
    fa.vel = body.linvel();
    fa.dt = delta;
    fa.fovState = state.fovState;
    fa.inWaterfall = liveSetPieceAt(useGameStore.getState().currentSegmentIndex).kind === 'waterfall';
    updateRunnerFovKick(fa);
  }, VEHICLE_FOLLOW_PRIORITY);

  return (
    <>
      {isNoPointerLock && <HeadlessPlayerMarker bodyRef={bodyRef} />}
      
      {/* Collision particle effects (stepped and drawn in useFrame, not by re-render) */}
      <ParticlePoolMesh pool={particles} />
    </>
  );
});

export default RunnerVehicle;
