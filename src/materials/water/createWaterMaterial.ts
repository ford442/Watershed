/**
 * createWaterMaterial.ts — the water material host.
 *
 * One call site (`FlowingWater`) asks for "a water material" and gets the TSL node
 * material plus a `uniforms` record keyed by `waterUniformSpec`, so the per-frame
 * update loop pokes `uniforms.<name>.value` without knowing about the node graph.
 *
 * The node module is dynamically imported to keep `three/webgpu` out of the default
 * bundle (see nodeMaterials.ts); `createGameRenderer` awaits it before any scene
 * host runs, so this factory stays synchronous. A build error propagates.
 */

import { requireNodeMaterials } from '../nodeMaterials';
import type { WaterNodeMaterial } from './WaterNodeMaterial';
import type { WaterUniformInit, WaterUniformName } from './waterUniformSpec';

export interface WaterMaterialRequest {
  init: WaterUniformInit;
}

export interface WaterMaterialHandle {
  material: WaterNodeMaterial;
  uniforms: Record<WaterUniformName, { value: unknown }>;
}

/**
 * Build the water material.
 *
 * @example
 *   const { material, uniforms } = createWaterMaterial({
 *     init: { flowSpeed, waterColor, deepColor, foamColor, edgeHighlight },
 *   });
 */
export function createWaterMaterial(request: WaterMaterialRequest): WaterMaterialHandle {
  const material = requireNodeMaterials().water.createWaterNodeMaterial(request.init);
  return { material, uniforms: material.uniforms };
}
