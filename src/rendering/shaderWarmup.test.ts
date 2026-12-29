import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  shadowStateFor,
  warmShaderPrograms,
  warmupShadowModes,
  type ShaderWarmupRecipe,
  type WarmupRenderer,
} from './shaderWarmup';

/** Records the state each compile ran under; the node renderer's pipeline cache is the program list. */
function fakeRenderer() {
  const seen: { shadowEnabled: boolean; shadowType: THREE.ShadowMapType; materials: THREE.Material[] }[] = [];
  const caches = new Map<unknown, unknown>();
  const renderer: WarmupRenderer & { _pipelines: { caches: Map<unknown, unknown> } } = {
    shadowMap: { enabled: true, type: THREE.PCFShadowMap },
    isWebGPURenderer: true,
    _pipelines: { caches },
    compileAsync: vi.fn(async (root: THREE.Object3D) => {
      const materials: THREE.Material[] = [];
      root.traverse((o) => {
        const m = (o as THREE.Mesh).material;
        if (m) materials.push(m as THREE.Material);
      });
      seen.push({ shadowEnabled: renderer.shadowMap.enabled, shadowType: renderer.shadowMap.type, materials });
      for (const material of materials) caches.set(material, material);
      return root;
    }),
  };
  return { renderer, seen };
}

const recipe = (id: string): ShaderWarmupRecipe => ({
  id,
  build: () => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()),
});

describe('warmShaderPrograms', () => {
  it('builds fresh instances per shadow variant and restores the shadow state', async () => {
    const { renderer, seen } = fakeRenderer();
    const result = await warmShaderPrograms(renderer, {
      targetScene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
      recipes: [recipe('a'), recipe('b')],
      shadowModes: ['soft', 'off', 'off'],
    });
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ shadowEnabled: true, shadowType: THREE.PCFShadowMap });
    expect(seen[1]).toMatchObject({ shadowEnabled: false });
    // A material holds one program: the shadowless variant cannot reuse the soft one's instances.
    expect(seen[1].materials.some((m) => seen[0].materials.includes(m))).toBe(false);
    expect(renderer.shadowMap).toEqual({ enabled: true, type: THREE.PCFShadowMap });
    expect(result).toMatchObject({ objects: 4, programsBefore: 0, programsAfter: 4, failed: [] });
  });

  it('builds the variants without compiling them when the warm frame will', async () => {
    const { renderer } = fakeRenderer();
    const result = await warmShaderPrograms(renderer, {
      targetScene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
      recipes: [recipe('a')],
      shadowModes: ['soft', 'off'],
      compile: false,
    });
    expect(renderer.compileAsync).not.toHaveBeenCalled();
    expect(result.variants.map((v) => v.root.children.length)).toEqual([1, 1]);
  });

  it('skips a recipe that throws and keeps the rest', async () => {
    const { renderer } = fakeRenderer();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await warmShaderPrograms(renderer, {
      targetScene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
      recipes: [{ id: 'broken', build: () => { throw new Error('no'); } }, recipe('ok')],
      shadowModes: ['off'],
    });
    expect(result.failed).toEqual(['broken']);
    expect(result.objects).toBe(1);
    warn.mockRestore();
  });

  it('keeps the warm materials alive until dispose()', async () => {
    const { renderer, seen } = fakeRenderer();
    const result = await warmShaderPrograms(renderer, {
      targetScene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
      recipes: [recipe('a')],
      shadowModes: ['soft'],
    });
    const material = seen[0].materials[0];
    const dispose = vi.fn();
    material.addEventListener('dispose', dispose);
    expect(dispose).not.toHaveBeenCalled();
    result.dispose();
    result.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});

describe('warmup shadow modes', () => {
  it('warms one mode on every preset: the adaptive step down shares its shadow type (#574 E.2)', () => {
    for (const q of ['low', 'medium', 'high', 'ultra'] as const) {
      expect(warmupShadowModes(q)).toEqual(['soft']);
    }
    expect(shadowStateFor('off')).toEqual({ enabled: false, type: null });
    expect(shadowStateFor('soft')).toEqual({ enabled: true, type: THREE.PCFShadowMap });
  });
});
