/**
 * splashInstanceWrite — the per-frame instance-matrix writers of the CPU
 * splash path (SplashSystem split): active particles to an InstancedMesh,
 * the unused tail zero-scaled.
 */

import * as THREE from 'three';
import type { FoamParticle, MistParticle, VFXParticle } from '../pools/ParticlePool';

/** Splash + foam particles into the shared instanced mesh, scale-faded by life. */
export function writeSplashFoamInstances(
  mesh: THREE.InstancedMesh,
  allParticles: readonly (VFXParticle | FoamParticle)[],
  maxInstances: number,
  dummy: THREE.Object3D,
): void {
  const renderCount = Math.min(allParticles.length, maxInstances);

  for (let i = 0; i < renderCount; i++) {
    const p = allParticles[i];
    const lifeRatio = p.getLifeRatio();
    const age = 1 - lifeRatio;
    let currentScale = p.scale;
    if (age < 0.1) currentScale *= age / 0.1;
    else currentScale *= lifeRatio;

    dummy.position.copy(p.position);
    dummy.scale.setScalar(Math.max(0, currentScale));
    dummy.rotation.set(0, p.rotation, 0);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }

  for (let i = renderCount; i < maxInstances; i++) {
    dummy.scale.setScalar(0);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }

  mesh.count = renderCount;
  mesh.instanceMatrix.needsUpdate = true;
}

/** Raft mist into its instanced mesh (capped at the mesh's own instance count). */
export function writeMistInstances(
  mesh: THREE.InstancedMesh,
  activeMist: readonly MistParticle[],
  dummy: THREE.Object3D,
  maxInstances: number,
): void {
  const mistRender = Math.min(activeMist.length, maxInstances);

  for (let i = 0; i < mistRender; i++) {
    const p = activeMist[i];
    // Scale-fade replaces unused per-instance alpha
    const fade = p.getLifeRatio();
    dummy.position.copy(p.position);
    dummy.scale.setScalar(p.scale * (0.5 + fade * 0.5));
    dummy.rotation.set(0, 0, p.rotation);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  for (let i = mistRender; i < maxInstances; i++) {
    dummy.scale.setScalar(0);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  mesh.count = mistRender;
  mesh.instanceMatrix.needsUpdate = true;
}
