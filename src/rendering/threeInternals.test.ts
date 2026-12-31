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
import {
  BoxGeometry,
  Color,
  Euler,
  InstancedBufferAttribute,
  InstancedInterleavedBuffer,
  InstancedMesh,
  InterleavedBufferAttribute,
  Mesh,
  MeshBasicMaterial,
  Quaternion,
  REVISION,
  Texture,
} from 'three';
import WebGPURenderer from 'three/src/renderers/webgpu/WebGPURenderer.js';
import WebGLBackend from 'three/src/renderers/webgl-fallback/WebGLBackend.js';
import WebGPUBackend from 'three/src/renderers/webgpu/WebGPUBackend.js';
// @ts-expect-error — @types/three declares no Pipelines.
import Pipelines from 'three/src/renderers/common/Pipelines.js';
// @ts-expect-error — @types/three declares no Attributes.
import Attributes from 'three/src/renderers/common/Attributes.js';
// @ts-expect-error — @types/three declares no Bindings.
import Bindings from 'three/src/renderers/common/Bindings.js';
// @ts-expect-error — @types/three declares no BindGroup.
import BindGroup from 'three/src/renderers/common/BindGroup.js';
// @ts-expect-error — @types/three declares no SampledTexture.
import { SampledTexture } from 'three/src/renderers/common/SampledTexture.js';
// @ts-expect-error — @types/three declares no RenderObjects.
import RenderObjects from 'three/src/renderers/common/RenderObjects.js';
// @ts-expect-error — @types/three declares no WebGLState.
import WebGLState from 'three/src/renderers/webgl-fallback/utils/WebGLState.js';
import { describe, expect, it } from 'vitest';
import {
  forgetFreedBindGroups,
  forgetVertexArraysWithBuffers,
  freeStateWithInstancedMesh,
  isNativeWebGpuBackend,
  keepProgramsLinked,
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

  it('a program stays linked after the last thing drawn with it (#684)', () => {
    const drop = (install: boolean): boolean => {
      const pipelines = new Pipelines({ destroyProgram() {} }, null, { destroyProgram() {} }) as {
        caches: Map<string, unknown>;
        get(object: object): { pipeline?: unknown };
        delete(object: object): void;
      };
      if (install) expect(keepProgramsLinked({ isWebGPURenderer: true, _pipelines: pipelines })).toBe(true);
      const program = (stage: string) => ({ usedTimes: 1, code: stage, stage });
      const pipeline = { cacheKey: 'k', usedTimes: 1, vertexProgram: program('vertex'), fragmentProgram: program('fragment') };
      pipelines.caches.set('k', pipeline);
      const drawn = {};
      pipelines.get(drawn).pipeline = pipeline;
      pipelines.delete(drawn);
      return pipelines.caches.has('k');
    };
    expect(drop(false)).toBe(false);
    expect(drop(true)).toBe(true);
    expect(keepProgramsLinked({ isWebGPURenderer: true, _pipelines: null })).toBe(false);
  });

  describe('an InstancedMesh takes its compiled state with it (#684)', () => {
    const instanced = (material = new MeshBasicMaterial()) => {
      const mesh = new InstancedMesh(new BoxGeometry(), material, 2);
      mesh.setColorAt(0, new Color());
      return mesh;
    };

    /** The real RenderObjects and Attributes over counters: what is still held once `object` was drawn. */
    function drawn(object: Mesh, install = true) {
      const held = { pipelines: 1, bindings: 1, nodes: 1, buffers: [] as unknown[] };
      const drop = (list: unknown[], x: unknown) => list.splice(list.indexOf(x), 1);
      const backend = { destroyAttribute: (x: unknown) => drop(held.buffers, x), createAttribute: (x: unknown) => held.buffers.push(x) };
      const attributes = new Attributes(backend, { destroyAttribute() {}, createAttribute() {} }) as {
        update(attribute: unknown, type: number): void;
      };
      const matrices = new InstancedInterleavedBuffer((object as InstancedMesh).instanceMatrix?.array ?? new Float32Array(32), 16, 1);
      const last = new InstancedInterleavedBuffer(new Float32Array(matrices.array.length), 16, 1);
      const colour = new InstancedBufferAttribute((object as InstancedMesh).instanceColor?.array ?? new Float32Array(6), 3);
      const shared = new InstancedBufferAttribute(new Float32Array(2), 1);
      const own = [new InterleavedBufferAttribute(matrices, 4, 0), new InterleavedBufferAttribute(last, 4, 0), colour];
      const nodeAttributes = [{ name: 'position' }, ...[...own, shared].map((attribute) => ({ node: { attribute } }))];
      const nodes = { delete: () => (held.nodes -= 1), getForRender: () => ({ nodeAttributes }), getCacheKey: () => 0 };
      const renderer = {
        isWebGPURenderer: true,
        _currentSourceMaterial: null,
        _objects: null as unknown,
        _attributes: attributes,
        contextNode: { id: 0, version: 0 },
      };
      const objects = new RenderObjects(
        renderer,
        nodes,
        {},
        { delete: () => (held.pipelines -= 1) },
        { deleteForRender: () => (held.bindings -= 1) },
        {},
      ) as { createRenderObject(...args: unknown[]): { getAttributes(): unknown[] } };
      renderer._objects = objects;
      if (install) expect(freeStateWithInstancedMesh(renderer)).toBe(true);
      const renderObject = objects.createRenderObject(nodes, {}, renderer, object, object.material, {}, {}, {}, {}, null, 'default');
      const VERTEX = 1;
      for (const attribute of renderObject.getAttributes()) attributes.update(attribute, VERTEX);
      return { held, own, shared, position: object.geometry.getAttribute('position') };
    }

    it('three alone keeps it: why this exists', () => {
      const mesh = instanced();
      const { held, own, shared, position } = drawn(mesh, false);
      mesh.dispose();
      expect(held).toEqual({ pipelines: 1, bindings: 1, nodes: 1, buffers: [position, ...own, shared] });
    });

    it('is freed with the mesh under a material and geometry that live on, their buffers left alone', () => {
      const mesh = instanced();
      const { held, shared, position } = drawn(mesh);
      mesh.dispose();
      expect(held).toEqual({ pipelines: 0, bindings: 0, nodes: 0, buffers: [position, shared] });
    });

    it('is freed once when the material goes first, the instance buffers with the mesh', () => {
      const material = new MeshBasicMaterial();
      const mesh = instanced(material);
      const { held, own, shared, position } = drawn(mesh);
      material.dispose();
      expect(held).toEqual({ pipelines: 0, bindings: 0, nodes: 0, buffers: [position, ...own, shared] });
      mesh.dispose();
      expect(held).toEqual({ pipelines: 0, bindings: 0, nodes: 0, buffers: [position, shared] });
    });

    it('leaves a plain mesh, and a renderer without the factory, to three', () => {
      const material = new MeshBasicMaterial();
      const { held } = drawn(new Mesh(new BoxGeometry(), material));
      expect(held).toMatchObject({ pipelines: 1, bindings: 1, nodes: 1 });
      material.dispose();
      expect(held).toMatchObject({ pipelines: 0, bindings: 0, nodes: 0 });
      expect(freeStateWithInstancedMesh({ isWebGPURenderer: true, _objects: null })).toBe(false);
      expect(freeStateWithInstancedMesh(null)).toBe(false);
    });

    it('has the factory and the attributes where it looks, before init() too', () => {
      const renderer = new WebGPURenderer({ forceWebGL: true });
      expect(['_objects', '_attributes', '_bindings', '_textures'].every((member) => member in renderer)).toBe(true);
      expect(freeStateWithInstancedMesh(renderer)).toBe(false);
    });
  });

  it('a texture lets go of the bind groups of what is no longer drawn (#684)', () => {
    const draw = (install: boolean) => {
      const texture = new Texture();
      const data = { bindGroups: new Set<unknown>() };
      const textures = { get: () => data, updateTexture() {} };
      const backend = { get: () => ({}), createBindings() {}, updateBindings() {}, deleteBindGroupData() {} };
      const bindings = new Bindings(backend, { updateGroup: () => true }, textures, {}, {}, {}) as {
        _createBindings(groups: unknown[]): void;
        _updateBindings(groups: unknown[]): void;
        _destroyBindings(groups: unknown[]): void;
      };
      if (install) expect(forgetFreedBindGroups({ isWebGPURenderer: true, _bindings: bindings, _textures: textures })).toBe(true);
      const group = new BindGroup('object', [new SampledTexture('map', texture)]) as object;
      const shared = new BindGroup('render', [new SampledTexture('shadow', texture)]) as object;
      // Two draws: each its own group, and the one of the pass.
      bindings._createBindings([group, shared]);
      bindings._createBindings([shared]);
      bindings._updateBindings([group, shared]);
      expect([...data.bindGroups]).toEqual([group, shared]);
      bindings._destroyBindings([group, shared]);
      return { left: [...data.bindGroups], group, shared };
    };
    const three = draw(false);
    expect(three.left).toEqual([three.group, three.shared]);
    const fixed = draw(true);
    expect(fixed.left).toEqual([fixed.shared]);
    expect(forgetFreedBindGroups({ isWebGPURenderer: true, _bindings: null })).toBe(false);
  });

  it('a vertex array is forgotten with the first of its buffers (#684)', () => {
    const backend = new WebGLBackend({}) as unknown as {
      vaoCache: Record<string, unknown>;
      get(object: object): { id?: number };
      _getVaoKey(attributes: object[]): string;
      destroyAttribute(attribute: object): void;
      attributeUtils: { destroyAttribute(attribute: object): void };
    };
    const [a, b, c] = [{}, {}, {}] as [object, object, object];
    [a, b, c].forEach((attribute, i) => (backend.get(attribute).id = [1, 11, 2][i]!));
    const destroyed: object[] = [];
    backend.attributeUtils = { destroyAttribute: (attribute) => destroyed.push(attribute) };
    for (const attributes of [[a, b], [b, c], [c]]) backend.vaoCache[backend._getVaoKey(attributes)] = {};
    expect(forgetVertexArraysWithBuffers({ isWebGPURenderer: true, backend })).toBe(true);
    backend.destroyAttribute(a);
    expect(destroyed).toEqual([a]);
    expect(Object.keys(backend.vaoCache)).toEqual([backend._getVaoKey([b, c]), backend._getVaoKey([c])]);
    // Native WebGPU has no vertex arrays.
    expect(forgetVertexArraysWithBuffers({ isWebGPURenderer: true, backend: new WebGPUBackend({}) })).toBe(false);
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
