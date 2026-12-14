import type * as THREE from 'three';

/**
 * Builds one VFX node material. Node materials fog by default; VFX layers draw
 * through the run fog rather than fading into it, so fog is switched off here
 * for every host at once. A build error propagates: there is no other material
 * language to fall back to.
 */
export function createVfxMaterial(build: () => THREE.Material): THREE.Material {
  const material = build() as THREE.Material & { fog: boolean };
  material.fog = false;
  return material;
}
