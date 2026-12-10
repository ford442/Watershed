import * as THREE from 'three';
import {
  PARTICLE_CENTER_ATTRIBUTE,
  createParticleGeometry,
  createParticleObject,
  particleCenters,
} from './particles';

const layer = () => ({
  position: new THREE.BufferAttribute(new Float32Array([0, 1, 2, 3, 4, 5, 6, 7, 8]), 3),
  offset: new THREE.BufferAttribute(new Float32Array([0.1, 0.2, 0.3]), 1),
});

describe('createParticleGeometry', () => {
  it('draws one quad instanced per particle, every attribute instanced under its own name', () => {
    const attributes = layer();
    const geometry = createParticleGeometry(attributes) as THREE.InstancedBufferGeometry;
    expect(geometry.isInstancedBufferGeometry).toBe(true);
    expect(geometry.instanceCount).toBe(3);
    // `position` is the quad, ±0.5 around the centre; the centre moved.
    expect(geometry.getAttribute('position').count).toBe(4);
    expect(geometry.getIndex()?.count).toBe(6);
    expect(geometry.getAttribute('uv').count).toBe(4);
    const centers = geometry.getAttribute(PARTICLE_CENTER_ATTRIBUTE) as THREE.InstancedBufferAttribute;
    expect(centers.isInstancedBufferAttribute).toBe(true);
    expect(centers.itemSize).toBe(3);
    const offset = geometry.getAttribute('offset') as THREE.InstancedBufferAttribute;
    expect(offset.isInstancedBufferAttribute).toBe(true);
    expect(particleCenters(geometry)).toBe(centers);
    const object = createParticleObject(geometry, new THREE.MeshBasicMaterial());
    expect(object).toBeInstanceOf(THREE.Mesh);
    expect(object).not.toBeInstanceOf(THREE.Points);
    expect(object.frustumCulled).toBe(false);
  });

  it('shares the caller’s arrays, so in-place updates reach the geometry', () => {
    const attributes = layer();
    const geometry = createParticleGeometry(attributes);
    expect(particleCenters(geometry).array).toBe(attributes.position.array);
    particleCenters(geometry).setXYZ(1, 9, 9, 9);
    expect(Array.from(attributes.position.array.slice(3, 6))).toEqual([9, 9, 9]);
  });

  it('keeps a dynamic attribute dynamic', () => {
    const attributes = layer();
    attributes.offset.setUsage(THREE.DynamicDrawUsage);
    const geometry = createParticleGeometry(attributes);
    expect((geometry.getAttribute('offset') as THREE.BufferAttribute).usage).toBe(THREE.DynamicDrawUsage);
  });

  it('refuses a layer without per-particle centres', () => {
    expect(() =>
      createParticleGeometry({ offset: new THREE.BufferAttribute(new Float32Array(1), 1) }),
    ).toThrow(/position/);
  });
});
