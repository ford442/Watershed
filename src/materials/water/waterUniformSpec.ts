/**
 * waterUniformSpec.ts — the single uniform contract of the water surface.
 *
 * `FlowingWater` drives the water surface by poking `material.uniforms.<name>.value`
 * every frame. The node material builds exactly these uniforms (waterNodeUniforms.ts)
 * from this one spec: add a uniform here and the node material gets it.
 *
 * TSL `uniform()` / `texture()` nodes are `.value`-addressable exactly like
 * `THREE.IUniform`, which is what makes the update loop a plain `.value` write.
 */

import * as THREE from 'three';
import { SWE_MEAN_DEPTH } from '../../systems/water/SWEHeightField';

/** Every uniform the water surface understands, in declaration order. */
export const WATER_UNIFORM_NAMES = [
  'time',
  'flowSpeed',
  'waterColor',
  'deepColor',
  'foamColor',
  'edgeHighlight',
  'bioLuminescence',
  'timeOfDay',
  'weatherRipple',
  'wetness',
  'slushiness',
  'vehiclePos',
  'vehicleVelocity',
  'flowMap',
  'nearSurfaceTurbulence',
  'sunDir',
  'godRayStrength',
  'sunWorldPos',
  'isPond',
  'sweHeightMap',
  'sweFlowMap',
  'sweOrigin',
  'sweCellSize',
  'sweGridSize',
  'sweMeanDepth',
  'sweDisplacementScale',
  'sweEnabled',
  'reflectionTexture',
  'reflectionStrength',
  'reflectionScale',
  'vortexCenter',
  'vortexRadius',
  'vortexIntensity',
  'fieldMap',
  'fieldOrigin',
  'fieldCellSize',
  'fieldGridSize',
  'fieldEnabled',
  'readWater',
  'readWaterTongue',
  'readWaterLine',
  'readWaterEddy',
] as const;

export type WaterUniformName = (typeof WATER_UNIFORM_NAMES)[number];

/** Uniform names that carry a texture (bound as texture nodes). */
export const WATER_TEXTURE_UNIFORM_NAMES: readonly WaterUniformName[] = [
  'flowMap',
  'sweHeightMap',
  'sweFlowMap',
  'reflectionTexture',
  'fieldMap',
];

export interface WaterUniformInit {
  flowSpeed: number;
  waterColor: THREE.Color | string | number;
  deepColor: THREE.Color | string | number;
  foamColor: THREE.Color | string | number;
  edgeHighlight: THREE.Color | string | number;
  weatherRipple?: number;
  wetness?: number;
  slushiness?: number;
  isPond?: boolean;
  vehiclePos?: THREE.Vector3 | null;
  vehicleVelocity?: THREE.Vector3 | null;
  flowMap?: THREE.Texture | null;
  sunWorldPosition?: THREE.Vector3 | null;
  reflectionFallback?: THREE.Texture | null;
  vortexCenter?: THREE.Vector3 | null;
  vortexRadius?: number;
  vortexIntensity?: number;
  sweDisplacementScale?: number;
}

/** Sentinel "infinitely far away" position — disables vehicle/vortex terms. */
export const WATER_FAR_AWAY = Object.freeze({ x: 99999, y: 99999, z: 99999 });

/**
 * Plain values for every uniform, before the node material wraps them.
 * Colors are cloned so a material can never mutate a caller's Color.
 */
export function createWaterUniformValues(init: WaterUniformInit): Record<WaterUniformName, unknown> {
  return {
    time: 0,
    flowSpeed: init.flowSpeed,
    waterColor: new THREE.Color(init.waterColor as THREE.ColorRepresentation),
    deepColor: new THREE.Color(init.deepColor as THREE.ColorRepresentation),
    foamColor: new THREE.Color(init.foamColor as THREE.ColorRepresentation),
    edgeHighlight: new THREE.Color(init.edgeHighlight as THREE.ColorRepresentation),
    bioLuminescence: 0,
    timeOfDay: 0,
    weatherRipple: init.weatherRipple ?? 0,
    wetness: init.wetness ?? 0,
    slushiness: init.slushiness ?? 0,
    vehiclePos: init.vehiclePos
      ? new THREE.Vector3().copy(init.vehiclePos)
      : new THREE.Vector3(WATER_FAR_AWAY.x, WATER_FAR_AWAY.y, WATER_FAR_AWAY.z),
    vehicleVelocity: init.vehicleVelocity
      ? new THREE.Vector3().copy(init.vehicleVelocity)
      : new THREE.Vector3(),
    flowMap: init.flowMap ?? null,
    // Gain of the camera-height turbulence: 1, or 0 under reduced motion (waterUniforms.ts).
    nearSurfaceTurbulence: 1,
    sunDir: new THREE.Vector3(0.3, 1.0, -0.4).normalize(),
    godRayStrength: 0,
    sunWorldPos: init.sunWorldPosition
      ? new THREE.Vector3().copy(init.sunWorldPosition)
      : new THREE.Vector3(100, 200, -100),
    isPond: init.isPond ? 1 : 0,
    sweHeightMap: null,
    sweFlowMap: null,
    sweOrigin: new THREE.Vector2(),
    sweCellSize: 0.5,
    sweGridSize: new THREE.Vector2(48, 32),
    sweMeanDepth: SWE_MEAN_DEPTH,
    sweDisplacementScale: init.sweDisplacementScale ?? 0.22,
    sweEnabled: 0,
    // "Read the water" (#659 C.3): off, its tints set with it from the access palette.
    readWater: 0,
    readWaterTongue: new THREE.Color(),
    readWaterLine: new THREE.Color(),
    readWaterEddy: new THREE.Color(),
    reflectionTexture: init.reflectionFallback ?? null,
    reflectionStrength: 0,
    reflectionScale: 1,
    vortexCenter: init.vortexCenter
      ? new THREE.Vector3().copy(init.vortexCenter)
      : new THREE.Vector3(WATER_FAR_AWAY.x, 0, WATER_FAR_AWAY.z),
    vortexRadius: init.vortexRadius || 10,
    vortexIntensity: init.vortexIntensity ?? 0,
    // Visual water field (#595 C): bound by the frame loop once a field runs.
    fieldMap: null,
    fieldOrigin: new THREE.Vector2(),
    fieldCellSize: 0.125,
    fieldGridSize: 256,
    fieldEnabled: 0,
  };
}
