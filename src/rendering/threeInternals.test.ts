// @vitest-environment jsdom
/**
 * #623 C: the members threeInternals.ts reaches, on the real three classes.
 *
 * Vitest aliases `three/webgpu` to a mock (vitest.config.ts), so these import
 * three's own sources by path. A three bump that moves a member fails here, by
 * name, instead of drawing a black frame. To bump: docs/reference/RENDERER.md,
 * "Bumping three".
 */
import { readFileSync } from 'node:fs';
import { Euler, Quaternion, REVISION } from 'three';
import WebGPURenderer from 'three/src/renderers/webgpu/WebGPURenderer.js';
import WebGLBackend from 'three/src/renderers/webgl-fallback/WebGLBackend.js';
import WebGPUBackend from 'three/src/renderers/webgpu/WebGPUBackend.js';
// @ts-expect-error — @types/three declares no Pipelines.
import Pipelines from 'three/src/renderers/common/Pipelines.js';
// @ts-expect-error — @types/three declares no WebGLState.
import WebGLState from 'three/src/renderers/webgl-fallback/utils/WebGLState.js';
import { describe, expect, it } from 'vitest';
import {
  isNativeWebGpuBackend,
  nativeGpuDevice,
  rendererPipelineCache,
  setWebGlBackendReversedDepth,
  withRotationSyncPaused,
} from './threeInternals';

/** The version every reach below was written against. Change it only with the RENDERER.md procedure. */
const PINNED = '0.185.0';

const readJson = (rel: string) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8')) as Record<string, unknown>;

describe('threeInternals: pinned to three@0.185.0 (#623 C)', () => {
  it('runs against exactly the pinned three', () => {
    const pkg = readJson('../../package.json') as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    expect(pkg.dependencies['three']).toBe(PINNED);
    expect(pkg.devDependencies['@types/three']).toBe(PINNED);
    expect(readJson('../../node_modules/three/package.json')['version']).toBe(PINNED);
    expect(REVISION).toBe(PINNED.split('.')[1]);
  });

  it('Renderer keeps the pipeline cache on _pipelines, a Map in Pipelines.caches', () => {
    const renderer = new WebGPURenderer({ forceWebGL: true });
    expect(renderer.isWebGPURenderer).toBe(true);
    expect('_pipelines' in renderer).toBe(true);
    // Before init() the field is null: the adapter says "not listed".
    expect(rendererPipelineCache(renderer)).toBeNull();
    const pipelines = new Pipelines(renderer.backend, null, renderer.info) as { caches: unknown };
    expect(pipelines.caches).toBeInstanceOf(Map);
    (renderer as unknown as { _pipelines: unknown })._pipelines = pipelines;
    expect(rendererPipelineCache(renderer)).toBe(pipelines.caches);
  });

  it('the WebGL2 backend is not native WebGPU and keeps its depth state on .state', () => {
    const renderer = new WebGPURenderer({ forceWebGL: true });
    expect(renderer.backend).toBeInstanceOf(WebGLBackend);
    expect(isNativeWebGpuBackend(renderer)).toBe(false);
    expect(nativeGpuDevice(renderer)).toBeNull();
    expect('state' in renderer.backend).toBe(true);
    expect(typeof (WebGLState as { prototype: Record<string, unknown> }).prototype['setReversedDepth']).toBe('function');
    // Before init() there is no state to set.
    expect(setWebGlBackendReversedDepth(renderer, false)).toBe(false);
    let reversed: boolean | null = null;
    (renderer.backend as unknown as { state: unknown }).state = { setReversedDepth: (r: boolean) => (reversed = r) };
    expect(setWebGlBackendReversedDepth(renderer, false)).toBe(true);
    expect(reversed).toBe(false);
  });

  it('the WebGPU backend flags itself and keeps its device on .device', () => {
    const backend = new WebGPUBackend({});
    expect((backend as unknown as { isWebGPUBackend: boolean }).isWebGPUBackend).toBe(true);
    expect('device' in backend).toBe(true);
    const device = {} as GPUDevice;
    (backend as unknown as { device: GPUDevice }).device = device;
    const renderer = { isWebGPURenderer: true, backend };
    expect(isNativeWebGpuBackend(renderer)).toBe(true);
    expect(nativeGpuDevice(renderer)).toBe(device);
    expect(setWebGlBackendReversedDepth(renderer, false)).toBe(false);
  });

  it('Euler and Quaternion sync through _onChangeCallback, paused and restored', () => {
    const rotation = new Euler();
    const quaternion = new Quaternion();
    const synced: string[] = [];
    rotation._onChange(() => synced.push('rotation'));
    quaternion._onChange(() => synced.push('quaternion'));
    expect('_onChangeCallback' in rotation && '_onChangeCallback' in quaternion).toBe(true);
    withRotationSyncPaused(rotation, quaternion, () => {
      rotation.set(0.1, 0.2, 0.3);
      quaternion.set(0, 0, 0, 1);
    });
    expect(synced).toEqual([]);
    rotation.set(0.4, 0.5, 0.6);
    expect(synced).toEqual(['rotation']);
  });
});
