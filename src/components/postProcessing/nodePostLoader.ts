/**
 * nodePostLoader — lazy loader for the node post pipeline (epic #434 B2).
 *
 * Same contract as `loadNodeMaterials()`: `three/webgpu` stays out of the main
 * chunk, and `createGameRenderer` awaits this while building the node renderer,
 * so `PostProcessingPipeline` can read the module synchronously on mount.
 */

export type NodePostModule = typeof import('./nodePostPipeline');

let cached: NodePostModule | null = null;
let pending: Promise<NodePostModule> | null = null;

/** Load (or return the cached) node post module. Safe to call repeatedly. */
export function loadNodePost(): Promise<NodePostModule> {
  if (cached) return Promise.resolve(cached);
  if (pending) return pending;
  pending = import('./nodePostPipeline').then((mod) => {
    cached = mod;
    pending = null;
    return mod;
  });
  return pending;
}

/** The loaded module. Throws if `loadNodePost()` has not resolved: the renderer boot awaits it. */
export function requireNodePost(): NodePostModule {
  if (cached === null) {
    throw new Error('[Post] node post module not loaded: await loadNodePost() before building the post driver.');
  }
  return cached;
}
