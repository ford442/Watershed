/**
 * waterNodeUniforms — the uniform-node record of the TSL water material
 * (WaterNodeMaterial split): per-key node typing and the builder that turns
 * `createWaterUniformValues` into nodes.
 */

import * as THREE from 'three';
import type { Node, TextureNode, UniformNode } from 'three/webgpu';
import { texture, uniform } from 'three/tsl';
import type { FloatUniform } from '../tsl/nodeTypes';
import {
  WATER_TEXTURE_UNIFORM_NAMES,
  WATER_UNIFORM_NAMES,
  createWaterUniformValues,
  type WaterUniformInit,
  type WaterUniformName,
} from './waterUniformSpec';

/** 1×1 black texture — stands in for an unbound sampler (TSL needs a real texture). */
const BLACK_PIXEL = (() => {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
})();

/**
 * Node handle for a uniform — an identity pass-through. Each uniform node is
 * typed by what it carries (see `WaterUniformNodes`), so `nd` preserves that.
 */
export const nd = <T extends Node>(u: T): T => u;

/** Uniform-node record, `.value`-addressable exactly like THREE.IUniform. */
export type WaterNodeUniforms = Record<WaterUniformName, { value: unknown }>;

type WaterTextureUniformName = 'flowMap' | 'sweHeightMap' | 'sweFlowMap' | 'reflectionTexture' | 'fieldMap';
type WaterColorUniformName =
  | 'waterColor'
  | 'deepColor'
  | 'foamColor'
  | 'edgeHighlight'
  | 'readWaterTongue'
  | 'readWaterLine'
  | 'readWaterEddy';
type WaterVec3UniformName = 'vehiclePos' | 'vehicleVelocity' | 'sunDir' | 'sunWorldPos' | 'vortexCenter';
type WaterVec2UniformName = 'sweOrigin' | 'sweGridSize' | 'fieldOrigin';

/**
 * The same record as `WaterNodeUniforms`, typed per key by the node each uniform
 * actually is (mirrors the value kinds in `createWaterUniformValues`).
 */
export type WaterUniformNodes = {
  [K in WaterUniformName]: K extends WaterTextureUniformName
    ? TextureNode
    : K extends WaterColorUniformName
      ? UniformNode<'color', THREE.Color>
      : K extends WaterVec3UniformName
        ? UniformNode<'vec3', THREE.Vector3>
        : K extends WaterVec2UniformName
          ? UniformNode<'vec2', THREE.Vector2>
          : FloatUniform;
};

export function buildUniformNodes(init: WaterUniformInit): WaterUniformNodes {
  const values = createWaterUniformValues(init);
  const uniforms = {} as Record<WaterUniformName, Node>;

  for (const name of WATER_UNIFORM_NAMES) {
    if (WATER_TEXTURE_UNIFORM_NAMES.includes(name)) {
      // TextureNode carries `.value`, so a later `uniforms.sweHeightMap.value = tex`
      // from the render loop rebinds the sampler without rebuilding the graph.
      uniforms[name] = texture((values[name] as THREE.Texture | null) ?? BLACK_PIXEL);
      continue;
    }
    uniforms[name] = uniform(values[name] as never);
  }

  return uniforms as WaterUniformNodes;
}
