/**
 * Host guards for the river and canyon surfaces (#256 path A, phase 2).
 *
 * Both hosts build the node material and route per-frame updates onto its
 * uniform bag. There is no other material language to fall back to.
 */

import * as THREE from 'three';
import {
  createRiverSurfaceMaterial,
  isRiverNodeSurface,
  updateRiverSurfaceMaterial,
} from './river/createRiverSurfaceMaterial';
import {
  createCanyonSurfaceMaterial,
  isCanyonNodeSurface,
  updateCanyonSurfaceMaterial,
} from './canyon/createCanyonSurfaceMaterial';
import { loadNodeMaterials, resetNodeMaterialsCache } from './nodeMaterials';

const standardSource = () =>
  new THREE.MeshStandardMaterial({ color: '#8B7355', roughness: 0.85 });

beforeAll(async () => {
  await loadNodeMaterials();
});

describe('createRiverSurfaceMaterial', () => {
  it('builds a separate node material, leaving the source alone', () => {
    const source = standardSource();
    const material = createRiverSurfaceMaterial(source);

    expect(material).not.toBe(source);
    expect(isRiverNodeSurface(material)).toBe(true);
    expect(isRiverNodeSurface(source)).toBe(false);
  });

  it('returns a source material with no river graph unchanged', () => {
    const basic = new THREE.MeshBasicMaterial();
    const material = createRiverSurfaceMaterial(basic);

    expect(material).toBe(basic);
    expect(isRiverNodeSurface(material)).toBe(false);
  });

  it('says so when the node modules are not loaded, rather than building something else', async () => {
    resetNodeMaterialsCache();
    try {
      expect(() => createRiverSurfaceMaterial(standardSource())).toThrow(/loadNodeMaterials/);
    } finally {
      await loadNodeMaterials();
    }
  });

  it('drives the uniform bag from the shared update call', () => {
    const material = createRiverSurfaceMaterial(standardSource());
    updateRiverSurfaceMaterial(material, 12.5, { waterLevel: 3, weatherWetness: 0.4 });

    const uniforms = material.userData['riverUniforms'] as Record<string, { value: number }>;
    expect(uniforms['uTime'].value).toBe(12.5);
    expect(uniforms['uWaterLevel'].value).toBe(3);
    expect(uniforms['uWeatherWetness'].value).toBe(0.4);
  });

  it('accepts the positional water level in the update call', () => {
    const material = createRiverSurfaceMaterial(standardSource());
    updateRiverSurfaceMaterial(material, 2, 9);

    const uniforms = material.userData['riverUniforms'] as Record<string, { value: number }>;
    expect(uniforms['uTime'].value).toBe(2);
    expect(uniforms['uWaterLevel'].value).toBe(9);
  });

  it('tolerates a null material in the update path', () => {
    expect(() => updateRiverSurfaceMaterial(null, 1)).not.toThrow();
  });
});

describe('createCanyonSurfaceMaterial', () => {
  it('builds the node material', () => {
    const material = createCanyonSurfaceMaterial({ biome: 'slotCanyon' });

    expect(isCanyonNodeSurface(material)).toBe(true);
  });

  it('drives the uniform bag from the shared update call', () => {
    const material = createCanyonSurfaceMaterial({ biome: 'slotCanyon' });
    updateCanyonSurfaceMaterial(material, { flowSpeed: 3.5, highWaterMark: 0.3 }, 7.25);

    const uniforms = material.userData['canyonUniforms'] as Record<string, { value: number }>;
    expect(uniforms['time'].value).toBe(7.25);
    expect(uniforms['flowSpeed'].value).toBe(3.5);
    expect(uniforms['highWaterMark'].value).toBeCloseTo(0.3, 5);
  });

  it('clamps the high-water mark', () => {
    const material = createCanyonSurfaceMaterial({ biome: 'slotCanyon' });
    updateCanyonSurfaceMaterial(material, { highWaterMark: 5 }, 0);

    const uniforms = material.userData['canyonUniforms'] as Record<string, { value: number }>;
    expect(uniforms['highWaterMark'].value).toBe(0.4);
  });

  it('tolerates a null material in the update path', () => {
    expect(() => updateCanyonSurfaceMaterial(null, {}, 0)).not.toThrow();
  });
});
