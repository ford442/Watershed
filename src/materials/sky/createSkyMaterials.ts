import type * as THREE from 'three';
import { requireNodeMaterials } from '../nodeMaterials';
import type { CloudUniformInit, SkyDomeInit } from './SkyNodeMaterial';

export function createCloudMaterial(init: CloudUniformInit): THREE.Material {
  return requireNodeMaterials().sky.createCloudNodeMaterial(init);
}

export function createStarMaterial(init: { uTime?: number; uOpacity: number }): THREE.Material {
  return requireNodeMaterials().sky.createStarNodeMaterial(init);
}

export function createMoonMaterial(phase: number): THREE.Material {
  return requireNodeMaterials().sky.createMoonNodeMaterial(phase);
}

export function createSkyDomeMaterial(init: SkyDomeInit): THREE.Material {
  return requireNodeMaterials().sky.createSkyDomeNodeMaterial(init);
}
