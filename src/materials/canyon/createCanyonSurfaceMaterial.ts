/**
 * createCanyonSurfaceMaterial.ts — slot-canyon material host (#256 path A, phase 2).
 *
 * Third of the hosts (water → river → canyon): builds the `CanyonNodeMaterial`
 * wall and dispatches per-frame updates onto its uniform bag.
 */

import * as THREE from 'three';
import type { CanyonMaterialOptions } from '../CanyonNodeMaterial';
import { requireNodeMaterials } from '../nodeMaterials';

export interface CanyonSurfaceUpdate {
  flowSpeed?: number;
  mossCoverage?: number;
  highWaterMark?: number;
  highWaterIntensity?: number;
}

/** True when the material carries the TSL canyon uniform bag. */
export function isCanyonNodeSurface(material: THREE.Material | null | undefined): boolean {
  return !!material && !!(material.userData as { canyonUniforms?: unknown })?.canyonUniforms;
}

/** Build the slot-canyon wall material. */
export function createCanyonSurfaceMaterial(options: CanyonMaterialOptions = {}): THREE.Material {
  return requireNodeMaterials().canyon.createCanyonNodeMaterial(options);
}

/** Per-frame uniform update. */
export function updateCanyonSurfaceMaterial(
  material: THREE.Material | null | undefined,
  update: CanyonSurfaceUpdate,
  elapsedTime: number,
): void {
  if (!material || !isCanyonNodeSurface(material)) return;
  requireNodeMaterials().canyon.updateCanyonNodeMaterial(material as never, update, elapsedTime);
}
