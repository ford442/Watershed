/**
 * WaterNodeMaterial.ts — the TSL/NodeMaterial water surface.
 *
 * It renders under three's node renderer (WebGPURenderer: native WebGPU, or its
 * WebGL2 backend).
 *
 * STAGE SPLIT (#399 phase A): the displacement field, its 4-sample normal, the wave
 * and current scalars, the world position, and the view direction are computed once
 * in the VERTEX stage and interpolated (`vNormal` / `vWave` / `vCurrent` /
 * `vWorldPos` / `vViewDir`), so the fragment stage does not re-evaluate the
 * displacement field five times per pixel.
 *
 * The flow-map branch is a BUILD-time variant keyed on whether a flow map was
 * supplied, not a runtime uniform, so a boot without a flow map pays no sampler cost.
 */

import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import { float, positionLocal, vec3 } from 'three/tsl';
import { buildUniformNodes, type WaterNodeUniforms } from './waterNodeUniforms';
import { buildFlowBias, buildSurfaceVaryings } from './waterNodeSurface';
import { buildColorNode } from './waterNodeColor';
import type { WaterUniformInit } from './waterUniformSpec';
import { WATER_SHADER } from '../../constants/game';
import { setMotionReactive } from '../tsl/motionReactive';

export interface WaterNodeMaterial extends MeshBasicNodeMaterial {
  uniforms: WaterNodeUniforms;
  /** Node graph slot — assigned once at build time. */
  positionNode: Node | null;
}

/**
 * Build the TSL water material. The returned material carries a `uniforms`
 * record keyed by `WATER_UNIFORM_NAMES`, so FlowingWater's per-frame update loop
 * is a plain `.value` write.
 */
export function createWaterNodeMaterial(init: WaterUniformInit): WaterNodeMaterial {
  const uniforms = buildUniformNodes(init);
  // A material is rebuilt when the flow map appears or disappears.
  const flowBias = buildFlowBias(uniforms, init.flowMap != null);
  const surface = buildSurfaceVaryings(uniforms, flowBias);

  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  }) as WaterNodeMaterial;

  // positionNode is LOCAL space; `surface.displacedY` already carries both the
  // procedural field (local XZ) and the SWE sample (world XZ), as one
  // `d + sweD` added to the local y.
  material.positionNode = positionLocal.add(
    vec3(float(0), surface.displacedY, float(0)),
  ) as never;

  material.colorNode = buildColorNode(uniforms, surface, flowBias) as never;
  setMotionReactive(material, WATER_SHADER.MOTION_REACTIVE);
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
