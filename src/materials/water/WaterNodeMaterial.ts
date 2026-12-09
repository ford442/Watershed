/**
 * WaterNodeMaterial.ts — TSL/NodeMaterial port of the FlowingWater surface.
 *
 * Path A of #256: this is the `?material=tsl` implementation of the water shader.
 * It renders only under a node-capable renderer (WebGPURenderer, WebGL2 backend by
 * default) — classic THREE.WebGLRenderer has no node pipeline.
 *
 * PARITY: the displacement, foam, depth-tint, fresnel, caustics, specular, planar
 * reflection, god-ray, and alpha math below are line-for-line ports of the GLSL in
 * FlowingWater.tsx, using the same WATER_SHADER constants, so the two backends can
 * be compared directly.
 *
 * STAGE SPLIT (#399 phase A): the displacement field, its 4-sample normal, the wave
 * and current scalars, the world position, and the view direction are computed once
 * in the VERTEX stage and interpolated — the same varying set the GLSL vertex shader
 * writes (`vNormal` / `vWave` / `vCurrent` / `vWorldPos` / `vViewDir`). The fragment
 * stage no longer re-evaluates the displacement field five times per pixel.
 *
 * The flow-map branch mirrors the GLSL `USE_FLOWMAP` define: it is a BUILD-time
 * variant keyed on whether a flow map was supplied, not a runtime uniform, so a
 * boot without a flow map pays no sampler cost — exactly like the define.
 *
 * KNOWN GAP vs the GLSL surface (tracked in docs/reference/RENDERER.md):
 *   - dynamic per-biome fragment shader overrides (`useShaderLoader`). That hook
 *     fetches GLSL SOURCE TEXT from a backend and swaps it into the ShaderMaterial;
 *     there is no node-graph equivalent of "compile this string", so it is
 *     permanently GLSL-only rather than an unfinished port. A biome that sets
 *     `shaderId` gets its custom look on `?material=glsl` only.
 */

import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import { float, positionLocal, vec3 } from 'three/tsl';
import { buildUniformNodes, type WaterNodeUniforms } from './waterNodeUniforms';
import { buildFlowBias, buildSurfaceVaryings } from './waterNodeSurface';
import { buildColorNode } from './waterNodeColor';
import type { WaterUniformInit } from './waterUniformSpec';

export interface WaterNodeMaterial extends MeshBasicNodeMaterial {
  uniforms: WaterNodeUniforms;
  /** Node graph slot — assigned once at build time. */
  positionNode: Node | null;
}

/**
 * Build the TSL water material. The returned material carries a `uniforms`
 * record with the same keys as the GLSL ShaderMaterial, so FlowingWater's
 * per-frame update loop is backend-agnostic.
 */
export function createWaterNodeMaterial(init: WaterUniformInit): WaterNodeMaterial {
  const uniforms = buildUniformNodes(init);
  // Mirrors the GLSL `USE_FLOWMAP` define, which FlowingWater sets from the same
  // texture. A material is rebuilt when the flow map appears or disappears.
  const flowBias = buildFlowBias(uniforms, init.flowMap != null);
  const surface = buildSurfaceVaryings(uniforms, flowBias);

  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  }) as WaterNodeMaterial;

  // positionNode is LOCAL space; `surface.displacedY` already carries both the
  // procedural field (local XZ) and the SWE sample (world XZ), exactly as the
  // GLSL vertex stage adds `d + sweD` to `pos.y`.
  material.positionNode = positionLocal.add(
    vec3(float(0), surface.displacedY, float(0)),
  ) as never;

  material.colorNode = buildColorNode(uniforms, surface, flowBias) as never;
  material.uniforms = uniforms;
  material.userData['materialBackend'] = 'tsl';
  material.userData['waterFlowMapVariant'] = init.flowMap != null;

  return material;
}

/** True when a material was produced by this module. */
export function isWaterNodeMaterial(material: unknown): material is WaterNodeMaterial {
  return (
    !!material &&
    typeof material === 'object' &&
    (material as { userData?: { materialBackend?: string } }).userData?.materialBackend === 'tsl'
  );
}
