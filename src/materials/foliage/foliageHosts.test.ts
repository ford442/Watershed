/**
 * Host guards for the tree / vegetation / rock surfaces: each builds a node
 * material from a standard source and its update call reaches the uniform bag.
 */

import * as THREE from 'three';
import { loadNodeMaterials, resetNodeMaterialsCache } from '../nodeMaterials';
import {
  createRockSurfaceMaterial,
  createTreeSurfaceMaterial,
  createVegetationSurfaceMaterial,
  updateTreeSurfaceMaterial,
  updateVegetationSurfaceMaterial,
} from './createFoliageSurfaceMaterial';

const source = () => new THREE.MeshStandardMaterial({ color: '#3a5', roughness: 0.8 });

type Uniforms = Record<string, { value: unknown }>;
const uniformsOf = (material: THREE.Material) => material.userData['uniforms'] as Uniforms;

beforeAll(async () => {
  await loadNodeMaterials();
});

describe('foliage surface hosts', () => {
  it('build a separate node material for each surface, leaving the source alone', () => {
    const base = source();
    for (const material of [
      createVegetationSurfaceMaterial(base, { windStrength: 0.1 }),
      createTreeSurfaceMaterial(base),
      createRockSurfaceMaterial(base),
    ]) {
      expect(material).not.toBe(base);
      expect(material.type).toMatch(/NodeMaterial$/);
      expect(uniformsOf(material)).toBeDefined();
    }
    expect(base.userData['uniforms']).toBeUndefined();
  });

  it('hands a rock source with no rock graph back unchanged', () => {
    const basic = new THREE.MeshBasicMaterial();
    expect(createRockSurfaceMaterial(basic)).toBe(basic);
  });

  it('carry the rock options into the uniform bag', () => {
    const rock = createRockSurfaceMaterial(source(), { mossStrength: 0.45 });
    expect(uniformsOf(rock)['uMossStrength'].value).toBe(0.45);
  });

  it('drive the vegetation wind from the shared update call', () => {
    const material = createVegetationSurfaceMaterial(source(), { windStrength: 0.1 });
    updateVegetationSurfaceMaterial(material, 4.5, 2);

    expect(uniformsOf(material)['uTime'].value).toBe(4.5);
    expect(uniformsOf(material)['uWindStrength'].value).toBeCloseTo(0.2, 5);
  });

  it('drive the tree clock and rustle position from the shared update call', () => {
    const material = createTreeSurfaceMaterial(source());
    const player = new THREE.Vector3(1, 2, 3);
    updateTreeSurfaceMaterial(material, 7, player);

    expect(uniformsOf(material)['uTime'].value).toBe(7);
    expect((uniformsOf(material)['uPlayerPos'].value as THREE.Vector3).toArray()).toEqual([1, 2, 3]);
  });

  it('tolerate a null material in the update paths', () => {
    expect(() => updateTreeSurfaceMaterial(null, 1)).not.toThrow();
    expect(() => updateVegetationSurfaceMaterial(null, 1)).not.toThrow();
  });

  it('say so when the node modules are not loaded', async () => {
    resetNodeMaterialsCache();
    try {
      expect(() => createTreeSurfaceMaterial(source())).toThrow(/loadNodeMaterials/);
    } finally {
      await loadNodeMaterials();
    }
  });
});
