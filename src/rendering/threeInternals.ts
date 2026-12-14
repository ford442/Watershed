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
 * | `euler / quaternion._onChangeCallback` | Euler / Quaternion                  | restore a camera without a re-sync     |
 */

interface BackendShape {
  isWebGPUBackend?: boolean;
  device?: GPUDevice | null;
  state?: { setReversedDepth?(reversed: boolean): void } | null;
}

interface NodeRendererShape {
  isWebGPURenderer?: boolean;
  backend?: BackendShape | null;
  _pipelines?: { caches?: unknown } | null;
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
