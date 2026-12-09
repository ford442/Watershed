/**
 * rockVariants.ts — which variants each rock type draws, their surface shader
 * options and material, split from Rock.tsx.
 */
import * as THREE from 'three';
import { createRockSurfaceMaterial } from '../../materials/foliage/createFoliageSurfaceMaterial';
import { resolveMaterialBackend } from '../../rendering/materialBackend';

export const VARIANTS_BY_TYPE = {
  boulder: ['boulderRiverworn', 'boulderAngular'],
  slab: ['slab'],
  column: ['columnFractured', 'columnLayered'],
} as const;

export const SCATTER_VARIANTS_BY_TYPE = {
  boulder: ['boulderRiverworn', 'boulderAngular'],
  slab: ['slab'],
  column: ['scree'],
} as const;

export const VARIANT_SHADER_OPTIONS: Record<
  string,
  {
    mossStrength: number;
    streakStrength: number;
    bandStrength: number;
    bandScale?: number;
    dustStrength: number;
    rimStrength: number;
    wetnessRange?: number;
  }
> = {
  boulderRiverworn: {
    mossStrength: 0.55,
    streakStrength: 0.15,
    bandStrength: 0.0,
    dustStrength: 0.1,
    rimStrength: 0.2,
    wetnessRange: 3.0,
  },
  boulderAngular: {
    mossStrength: 0.2,
    streakStrength: 0.45,
    bandStrength: 0.0,
    dustStrength: 0.18,
    rimStrength: 0.35,
    wetnessRange: 2.0,
  },
  slab: {
    mossStrength: 0.25,
    streakStrength: 0.2,
    bandStrength: 0.6,
    bandScale: 3.0,
    dustStrength: 0.25,
    rimStrength: 0.2,
  },
  columnFractured: {
    mossStrength: 0.15,
    streakStrength: 0.5,
    bandStrength: 0.2,
    bandScale: 1.6,
    dustStrength: 0.1,
    rimStrength: 0.4,
  },
  columnLayered: {
    mossStrength: 0.3,
    streakStrength: 0.2,
    bandStrength: 0.75,
    bandScale: 4.2,
    dustStrength: 0.15,
    rimStrength: 0.25,
  },
  scree: {
    mossStrength: 0.35,
    streakStrength: 0.1,
    bandStrength: 0.0,
    dustStrength: 0.45,
    rimStrength: 0.15,
    wetnessRange: 1.5,
  },
};

/** The rock surface material for a variant, from the segment's shared rock material (or the grey default). */
export function createRockVariantMaterial(variant: string, material: THREE.MeshStandardMaterial | undefined): THREE.MeshStandardMaterial {
  const clone = material ? material.clone() : new THREE.MeshStandardMaterial({ color: '#888', roughness: 0.9 });
  return createRockSurfaceMaterial(
    resolveMaterialBackend().backend,
    clone,
    VARIANT_SHADER_OPTIONS[variant],
  ) as THREE.MeshStandardMaterial;
}
