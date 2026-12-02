/**
 * PillarDustVFX — dust burst when a crumbling pillar shatters.
 *
 * Uses the same ParticlePool pipeline as SplashSystem; listens for pillarBreak
 * events so Rock columns stay decoupled from the VFX renderer. On a node
 * renderer that can run compute, a burst is one GPU field spawn instead
 * (#595 A.1) and nothing is stepped or uploaded per particle.
 */

import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { ParticlePool, VFXParticle } from '../../systems/pools/ParticlePool';
import { gameEvents } from '../../systems/events/GameEvents';
import { SurfaceMaterial } from '../../systems/vehicle/VehicleSystem';
import { NonEmptyInstancedMesh } from '../../rendering/instancing/NonEmptyInstancedMesh';
import { createRng } from '../../math/random';
import { useParticleGpu } from '../../rendering/compute/useParticleGpu';

/** This module's seeded stream (#503 A): draws are reproducible run to run. */
const random = createRng(0x0eafa63f);

const DUST_POOL_SIZE = 120;
const DUST_POOL_MAX = 400;
const MAX_INSTANCES = 200;
/** The GPU field: a few overlapping bursts (a burst is at most 32). */
const GPU_CAPACITY = 256;
const DUST_COLOR = '#9a7a5a';
const DUST_GRAVITY = -6;

const createDustParticle = (): VFXParticle => new VFXParticle();

export default function PillarDustVFX() {
  const poolRef = useRef<ParticlePool<VFXParticle> | null>(null);
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const dummy = useRef(new THREE.Object3D());
  const hidden = useMemo(() => new THREE.Vector3(0, -9999, 0), []);

  const gpu = useParticleGpu();
  const dustGpu = useMemo(() => (gpu ? gpu.recipes.createDustGpu(GPU_CAPACITY, DUST_COLOR) : null), [gpu]);
  useEffect(() => () => dustGpu?.dispose(), [dustGpu]);

  useEffect(() => {
    poolRef.current = new ParticlePool(createDustParticle, DUST_POOL_SIZE, DUST_POOL_MAX);
  }, []);

  const spawnDustBurst = useCallback((point: THREE.Vector3, intensity: number) => {
    const count = Math.floor(14 + intensity * 18);
    if (dustGpu) {
      dustGpu.emit(point, count, DUST_GRAVITY, random());
      return;
    }
    const pool = poolRef.current;
    if (!pool) return;

    const particles = pool.acquireMultiple(count);

    particles.forEach((p, i) => {
      p.position.copy(point);
      p.position.x += (random() - 0.5) * 1.2;
      p.position.y += random() * 0.6;
      p.position.z += (random() - 0.5) * 1.2;

      const angle = (i / count) * Math.PI * 2;
      const speed = 1.5 + random() * 2.5;
      p.velocity.set(
        Math.cos(angle) * speed,
        2 + random() * 3,
        Math.sin(angle) * speed,
      );

      p.maxLife = 0.6 + random() * 0.8;
      p.life = p.maxLife;
      p.scale = 0.25 + random() * 0.35;
      p.color.set('#a08060');
      p.rotationSpeed = (random() - 0.5) * 6;
    });
  }, [dustGpu]);

  useEffect(() => {
    return gameEvents.on('pillarBreak', (detail) => {
      const point = new THREE.Vector3(detail.impactPoint.x, detail.impactPoint.y, detail.impactPoint.z);
      const intensity = Math.min(1, detail.impactSpeed / 20);
      spawnDustBurst(point, intensity);

      gameEvents.emit('camera-rumble', { intensity: 0.35 + intensity * 0.45 });
      gameEvents.emit('collision-sound', { material: SurfaceMaterial.ROCK, force: 12 + intensity * 10, point });
    });
  }, [spawnDustBurst]);

  useFrame((_, delta) => {
    if (gpu && dustGpu) {
      dustGpu.step(gpu.renderer, Math.min(delta, 0.05));
      return;
    }
    const pool = poolRef.current;
    const mesh = meshRef.current;
    if (!pool || !mesh) return;

    const active = pool.getActive();
    const dt = Math.min(delta, 0.05);

    for (let i = active.length - 1; i >= 0; i--) {
      const p = active[i];
      p.life -= dt;
      if (p.life <= 0) {
        pool.release(p);
        continue;
      }

      p.velocity.y += DUST_GRAVITY * dt;
      p.position.addScaledVector(p.velocity, dt);
    }

    const updated = pool.getActive();
    for (let i = 0; i < MAX_INSTANCES; i++) {
      const p = updated[i];
      if (p) {
        const t = p.life / p.maxLife;
        dummy.current.position.copy(p.position);
        dummy.current.scale.setScalar(p.scale * t);
        dummy.current.updateMatrix();
        mesh.setMatrixAt(i, dummy.current.matrix);
      } else {
        dummy.current.position.copy(hidden);
        dummy.current.scale.setScalar(0);
        dummy.current.updateMatrix();
        mesh.setMatrixAt(i, dummy.current.matrix);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
  });

  const geometry = useMemo(() => new THREE.BoxGeometry(0.12, 0.12, 0.12), []);
  const material = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: DUST_COLOR,
        transparent: true,
        opacity: 0.75,
        depthWrite: false,
      }),
    [],
  );

  if (dustGpu) return <primitive object={dustGpu.mesh} />;

  return (
    <NonEmptyInstancedMesh
      ref={meshRef}
      args={[geometry, material, MAX_INSTANCES]}
      frustumCulled={false}
    />
  );
}
