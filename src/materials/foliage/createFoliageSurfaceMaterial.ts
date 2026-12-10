/**
 * createFoliageSurfaceMaterial.ts — the tree / vegetation / rock material hosts.
 *
 * Each `create*` builds the node graph from a `MeshStandardMaterial` source's
 * texture and colour properties (FoliageNodeMaterials.ts) and returns a NEW
 * material, leaving the source untouched; each `update*` writes the per-frame
 * uniforms.
 */

import * as THREE from 'three';
import { requireNodeMaterials } from '../nodeMaterials';
import type { RockShaderOptions, TreeShaderOptions, VegetationShaderOptions } from './foliageOptions';

export function createTreeSurfaceMaterial(
  source: THREE.MeshStandardMaterial,
  options?: TreeShaderOptions,
): THREE.Material {
  return requireNodeMaterials().foliage.createTreeNodeMaterial(source, options);
}

export function updateTreeSurfaceMaterial(
  material: THREE.Material | null | undefined,
  time: number,
  playerPos?: THREE.Vector3,
): void {
  if (!material) return;
  requireNodeMaterials().foliage.updateTreeNodeMaterial(material, time, playerPos);
}

export function createVegetationSurfaceMaterial(
  source: THREE.MeshStandardMaterial,
  options?: VegetationShaderOptions,
): THREE.Material {
  return requireNodeMaterials().foliage.createVegetationNodeMaterial(source, options);
}

export function updateVegetationSurfaceMaterial(
  material: THREE.Material | null | undefined,
  time: number,
  intensity = 1,
): void {
  if (!material) return;
  requireNodeMaterials().foliage.updateVegetationNodeMaterial(material, time, intensity);
}

/**
 * The rock surface for a standard source. A non-standard source (Basic/Phong)
 * has no rock graph, so it is returned unchanged. The overload keeps
 * `MeshStandardMaterial` for standard sources.
 */
export function createRockSurfaceMaterial(
  source: THREE.MeshStandardMaterial,
  options?: RockShaderOptions,
): THREE.MeshStandardMaterial;
export function createRockSurfaceMaterial(source: THREE.Material, options?: RockShaderOptions): THREE.Material;
export function createRockSurfaceMaterial(source: THREE.Material, options?: RockShaderOptions): THREE.Material {
  if (!(source as THREE.MeshStandardMaterial).isMeshStandardMaterial) return source;
  return requireNodeMaterials().foliage.createRockNodeMaterial(source as THREE.MeshStandardMaterial, options);
}
