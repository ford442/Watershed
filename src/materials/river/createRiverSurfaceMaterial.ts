/**
 * createRiverSurfaceMaterial.ts — the canyon/rock material host (#256 path A, phase 2).
 *
 * One call site asks for "a river-aware surface" and gets the node graph:
 * `copyStandardPropsToRiverMaterial()` rebuilds the wetness / moss / caustics /
 * triplanar / stratification math as a MeshStandardNodeMaterial from the source's
 * texture and colour properties (RiverNodeMaterial.ts is the one owner of that graph).
 *
 * Update calls are a single `updateRiverSurfaceMaterial(...)` per frame.
 */

import * as THREE from 'three';
import { requireNodeMaterials } from '../nodeMaterials';

export interface RiverSurfaceOptions {
  enableWetness?: boolean;
  enableMoss?: boolean;
  enableTriplanar?: boolean;
  waterLevel?: number;
  wetnessRange?: number;
  /** Shade by this segment-relative height attribute, not world Y (see RiverMaterialOptions). */
  heightAttribute?: string | null;
  /** Waterline → rim grade stops (needs `heightAttribute`). */
  grade?: { waterlineTint: THREE.ColorRepresentation; rimColor: THREE.ColorRepresentation } | null;
  mossColor?: THREE.ColorRepresentation | null;
}

export interface RiverSurfaceUpdate {
  waterLevel?: number;
  weatherWetness?: number;
  /** Metres the wet band rides up (the SWE stage); `heightAttribute` surfaces only. */
  stageRise?: number;
}

/** The vertex attribute the treadmill floor and wall carry: height above the row's water surface. */
export const WATERLINE_HEIGHT_ATTRIBUTE = 'waterlineHeight';

/** True when the material carries the TSL river uniform bag. */
export function isRiverNodeSurface(material: THREE.Material | null | undefined): boolean {
  return !!material && !!(material.userData as { riverUniforms?: unknown })?.riverUniforms;
}

/**
 * Build a river-aware surface material.
 *
 * Returns a NEW node material built from the source's texture/color properties,
 * leaving the source untouched. A non-standard source material (Basic/Phong) has
 * no river graph, so it is returned unchanged.
 *
 * The overload preserves `MeshStandardMaterial` for standard sources so call sites
 * can keep passing the result to consumers that read standard-material properties.
 * `MeshStandardNodeMaterial` mirrors that property surface (map, roughness,
 * metalness, …), so the narrowing holds at runtime.
 */
export function createRiverSurfaceMaterial(
  source: THREE.MeshStandardMaterial,
  options?: RiverSurfaceOptions,
): THREE.MeshStandardMaterial;
export function createRiverSurfaceMaterial(
  source: THREE.Material,
  options?: RiverSurfaceOptions,
): THREE.Material;
export function createRiverSurfaceMaterial(
  source: THREE.Material,
  options: RiverSurfaceOptions = {},
): THREE.Material {
  if (!(source as THREE.MeshStandardMaterial).isMeshStandardMaterial) return source;
  return requireNodeMaterials().river.copyStandardPropsToRiverMaterial(
    source as THREE.MeshStandardMaterial,
    options,
  );
}

/** Per-frame uniform update. */
export function updateRiverSurfaceMaterial(
  material: THREE.Material | null | undefined,
  time: number,
  options: RiverSurfaceUpdate | number = {},
): void {
  if (!material || !isRiverNodeSurface(material)) return;
  requireNodeMaterials().river.updateRiverNodeMaterial(material as never, time, options);
}
