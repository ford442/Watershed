/**
 * Host-factory guards for the water material.
 *
 * FlowingWater's per-frame loop writes `material.uniforms.<name>.value`; these
 * tests lock that contract: every spec uniform is present and writable on the
 * node material, and the host refuses to build before the node modules load.
 */

import * as THREE from 'three';
import { createWaterMaterial } from './createWaterMaterial';
import { createWaterNodeMaterial, isWaterNodeMaterial } from './WaterNodeMaterial';
import {
  WATER_UNIFORM_NAMES,
  createWaterUniformValues,
  type WaterUniformInit,
} from './waterUniformSpec';
import { loadNodeMaterials, resetNodeMaterialsCache } from '../nodeMaterials';

const INIT: WaterUniformInit = {
  flowSpeed: 1.4,
  waterColor: '#2a6f8a',
  deepColor: '#123a4a',
  foamColor: '#ffffff',
  edgeHighlight: '#9fe8ff',
};

beforeAll(async () => {
  await loadNodeMaterials();
});

describe('createWaterMaterial', () => {
  it('builds the TSL node material', () => {
    const handle = createWaterMaterial({ init: INIT });
    expect(isWaterNodeMaterial(handle.material)).toBe(true);
    expect(handle.uniforms).toBe(handle.material.uniforms);
  });

  it('exposes exactly the spec uniform key set', () => {
    const handle = createWaterMaterial({ init: INIT });
    expect(Object.keys(handle.uniforms).sort()).toEqual([...WATER_UNIFORM_NAMES].sort());
  });

  it('accepts a `.value` write on every uniform — that is the render-loop contract', () => {
    // TSL uniform and texture nodes are `.value`-addressable, so the per-frame
    // loop is a plain write; this asserts no uniform is missing or read-only.
    const { uniforms } = createWaterMaterial({ init: INIT });
    for (const name of WATER_UNIFORM_NAMES) {
      const handle = uniforms[name];
      expect(handle, `uniform ${name}`).toBeTruthy();
      expect(() => {
        (handle as { value: unknown }).value = 1;
      }, `uniform ${name} is writable`).not.toThrow();
    }
  });

  it('throws — there is no other material language — before the node modules load', async () => {
    resetNodeMaterialsCache();
    try {
      expect(() => createWaterMaterial({ init: INIT })).toThrow(/loadNodeMaterials/);
    } finally {
      await loadNodeMaterials();
    }
  });
});

describe('water uniform spec', () => {
  it('seeds colors as THREE.Color instances the shader can consume', () => {
    const values = createWaterUniformValues(INIT);
    expect(values['waterColor']).toBeInstanceOf(THREE.Color);
    expect(values['deepColor']).toBeInstanceOf(THREE.Color);
    expect(values['foamColor']).toBeInstanceOf(THREE.Color);
  });

  it('never hands a caller-owned Color to the material', () => {
    const shared = new THREE.Color('#ff0000');
    const values = createWaterUniformValues({ ...INIT, waterColor: shared });
    expect(values['waterColor']).not.toBe(shared);
    expect((values['waterColor'] as THREE.Color).getHex()).toBe(shared.getHex());
  });

  it('parks vehicle and vortex sentinels far away so their terms stay inert', () => {
    const values = createWaterUniformValues(INIT);
    expect((values['vehiclePos'] as THREE.Vector3).x).toBeGreaterThan(9999);
    expect((values['vortexCenter'] as THREE.Vector3).x).toBeGreaterThan(9999);
    expect(values['vortexIntensity']).toBe(0);
  });

  it('starts SWE displacement disabled until WaterForceSystem enables it', () => {
    const values = createWaterUniformValues(INIT);
    expect(values['sweEnabled']).toBe(0);
    expect(values['sweHeightMap']).toBeNull();
    expect(values['sweFlowMap']).toBeNull();
  });
});

describe('createWaterNodeMaterial', () => {
  it('is transparent, double-sided, and depth-write off', () => {
    const material = createWaterNodeMaterial(INIT);
    expect(material.transparent).toBe(true);
    expect(material.depthWrite).toBe(false);
    expect(material.side).toBe(THREE.DoubleSide);
  });

  it('assigns both node graph slots', () => {
    const material = createWaterNodeMaterial(INIT);
    const slots = material.userData['__nodeSlots'] as Record<string, unknown>;
    expect(slots['positionNode']).toBeDefined();
    expect(slots['colorNode']).toBeDefined();
    expect(material.userData['materialBackend']).toBe('tsl');
  });

  // The flow-map branch is decided when the material is built: a boot with no
  // flow map must not pay for a sampler it will never bind.
  it('bakes the flow-map branch as a build-time variant', () => {
    const withoutMap = createWaterNodeMaterial(INIT);
    expect(withoutMap.userData['waterFlowMapVariant']).toBe(false);

    const flowMap = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    const withMap = createWaterNodeMaterial({ ...INIT, flowMap });
    expect(withMap.userData['waterFlowMapVariant']).toBe(true);
    expect((withMap.userData['__nodeSlots'] as Record<string, unknown>)['colorNode']).toBeDefined();
  });

  it('keeps the reflection and god-ray uniforms writable now that both are wired', () => {
    const material = createWaterNodeMaterial(INIT);
    material.uniforms.reflectionStrength.value = 0.8;
    material.uniforms.godRayStrength.value = 0.4;
    expect(material.uniforms.reflectionStrength.value).toBe(0.8);
    expect(material.uniforms.godRayStrength.value).toBe(0.4);
    expect(material.uniforms.reflectionTexture).toBeDefined();
    expect(material.uniforms.sunDir).toBeDefined();
  });
});
