/**
 * particleComputeGate.ts — does this session run particles as GPU compute? (#595 A.1)
 *
 * Yes when all of these hold:
 * - the scene builds node materials (the default since #609; not the
 *   `?material=glsl` escape hatch) — compute needs three's node renderer;
 * - that renderer has `compute` (WebGPU, or the WebGL2 node backend's
 *   transform-feedback path) — never `THREE.WebGLRenderer`;
 * - the lazy compute modules are loaded (they ride the node-material chunk,
 *   which the renderer factory awaits before the scene builds);
 * - `?particles=cpu` is not set.
 *
 * Otherwise the hosts keep their CPU / WASM integrate (`systems/pools/
 * nativeParticles.ts`, #390), which is the documented fallback: a GLSL boot, a
 * node renderer that fell back to GLSL, or the A/B switch.
 *
 * Three-free on purpose: hosts import this statically, and reach the
 * compute modules (which import `three/webgpu`) only as `recipes`, through
 * the lazy cache — they never import `particleBursts.ts` either, which would
 * pull the burst ring and queue into the entry chunk.
 */
import { queryFlags } from '../../config/queryFlags';
import { getLoadedNodeMaterials } from '../../materials/nodeMaterials';
import type { ParticleRecipesModule } from '../../materials/nodeMaterials';
import { resolveMaterialBackend } from '../materialBackend';
import type { ComputeCapableRenderer } from './particleCompute';

export interface ParticleGpu {
  /** Each host's fields and bursts (`particleRecipes.ts`). */
  recipes: ParticleRecipesModule;
  renderer: ComputeCapableRenderer;
}

/** Three's node renderer (either backend) — the only renderer with `compute`. */
export function isComputeCapableRenderer(gl: unknown): gl is ComputeCapableRenderer {
  const r = gl as { isWebGPURenderer?: boolean; compute?: unknown } | null;
  return r?.isWebGPURenderer === true && typeof r.compute === 'function';
}

/** The GPU particle path for renderer `gl`, or null for the CPU / WASM one. */
export function resolveParticleGpu(gl: unknown): ParticleGpu | null {
  if (queryFlags().particles === 'cpu') return null;
  if (resolveMaterialBackend().backend !== 'tsl') return null;
  if (!isComputeCapableRenderer(gl)) return null;
  const nodes = getLoadedNodeMaterials();
  if (!nodes) return null;
  return { recipes: nodes.particles, renderer: gl };
}
