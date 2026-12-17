/**
 * packPoolGeometry (#597 D.1): a pack prop as a drop-in for a pooled primitive — same attribute
 * layout as the template (so no new program), fitted to its bounds, and the pool swaps it in.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { loadPack, resetAssetPacks } from '../AssetPack';
import { getAssetStatus, resetAssetRegistry } from '../AssetRegistry';
import { packForBiome, pooledPackUpgrade, pooledPropFor, preloadBiomeAssets } from '../biomePacks';
import { bakeLevel, conformToTemplate, fitToTemplate, resetPackGeometryUpgrades } from '../packPoolGeometry';
import { InstancePoolRegistry } from '../../rendering/instancing/InstancePoolRegistry';
import { diskFetch } from './packFixtures';

afterEach(() => {
  resetAssetRegistry();
  resetAssetPacks();
  resetPackGeometryUpgrades();
});

function layout(g: THREE.BufferGeometry) {
  return Object.entries(g.attributes)
    .map(([name, a]) => `${name}:${a.itemSize}:${a.array.constructor.name}:${a.normalized}`)
    .sort();
}

describe('packPoolGeometry', () => {
  it('maps biomes to packs and pooled kinds to props', () => {
    expect(packForBiome('glacier')).toBe('glacial');
    expect(packForBiome('canyonSummer')).toBeNull();
    expect(pooledPropFor('rock-scatter', 'hydroDam')).toBe('hydro.concrete-block');
    expect(pooledPropFor('driftwood', 'delta')).toBe('delta.driftwood');
    expect(pooledPropFor('driftwood', 'canyonSummer')).toBeNull();
  });

  it('bakes, fits and conforms a committed prop to a primitive template', async () => {
    const pack = await loadPack('canyon', { base: '/', fetchImpl: diskFetch(), parseOn: 'main' });
    const level = pack.assets.get('canyon.boulder')!.levels[0]!;
    const template = new THREE.IcosahedronGeometry(1, 1); // position / normal / uv, non-indexed
    const baked = bakeLevel(level);
    fitToTemplate(baked, template);
    const conformed = conformToTemplate(baked, template);
    expect(layout(conformed)).toEqual(layout(template));
    template.computeBoundingBox();
    conformed.computeBoundingBox();
    const a = conformed.boundingBox!.getCenter(new THREE.Vector3());
    const b = template.boundingBox!.getCenter(new THREE.Vector3());
    expect(a.distanceTo(b)).toBeLessThan(1e-5);
    const sizeA = conformed.boundingBox!.getSize(new THREE.Vector3());
    const sizeB = template.boundingBox!.getSize(new THREE.Vector3());
    expect(Math.max(sizeA.x, sizeA.y, sizeA.z)).toBeCloseTo(Math.max(sizeB.x, sizeB.y, sizeB.z), 5);
  });

  it('a pool created before the pack lands swaps on a later frame; preloadBiomeAssets starts the load', async () => {
    vi.stubGlobal('fetch', diskFetch());
    try {
      const registry = new InstancePoolRegistry();
      const anchor = new THREE.Group();
      const primitive = new THREE.CylinderGeometry(0.2, 0.2, 4, 6);
      registry.register({
        key: 'driftwood@delta.driftwood',
        spec: { id: 'driftwood' },
        geometry: primitive,
        material: new THREE.MeshStandardMaterial(),
        ordinal: 0,
        packed: { matrices: new THREE.Matrix4().toArray(new Float32Array(16)) as Float32Array, colors: null },
        anchor,
        upgrade: pooledPackUpgrade('driftwood', 'delta'),
      });
      const pool = registry.getPool('driftwood@delta.driftwood')!;
      // Neither the runtime chunk nor the pack is there yet: the primitive draws.
      expect(pool.hasSwappedGeometry).toBe(false);
      preloadBiomeAssets('delta');
      await vi.waitFor(() => expect(getAssetStatus('delta.driftwood')).toBe('ready'));
      const state = { camera: new THREE.PerspectiveCamera(), scene: new THREE.Scene(), gl: {} } as never;
      registry.frame(state);
      expect(pool.hasSwappedGeometry).toBe(true);
      expect(layout(pool.baseGeometry)).toEqual(layout(primitive));

      // A pool created once the pack is in swaps before its first draw.
      registry.register({
        key: 'rock-scatter@delta.mud-mound',
        spec: { id: 'rock-scatter' },
        geometry: new THREE.IcosahedronGeometry(1, 1),
        material: new THREE.MeshStandardMaterial(),
        ordinal: 0,
        packed: { matrices: new THREE.Matrix4().toArray(new Float32Array(16)) as Float32Array, colors: null },
        anchor,
        upgrade: pooledPackUpgrade('rock-scatter', 'delta'),
      });
      expect(registry.getPool('rock-scatter@delta.mud-mound')!.hasSwappedGeometry).toBe(true);
      registry.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
