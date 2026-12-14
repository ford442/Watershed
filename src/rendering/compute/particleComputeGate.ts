/**
 * particleComputeGate.ts — does this session run particles as GPU compute? (#595 A.1)
 *
 * Yes when all of these hold:
 * - the renderer is three's node renderer and has `compute` (WebGPU, or the
 *   WebGL2 node backend's transform-feedback path);
 * - the lazy compute modules are loaded (they ride the node-material chunk,
 *   which the renderer factory awaits before the scene builds).
 *
 * Every production session satisfies both. A host that gets null (a test
 * double with no renderer, or a scene that mounts before the chunk lands)
 * draws nothing or keeps its own plain-JS fallback; there is no CPU / WASM
 * integrate any more.
 *
 * Three-free on purpose: hosts import this statically, and reach the
 * compute modules (which import `three/webgpu`) only as `recipes`, through
 * the lazy cache — they never import `particleBursts.ts` either, which would
 * pull the burst ring and queue into the entry chunk.
 */
import { getLoadedNodeMaterials } from '../../materials/nodeMaterials';
import type { ParticleRecipesModule } from '../../materials/nodeMaterials';
import type { ComputeCapableRenderer } from './particleCompute';
import { detectActiveBackend } from '../rendererState';

export interface ParticleGpu {
  /** Each host's fields and bursts (`particleRecipes.ts`). */
  recipes: ParticleRecipesModule;
  renderer: ComputeCapableRenderer;
  /** Native WebGPU (not the WebGL2 backend): the tiers that size fields by fill rate read it. */
  nativeWebGPU: boolean;
}

/** Three's node renderer (either backend) — the only renderer with `compute`. */
export function isComputeCapableRenderer(gl: unknown): gl is ComputeCapableRenderer {
  const r = gl as { isWebGPURenderer?: boolean; compute?: unknown } | null;
  return r?.isWebGPURenderer === true && typeof r.compute === 'function';
}

/** The GPU particle path for renderer `gl`, or null without compute. */
export function resolveParticleGpu(gl: unknown): ParticleGpu | null {
  if (!isComputeCapableRenderer(gl)) return null;
  const nodes = getLoadedNodeMaterials();
  if (!nodes) return null;
  return { recipes: nodes.particles, renderer: gl, nativeWebGPU: detectActiveBackend(gl as never) === 'webgpu' };
}
