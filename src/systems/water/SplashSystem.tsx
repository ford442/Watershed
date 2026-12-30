/**
 * SplashSystem — sole player/raft water-contact VFX owner.
 *
 * Entry/exit splash arcs, rate-limited cruise splash, foam trail, raft mist crown,
 * and raft bow-wave. On a node renderer that can run compute (#595 A.1 — every
 * production session) the particles are GPU fields (`createSplashGpu`,
 * rendering/compute/particleRecipes.ts): a spawn is one burst, and nothing is
 * integrated or uploaded per particle. Without compute (a test double) spawn and
 * integrate stay in JS ParticlePool objects. Caps from LOD.
 *
 * It draws; it decides nothing the hull can feel. When a body entered or left
 * the water or shed foam is SimCore's `splash` (splashSimSystem.ts, registered
 * here), which disturbs the field and says so with `water-contact`.
 */

import React, { useRef, useEffect, useCallback, useMemo } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { SPLASH_FRAME_PRIORITY } from '../../constants/framePriority';
import { ParticlePool, VFXParticle, FoamParticle, MistParticle } from '../pools/ParticlePool';
import { useBiomeSelector } from '../biome/BiomeSystem';
import { useLOD } from '../lod/LODManager';
import {
  CRUISE_COOLDOWN,
  CRUISE_MIN_SPEED,
  cruiseSplashCount,
  entryExitSplashCount,
  foamTrailCount,
  mistSpawnCount,
  raftSubmergedRatio,
} from './splashSpawnMath';
import { createSplashSimSystem } from './splashSimSystem';
import { gameEvents } from '../events/GameEvents';
import { materialUniformBag } from '../../materials/materialUniformBag';
import { NonEmptyInstancedMesh } from '../../rendering/instancing/NonEmptyInstancedMesh';
import { RaftBowWave } from './RaftBowWave';
import { writeMistInstances, writeSplashFoamInstances } from './splashInstanceWrite';
import { pulse } from '../../input/haptics';
import { createRng } from '../../math/random';
import { runSimCore } from '../../sim/core/SimCore';
import { WATER_LEVEL } from '../../constants/game';
import { useKeyedResources } from '../../hooks/useKeyedResources';
import { useParticleGpu } from '../../rendering/compute/useParticleGpu';
import type { VehicleRigidBodyRef } from '../../experience/types';

/** Spawn origin handed to the pools (they copy it): reused, not a vector per spawn (#521 D). */
// run-state: scratch — written before every read, inside one call
const _spawnAt = new THREE.Vector3();

/** This module's seeded stream (#503 A): draws are reproducible run to run. */
// run-state: session — a visual-only stream (particle counts)
const random = createRng(0xdb562dbf);
interface SplashSystemProps {
  playerRef: React.RefObject<VehicleRigidBodyRef | null>;
  waterLevel?: number;
  flowDirection?: THREE.Vector3;
  /** Surface-flow override for the VFX; unset = the biome palette's (visual) flowSpeed. */
  flowSpeed?: number;
  isRaft?: boolean;
  maxVelocity?: number;
}

const createSplashParticle = (): VFXParticle => new VFXParticle();
const createFoamParticle = (): FoamParticle => new FoamParticle();
const createMistParticle = (): MistParticle => new MistParticle();

const MAX_MIST_INSTANCES = 30;
const PROXIMITY = 1.0;

export const SplashSystem: React.FC<SplashSystemProps> = ({
  playerRef,
  waterLevel = WATER_LEVEL,
  flowDirection = new THREE.Vector3(0, 0, -1),
  flowSpeed: flowSpeedProp,
  isRaft = false,
  maxVelocity = 15,
}) => {
  // Visual only: the palette's foam colour and surface flow (cruise-splash
  // counts, bow wave, mist). The SWE disturbances never read either.
  const foamColor = useBiomeSelector((s) => s.currentBiome.foamColor);
  const paletteFlowSpeed = useBiomeSelector((s) => s.currentBiome.flowSpeed);
  const flowSpeed = flowSpeedProp ?? paletteFlowSpeed;
  const { config: lodConfig } = useLOD();
  const particleDensity = lodConfig.particleDensity;
  const maxInstances = lodConfig.maxParticles;

  const splashPoolRef = useRef<ParticlePool<VFXParticle> | null>(null);
  const foamPoolRef = useRef<ParticlePool<FoamParticle> | null>(null);
  const mistPoolRef = useRef<ParticlePool<MistParticle> | null>(null);

  const instancedMeshRef = useRef<THREE.InstancedMesh>(null);
  const mistMeshRef = useRef<THREE.InstancedMesh>(null);
  const bowWaveMeshRef = useRef<THREE.Mesh | null>(null);
  const dummy = useRef(new THREE.Object3D());
  const timeRef = useRef(0);
  /** Entry and exit win the frame they land in: no cruise splash on top of the arc. */
  const edgeThisFrameRef = useRef(false);
  const cruiseCooldownRef = useRef(0);
  const forwardScratch = useRef(new THREE.Vector3());
  const quatScratch = useRef(new THREE.Quaternion());

  // GPU particle fields (#595 A.1), or null for the JS pools below.
  const gpu = useParticleGpu();
  // One set of fields per capacity, kept: a preset change back compiles nothing.
  // The colour is applied live below, so it is not part of the key.
  const createSplash = useCallback(
    () => gpu!.recipes.createSplashGpu(maxInstances, foamColor),
    [gpu, maxInstances, foamColor],
  );
  const splashGpu = useKeyedResources(gpu, gpu ? String(maxInstances) : null, createSplash);
  useEffect(() => {
    splashGpu?.setFoamColor(foamColor);
  }, [splashGpu, foamColor]);
  // A kept field was not stepped while another preset's drew: it comes back empty, not frozen mid-air.
  useEffect(() => {
    splashGpu?.reset();
  }, [splashGpu]);

  useEffect(() => {
    splashPoolRef.current = new ParticlePool(createSplashParticle, 300, 1000);
    foamPoolRef.current = new ParticlePool(createFoamParticle, 200, 800);
    mistPoolRef.current = new ParticlePool(createMistParticle, 30, MAX_MIST_INSTANCES);
    return () => {
      splashPoolRef.current?.dispose();
      foamPoolRef.current?.dispose();
      mistPoolRef.current?.dispose();
    };
  }, []);

  const geometry = useMemo(() => new THREE.BoxGeometry(0.15, 0.15, 0.15), []);
  const material = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: foamColor,
        transparent: true,
        opacity: 0.9,
      }),
    [foamColor],
  );

  const mistGeometry = useMemo(() => new THREE.PlaneGeometry(0.3, 0.3), []);
  const mistMaterial = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: '#ffffff',
        transparent: true,
        opacity: 0.4,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    [],
  );

  const spawnSplashArc = useCallback(
    (position: THREE.Vector3, intensity: number) => {
      const count = entryExitSplashCount(intensity, particleDensity);
      if (splashGpu) {
        splashGpu.emitArc(position, count, random());
        return;
      }
      if (!splashPoolRef.current) return;
      const particles = splashPoolRef.current.acquireMultiple(count);

      particles.forEach((p, i) => {
        p.position.copy(position);
        const angle = (i / count) * Math.PI * 2;
        const speed = 2 + random() * 3;
        const upward = 3 + random() * 2;
        p.velocity.set(Math.cos(angle) * speed, upward, Math.sin(angle) * speed);
        p.maxLife = 0.5 + random() * 0.5;
        p.life = 0;
        p.scale = 0.3 + random() * 0.4;
        p.color.set(foamColor);
        p.rotationSpeed = (random() - 0.5) * 10;
      });
    },
    [foamColor, particleDensity, splashGpu],
  );

  const spawnCruiseSplash = useCallback(
    (
      position: THREE.Vector3,
      velocity: { x: number; z: number },
      speed: number,
      count: number,
    ) => {
      if (count <= 0) return;
      if (splashGpu) {
        splashGpu.emitCruise(position, waterLevel, velocity, speed, count, random());
        return;
      }
      if (!splashPoolRef.current) return;
      const particles = splashPoolRef.current.acquireMultiple(count);

      particles.forEach((p) => {
        const angle = random() * Math.PI * 2;
        const radius = 0.3 + random() * 0.5;
        p.position.set(
          position.x + Math.cos(angle) * radius,
          waterLevel + 0.1,
          position.z + Math.sin(angle) * radius,
        );
        p.velocity.set(
          Math.cos(angle) * (1 + speed * 0.2) + velocity.x * 0.1,
          1.5 + random() * 2 + speed * 0.15,
          Math.sin(angle) * (1 + speed * 0.2) + velocity.z * 0.1,
        );
        p.maxLife = 0.4 + random() * 0.4;
        p.life = 0;
        p.scale = 0.1 + random() * 0.2 + speed * 0.02;
        p.color.set(foamColor);
        p.rotationSpeed = (random() - 0.5) * 8;
      });
    },
    [foamColor, waterLevel, splashGpu],
  );

  const spawnFoam = useCallback(
    (position: THREE.Vector3) => {
      const count = foamTrailCount(particleDensity);
      if (splashGpu) {
        splashGpu.emitFoam(position, count, flowDirection, flowSpeed, random());
        return;
      }
      if (!foamPoolRef.current) return;
      const particles = foamPoolRef.current.acquireMultiple(count);

      particles.forEach((p) => {
        p.position.copy(position);
        p.position.x += (random() - 0.5) * 2;
        p.position.z += (random() - 0.5) * 2;
        p.driftSpeed = 0.5 + random() * 0.5;
        p.maxLife = 2 + random() * 2;
        p.life = 0;
        p.scale = 0.5 + random() * 0.5;
        p.color.set(foamColor);
      });
    },
    [foamColor, particleDensity, splashGpu, flowDirection, flowSpeed],
  );

  const spawnMist = useCallback(
    (position: THREE.Vector3, count: number) => {
      if (count <= 0) return;
      if (splashGpu) {
        splashGpu.emitMist(position, count, random());
        return;
      }
      if (!mistPoolRef.current) return;
      const particles = mistPoolRef.current.acquireMultiple(count);

      particles.forEach((p) => {
        p.position.set(
          position.x + (random() - 0.5) * 2,
          position.y + 0.3,
          position.z + (random() - 0.5) * 3,
        );
        p.velocity.set(
          (random() - 0.5) * 0.5,
          0.5 + random() * 0.5,
          (random() - 0.5) * 0.5,
        );
        p.maxLife = 0.8 + random() * 0.6;
        p.life = 0;
        p.scale = 0.5 + random() * 0.5;
        p.rotation = random() * Math.PI;
        p.rotationSpeed = 0.5;
      });
    },
    [splashGpu],
  );

  useEffect(() => runSimCore().register(createSplashSimSystem({ getBody: () => playerRef.current })), [playerRef]);

  useEffect(
    () =>
      gameEvents.on('water-contact', ({ kind, x, z }) => {
        const at = _spawnAt.set(x, waterLevel, z);
        if (kind === 'foam') {
          spawnFoam(at);
          return;
        }
        edgeThisFrameRef.current = true;
        spawnSplashArc(at, kind === 'entry' ? 1.0 : 0.5);
        if (kind === 'entry') pulse('impact', 0.45); // gamepad: a splash entry is a soft thump
      }),
    [spawnFoam, spawnSplashArc, waterLevel],
  );

  const updateBowWave = useCallback(
    (speed: number) => {
      const mesh = bowWaveMeshRef.current;
      if (!mesh || !isRaft) return;

      const positions = mesh.geometry.attributes['position'] as THREE.BufferAttribute;
      const waveHeight = 0.1 * (speed / maxVelocity) * (0.8 + flowSpeed * 0.4);
      const frequency = speed * 0.5;
      const time = timeRef.current * 2;

      for (let i = 0; i < positions.count; i++) {
        const x = positions.getX(i);
        const z = positions.getZ(i);
        const y =
          Math.sin(x * frequency + time) *
          waveHeight *
          Math.cos(z * frequency * 0.5 + time) *
          (1 - Math.abs(z) / 4);
        positions.setY(i, y);
      }
      positions.needsUpdate = true;
      mesh.visible = speed > CRUISE_MIN_SPEED;

      const mat = mesh.material as THREE.Material;
      const u = materialUniformBag(mat);
      if (u?.['time']) u['time'].value = timeRef.current;
    },
    [isRaft, maxVelocity, flowSpeed],
  );

  useFrame((_state, delta) => {
    if (!splashPoolRef.current || !foamPoolRef.current) return;
    if (!playerRef.current) return;

    timeRef.current += delta;
    cruiseCooldownRef.current = Math.max(0, cruiseCooldownRef.current - delta);

    const body = playerRef.current;
    const playerPos = body.translation();

    const vel = body.linvel
      ? body.linvel()
      : { x: 0, y: 0, z: 0 };
    const speed = Math.sqrt(vel.x ** 2 + vel.z ** 2);

    const distFromWater = Math.abs(playerPos.y - waterLevel);
    const isNearWater = distFromWater < PROXIMITY;

    const cruiseCount =
      !edgeThisFrameRef.current && isNearWater && cruiseCooldownRef.current <= 0
        ? cruiseSplashCount(speed, maxVelocity, flowSpeed, particleDensity)
        : 0;
    edgeThisFrameRef.current = false;
    if (cruiseCount > 0) {
      spawnCruiseSplash(_spawnAt.set(playerPos.x, waterLevel, playerPos.z), vel, speed, cruiseCount);
      cruiseCooldownRef.current = CRUISE_COOLDOWN;
    }

    if (isRaft) {
      const submerged = raftSubmergedRatio(playerPos.y, waterLevel);
      const mistCount = mistSpawnCount(
        true,
        submerged,
        speed,
        flowSpeed,
        particleDensity,
      );
      if (mistCount > 0) {
        spawnMist(
          _spawnAt.set(playerPos.x, playerPos.y, playerPos.z),
          mistCount,
        );
      }

      updateBowWave(speed);

      if (bowWaveMeshRef.current && body.rotation) {
        const rot = body.rotation();
        quatScratch.current.set(rot.x, rot.y, rot.z, rot.w);
        forwardScratch.current.set(0, 0, -1).applyQuaternion(quatScratch.current);
        bowWaveMeshRef.current.position.set(
          playerPos.x + forwardScratch.current.x * 1.5,
          waterLevel,
          playerPos.z + forwardScratch.current.z * 1.5,
        );
        bowWaveMeshRef.current.rotation.y = Math.atan2(
          forwardScratch.current.x,
          forwardScratch.current.z,
        );
      }
    }

    if (gpu && splashGpu) {
      splashGpu.step(gpu.renderer, delta, waterLevel, isRaft);
      return;
    }

    // Update splash particles (copy active list — release mutates the pool array).
    const splashPool = splashPoolRef.current;
    [...splashPool.getActive()].forEach((p) => {
      if (!p.update(delta, -9.8)) splashPool.release(p);
    });

    // Update foam particles
    const foamParticles = [...foamPoolRef.current.getActive()];
    foamParticles.forEach((p) => {
      if (!p.update(delta, flowDirection, flowSpeed)) {
        foamPoolRef.current!.release(p);
      }
    });

    // Write splash + foam to shared instanced mesh
    if (instancedMeshRef.current) {
      writeSplashFoamInstances(
        instancedMeshRef.current,
        [...splashPoolRef.current.getActive(), ...foamPoolRef.current.getActive()],
        maxInstances,
        dummy.current,
      );
    }

    // Mist instances (raft)
    if (isRaft && mistMeshRef.current && mistPoolRef.current) {
      const mistPool = mistPoolRef.current;
      [...mistPool.getActive()].forEach((p) => {
        if (!p.update(delta)) mistPool.release(p);
      });

      writeMistInstances(mistMeshRef.current, mistPoolRef.current.getActive(), dummy.current, MAX_MIST_INSTANCES);
    }
  }, SPLASH_FRAME_PRIORITY);

  if (splashGpu) {
    return (
      <group>
        <primitive object={splashGpu.splashMesh} />
        <primitive object={splashGpu.mistMesh} visible={isRaft} />
        {isRaft && <RaftBowWave meshRef={bowWaveMeshRef} waterLevel={waterLevel} />}
      </group>
    );
  }

  return (
    <group>
      <NonEmptyInstancedMesh
        key={`splash-${maxInstances}`}
        ref={instancedMeshRef}
        args={[geometry, material, maxInstances]}
        frustumCulled={false}
      />
      {isRaft && (
        <>
          <NonEmptyInstancedMesh
            ref={mistMeshRef}
            args={[mistGeometry, mistMaterial, MAX_MIST_INSTANCES]}
            frustumCulled={false}
          />
          <RaftBowWave meshRef={bowWaveMeshRef} waterLevel={waterLevel} />
        </>
      )}
    </group>
  );
};
