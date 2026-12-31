/**
 * threeInternals — the one module that reaches into three's private or unstable
 * surface (#623 C). Everything here is pinned to `three@0.185.0`:
 * `threeInternals.test.ts` constructs the real classes and fails, by name, when
 * a bump moves a member. A black frame in production would not name it.
 * ESLint (`THREE_INTERNALS` in eslint.config.js) bans these reaches anywhere
 * else in src/. The bump procedure is in docs/reference/RENDERER.md
 * ("Bumping three").
 *
 * Structural types only: importing `three/webgpu` here would put the node stack
 * in the entry chunk (the build's --chunks check), and every caller already
 * holds the renderer it asks about.
 *
 * | Reach                                  | Owner in three (0.185)              | Why we need it                         |
 * |----------------------------------------|-------------------------------------|----------------------------------------|
 * | `renderer.backend.isWebGPUBackend`     | WebGPUBackend (flag)                | native WebGPU vs the WebGL2 fallback   |
 * | `renderer.backend.device`              | WebGPUBackend.device                | the session GPUDevice (gpuChores)      |
 * | `renderer.backend.state.setReversedDepth` | WebGLBackend.state (WebGLState)  | forward-Z on the WebGL2 fallback       |
 * | `renderer._pipelines.caches`           | Renderer._pipelines (Pipelines)     | live program count (one link each)     |
 * | `renderer._pipelines._release*`       | Pipelines                           | a program stays linked for its return  |
 * | `renderer._objects.createRenderObject` | Renderer._objects (RenderObjects)   | free a mesh's compiled state with it   |
 * | `renderer._attributes.delete`          | Renderer._attributes (Attributes)   | and the buffers of its instances       |
 * | `renderer._bindings._destroyBindings`  | Bindings; Textures' `bindGroups`    | a texture lets go of freed uniforms    |
 * | `renderer.backend.vaoCache`            | WebGLBackend.vaoCache               | a vertex array goes with its buffers   |
 * | `euler / quaternion._onChangeCallback` | Euler / Quaternion                  | restore a camera without a re-sync     |
 */

interface BackendShape {
  isWebGPUBackend?: boolean;
  device?: GPUDevice | null;
  state?: { setReversedDepth?(reversed: boolean): void } | null;
  vaoCache?: Record<string, unknown>;
  get?(object: unknown): { id?: number };
  destroyAttribute?(attribute: unknown): void;
}

interface NodeRendererShape {
  isWebGPURenderer?: boolean;
  backend?: BackendShape | null;
  _pipelines?: { caches?: unknown; _releasePipeline?: (pipeline: unknown) => void; _releaseProgram?: (program: unknown) => void } | null;
  _attributes?: { delete?(attribute: unknown): unknown } | null;
  _bindings?: { _destroyBindings?: (groups: readonly BindGroupShape[]) => void; has?(group: unknown): boolean } | null;
  _textures?: { get?(texture: unknown): { bindGroups?: Set<unknown> } } | null;
  _objects?: { createRenderObject?: (...args: unknown[]) => RenderObjectShape } | null;
}

/** The uniforms and textures bound together for a draw. */
interface BindGroupShape {
  bindings: ReadonlyArray<{ isSampler?: boolean; texture?: unknown }>;
}

/** One (object, material, pass, lights) draw, and what frees its bindings, pipeline and node state. */
interface RenderObjectShape {
  object: InstancedObject;
  /** Null until the object is first drawn. */
  _nodeBuilderState?: { nodeAttributes: ReadonlyArray<{ node?: { attribute?: NodeAttribute } | null }> } | null;
  onDispose: (() => void) | null;
  dispose(): void;
}

interface InstancedObject {
  isInstancedMesh?: boolean;
  instanceMatrix: { array: ArrayLike<number> };
  instanceColor: { array: ArrayLike<number> } | null;
  addEventListener(type: 'dispose', listener: () => void): void;
  removeEventListener(type: 'dispose', listener: () => void): void;
}

interface NodeAttribute {
  array?: ArrayLike<number>;
  data?: { stride?: number; array?: ArrayLike<number> };
}

function nodeRenderer(renderer: unknown): NodeRendererShape | null {
  return renderer && typeof renderer === 'object' ? (renderer as NodeRendererShape) : null;
}

/** The renderer's backend is native WebGPU (not three's WebGL2 fallback, not a WebGLRenderer). */
export function isNativeWebGpuBackend(renderer: unknown): boolean {
  return nodeRenderer(renderer)?.backend?.isWebGPUBackend === true;
}

/** The native WebGPU backend's device; null on the WebGL2 backend or before `init()`. */
export function nativeGpuDevice(renderer: unknown): GPUDevice | null {
  const backend = nodeRenderer(renderer)?.backend;
  return backend?.isWebGPUBackend === true ? (backend.device ?? null) : null;
}

/**
 * The WebGL2 backend's depth convention, set on its state. False when the
 * renderer has no WebGL2 backend state (native WebGPU, or before `init()`).
 */
export function setWebGlBackendReversedDepth(renderer: unknown, reversed: boolean): boolean {
  const backend = nodeRenderer(renderer)?.backend;
  if (!backend || backend.isWebGPUBackend === true || typeof backend.state?.setReversedDepth !== 'function') return false;
  backend.state.setReversedDepth(reversed);
  return true;
}

/**
 * The node renderer's live pipeline cache (`Pipelines.caches`: one entry per
 * vertex/fragment pair and render state, exactly one linked program each on the
 * WebGL2 backend). Null before `init()`, on a non-node renderer, or when a three
 * version moved the field: callers then report "not listed", never a wrong count.
 */
export function rendererPipelineCache(renderer: unknown): ReadonlyMap<unknown, object> | null {
  const node = nodeRenderer(renderer);
  if (node?.isWebGPURenderer !== true) return null;
  const caches = node._pipelines?.caches;
  return caches instanceof Map ? (caches as ReadonlyMap<unknown, object>) : null;
}

/**
 * Keep every program linked once it has been. three unlinks one with its last render object, and a
 * run brings the same few back: with each segment's own materials freed (#684), an expedition
 * linked one it had linked before every six seconds, in the frame that mounted a segment. What is
 * kept is as many programs as the content and the presets have, not as many as there were meshes.
 * After `init()`. False on a renderer without the cache.
 */
export function keepProgramsLinked(renderer: unknown): boolean {
  const pipelines = nodeRenderer(renderer)?._pipelines;
  if (typeof pipelines?._releasePipeline !== 'function' || typeof pipelines._releaseProgram !== 'function') return false;
  pipelines._releasePipeline = () => {};
  pipelines._releaseProgram = () => {};
  return true;
}

/** The buffers three made of a mesh's own instances: its matrices (this frame's and the last one's) and colours. */
function instanceBuffers({ object, _nodeBuilderState }: RenderObjectShape): NodeAttribute[] {
  const matrices = object.instanceMatrix.array;
  return (_nodeBuilderState?.nodeAttributes ?? []).flatMap(({ node }) => {
    const attribute = node?.attribute;
    const own =
      (attribute?.data?.stride === 16 && attribute.data.array?.length === matrices.length) ||
      (attribute?.array !== undefined && attribute.array === object.instanceColor?.array);
    return attribute && own ? [attribute] : [];
  });
}

/**
 * Free what an `InstancedMesh` was compiled to when the mesh is disposed (R3F does that on unmount;
 * `InstancePool` when it grows or retires). three frees a render object only with its *material*,
 * keys the node state of an instanced mesh by the mesh itself, and frees the instances' buffers
 * with one render object of the *geometry*: under a material and a geometry that outlive its
 * meshes, every segment that mounted left its uniform buffers, its node graph and its matrices
 * behind for the rest of the run (#684: an expedition's heap doubled in twenty minutes). After
 * `init()`. False on a renderer without the factory, which is then left as it is.
 */
export function freeStateWithInstancedMesh(renderer: unknown): boolean {
  const node = nodeRenderer(renderer);
  const objects = node?._objects;
  const attributes = node?._attributes;
  const create = objects?.createRenderObject;
  if (!objects || typeof create !== 'function' || typeof attributes?.delete !== 'function') return false;
  objects.createRenderObject = (...args) => {
    const renderObject = create.apply(objects, args);
    const { object } = renderObject;
    if (object.isInstancedMesh !== true) return renderObject;
    // Its material may go first: from then on only the buffers are held, until the mesh goes too.
    let alive: RenderObjectShape | null = renderObject;
    let release = renderObject.onDispose;
    let buffers: NodeAttribute[] = [];
    renderObject.onDispose = () => {
      if (alive) buffers = instanceBuffers(alive);
      release?.();
      alive = release = null;
    };
    const onMeshDispose = () => {
      object.removeEventListener('dispose', onMeshDispose);
      alive?.dispose();
      for (const buffer of buffers) attributes.delete?.(buffer);
      buffers = [];
    };
    object.addEventListener('dispose', onMeshDispose);
    return renderObject;
  };
  return true;
}

/**
 * Take a freed draw's bind groups out of the textures they sampled. A texture lists every group
 * that ever sampled it, to rebind them when it is disposed, and never drops one: the rock set and
 * the shadow map held the uniforms of every segment that had gone by (#684). After `init()`. False
 * on a renderer without them.
 */
export function forgetFreedBindGroups(renderer: unknown): boolean {
  const node = nodeRenderer(renderer);
  const bindings = node?._bindings;
  const textures = node?._textures;
  const destroy = bindings?._destroyBindings;
  if (!bindings || typeof destroy !== 'function' || typeof bindings.has !== 'function' || typeof textures?.get !== 'function') return false;
  bindings._destroyBindings = (groups) => {
    // Read first: a freed binding has let go of its texture.
    const sampled = groups.map((group) => group.bindings.flatMap((binding) => (binding.isSampler && binding.texture ? [binding.texture] : [])));
    destroy.call(bindings, groups);
    groups.forEach((group, i) => {
      // Still there: a group that other draws share.
      if (bindings.has?.(group)) return;
      for (const texture of sampled[i] ?? []) textures.get?.(texture).bindGroups?.delete(group);
    });
  };
  return true;
}

/**
 * WebGL2 backend: forget a vertex array with the first of its buffers that is destroyed. three
 * never does, and a vertex array keeps the memory of its deleted buffers. It is let go, not
 * deleted: a draw still holding it goes on, and the browser frees it after the last. After
 * `init()`. False on native WebGPU, which has none.
 */
export function forgetVertexArraysWithBuffers(renderer: unknown): boolean {
  const backend = nodeRenderer(renderer)?.backend;
  const cache = backend?.vaoCache;
  const destroy = backend?.destroyAttribute;
  if (!backend || !cache || typeof destroy !== 'function' || typeof backend.get !== 'function') return false;
  backend.destroyAttribute = (attribute) => {
    const id = backend.get?.(attribute).id;
    destroy.call(backend, attribute);
    if (id === undefined) return;
    // A key is its buffers' ids: ':12:13:14'.
    for (const key of Object.keys(cache)) if (`${key}:`.includes(`:${id}:`)) delete cache[key];
  };
  return true;
}

interface SyncedRotation {
  _onChangeCallback: () => void;
}

/**
 * Run `apply` with the rotation <-> quaternion sync of `rotation` and
 * `quaternion` switched off (each `copy` would otherwise rewrite the other from
 * itself, which is not bit-exact), then restore both callbacks.
 */
export function withRotationSyncPaused(rotation: object, quaternion: object, apply: () => void): void {
  const r = rotation as SyncedRotation;
  const q = quaternion as SyncedRotation;
  const onRotation = r._onChangeCallback;
  const onQuaternion = q._onChangeCallback;
  const noop = () => {};
  r._onChangeCallback = noop;
  q._onChangeCallback = noop;
  try {
    apply();
  } finally {
    r._onChangeCallback = onRotation;
    q._onChangeCallback = onQuaternion;
  }
}
