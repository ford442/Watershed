import type * as THREE from 'three';
import { requireNodeMaterials } from '../nodeMaterials';

export function createDragonflyBodyMaterial(source: THREE.MeshStandardMaterial): THREE.Material {
  return requireNodeMaterials().critters.createDragonflyBodyNodeMaterial(source);
}

export function createDragonflyWingMaterial(source: THREE.MeshStandardMaterial): THREE.Material {
  return requireNodeMaterials().critters.createDragonflyWingNodeMaterial(source);
}

export function createFishBodyMaterial(source: THREE.MeshStandardMaterial): THREE.Material {
  return requireNodeMaterials().critters.createFishNodeMaterial(source);
}

export function createFishRingMaterial(source: THREE.MeshBasicMaterial): THREE.Material {
  return requireNodeMaterials().critters.createFishRingNodeMaterial(source);
}

/** Drive swim / flap time through the material's TSL uniform bag. */
export function updateCritterMaterialTime(material: THREE.Material | null | undefined, time: number): void {
  if (!material) return;
  const bag = material.userData['uniforms'] as Record<string, { value: unknown }> | undefined;
  if (bag?.['uTime'] && typeof bag['uTime'] === 'object' && 'value' in bag['uTime']) {
    (bag['uTime'] as { value: number }).value = time;
  }
}
