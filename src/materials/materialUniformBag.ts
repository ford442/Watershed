import * as THREE from 'three';

/** A node material's uniform bag (`userData.uniforms`). */
export function materialUniformBag(
  material: THREE.Material | THREE.Material[] | null | undefined,
): Record<string, { value: unknown }> | undefined {
  if (!material) return undefined;
  const first = Array.isArray(material) ? material[0] : material;
  if (!first) return undefined;
  return first.userData['uniforms'] as Record<string, { value: unknown }> | undefined;
}
