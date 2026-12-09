/**
 * CanyonMaterial - Multi-layered geological shader with parallax mapping
 * 
 * Implements:
 * - 5-layer geological strata (bedrock → sedimentary → granite → moss → soil)
 * - Weathering patterns (water streaks, moss coverage, cracks)
 * - Parallax mapping for depth
 * - Height-based roughness and metalness variation
 * - Biome-aware color adaptation
 */

import * as THREE from 'three';
import { isAutumnLike } from '../configs/biomes';
import { CANYON_FRAGMENT_SHADER, CANYON_VERTEX_SHADER } from './canyonGlsl';

/** A single procedural geological stratum. */
interface GeologicalLayer {
  color: THREE.Color;
  roughness: number;
  metalness: number;
  /** Normalised [low, high] band of wall height this layer occupies. */
  heightRange: [number, number];
}

/**
 * Per-biome colour/weathering overrides.
 *
 * Only `slotCanyon` overrides the bedrock/sedimentary/granite bands, hence the
 * optional fields — `createCanyonMaterial` falls back to `GEOLOGICAL_LAYERS`.
 */
interface BiomeAdaptation {
  mossColor: THREE.Color;
  soilColor: THREE.Color;
  weatheringIntensity: number;
  bedrockColor?: THREE.Color;
  sedimentaryColor?: THREE.Color;
  graniteColor?: THREE.Color;
}

/** GLSL uniform bag for the canyon wall shader. */
export interface CanyonMaterialUniforms {
  /** Index signature required by THREE.ShaderMaterialParameters. */
  [uniform: string]: THREE.IUniform;
  time: THREE.IUniform<number>;
  wallHeight: THREE.IUniform<number>;
  bedrockColor: THREE.IUniform<THREE.Color>;
  sedimentaryColor: THREE.IUniform<THREE.Color>;
  graniteColor: THREE.IUniform<THREE.Color>;
  mossColor: THREE.IUniform<THREE.Color>;
  soilColor: THREE.IUniform<THREE.Color>;
  roughness: THREE.IUniform<number>;
  metalness: THREE.IUniform<number>;
  weatheringIntensity: THREE.IUniform<number>;
  sunDirection: THREE.IUniform<THREE.Vector3>;
  parallaxScale: THREE.IUniform<number>;
  flowSpeed: THREE.IUniform<number>;
  mossCoverage: THREE.IUniform<number>;
  highWaterMark: THREE.IUniform<number>;
  highWaterIntensity: THREE.IUniform<number>;
}

/** A ShaderMaterial whose uniforms are known to be the canyon bag. */
export type CanyonMaterial = THREE.ShaderMaterial & {
  uniforms: CanyonMaterialUniforms;
};

/**
 * Structural view accepted by {@link updateCanyonMaterial}.
 *
 * Call sites hold a wall material that may be either a CanyonMaterial or the
 * MeshStandardMaterial fallback, so the updater accepts "any material that
 * might carry uniforms" and guards at runtime, as it always has.
 */
export type CanyonUniformCarrier = THREE.Material & {
  uniforms?: Record<string, { value: unknown }>;
};

/**
 * Live-tunable canyon uniforms, shared by {@link createCanyonMaterial} and
 * {@link updateCanyonMaterial} so the two stay in lockstep.
 */
export interface CanyonMaterialUpdate {
  flowSpeed?: number;
  mossCoverage?: number;
  highWaterMark?: number;
  highWaterIntensity?: number;
}

/** Options accepted by {@link createCanyonMaterial}. */
export interface CanyonMaterialOptions extends CanyonMaterialUpdate {
  /**
   * Biome key. Deliberately a plain string, not `keyof BIOME_ADAPTATIONS`:
   * callers pass canonical `BiomeId`s (e.g. `canyonSummer`) that are not
   * adaptation keys, and the lookup falls back to `summer` by design.
   */
  biome?: string;
  wallHeight?: number;
  parallaxScale?: number;
  time?: number;
  /** Authored strata payload — accepted and currently unused by the shader. */
  strata?: Record<string, unknown>;
}

/** Options accepted by {@link createFallbackCanyonMaterial}. */
export interface FallbackCanyonMaterialOptions {
  biome?: string;
}

// Geological layer definitions
const GEOLOGICAL_LAYERS: Record<string, GeologicalLayer> = {
  bedrock: {
    color: new THREE.Color('#3d3530'),
    roughness: 0.85,
    metalness: 0.05,
    heightRange: [0, 0.5],
  },
  sedimentary: {
    color: new THREE.Color('#5c5048'),
    roughness: 0.75,
    metalness: 0.08,
    heightRange: [0.5, 0.7],
  },
  granite: {
    color: new THREE.Color('#7a7068'),
    roughness: 0.65,
    metalness: 0.12,
    heightRange: [0.7, 0.85],
  },
  moss: {
    color: new THREE.Color('#4a5a40'),
    roughness: 0.9,
    metalness: 0.02,
    heightRange: [0.85, 0.95],
  },
  soil: {
    color: new THREE.Color('#5a5040'),
    roughness: 0.95,
    metalness: 0.0,
    heightRange: [0.95, 1.0],
  },
};

// Biome color adaptations
const BIOME_ADAPTATIONS: Record<string, BiomeAdaptation> = {
  summer: {
    mossColor: new THREE.Color('#587248'),
    soilColor: new THREE.Color('#5a5040'),
    weatheringIntensity: 0.8,
  },
  autumn: {
    mossColor: new THREE.Color('#7a6640'),
    soilColor: new THREE.Color('#6a5848'),
    weatheringIntensity: 0.9,
  },
  alpine: {
    mossColor: new THREE.Color('#4a5a50'),
    soilColor: new THREE.Color('#505850'),
    weatheringIntensity: 0.6,
  },
  sunset: {
    mossColor: new THREE.Color('#6a5840'),
    soilColor: new THREE.Color('#705848'),
    weatheringIntensity: 0.85,
  },
  midnight: {
    mossColor: new THREE.Color('#3a4a40'),
    soilColor: new THREE.Color('#3a4038'),
    weatheringIntensity: 0.7,
  },
  slotCanyon: {
    mossColor: new THREE.Color('#5a3a1a'),       // dark iron-oxide staining
    soilColor: new THREE.Color('#c87840'),       // warm sandstone rim
    weatheringIntensity: 1.0,
    bedrockColor: new THREE.Color('#5c2a1a'),    // deep red-brown bedrock
    sedimentaryColor: new THREE.Color('#a85a30'),// warm orange sandstone
    graniteColor: new THREE.Color('#d4884c'),    // light tan-orange band
  },
};

/**
 * Create enhanced canyon material with geological layering
 */
export function createCanyonMaterial(
  options: CanyonMaterialOptions = {},
): CanyonMaterial {
  const {
    biome = 'canyonSummer',
    wallHeight = 15,
    parallaxScale,
    time = 0,
    flowSpeed = 1.0,
    mossCoverage = 0.85,
    highWaterMark = 0.15,
    highWaterIntensity = 0.35,
  } = options;

  const biomeAdapt = BIOME_ADAPTATIONS[biome] || BIOME_ADAPTATIONS['summer'];
  const defaultParallaxScale = biome === 'slotCanyon' ? 0.025 : 0.012;
  const clampedHighWaterMark = Math.min(0.4, Math.max(0.0, highWaterMark));
  const clampedMossCoverage = Math.max(0.0, mossCoverage);

  const uniforms: CanyonMaterialUniforms = {
    time: { value: time },
    wallHeight: { value: wallHeight },
    bedrockColor: { value: biomeAdapt.bedrockColor || GEOLOGICAL_LAYERS['bedrock'].color },
    sedimentaryColor: { value: biomeAdapt.sedimentaryColor || GEOLOGICAL_LAYERS['sedimentary'].color },
    graniteColor: { value: biomeAdapt.graniteColor || GEOLOGICAL_LAYERS['granite'].color },
    mossColor: { value: biomeAdapt.mossColor },
    soilColor: { value: biomeAdapt.soilColor },
    roughness: { value: 0.75 },
    metalness: { value: 0.08 },
    weatheringIntensity: { value: biomeAdapt.weatheringIntensity },
    sunDirection: { value: new THREE.Vector3(0.5, 1, 0.3).normalize() },
    parallaxScale: { value: parallaxScale ?? defaultParallaxScale },
    flowSpeed: { value: flowSpeed },
    mossCoverage: { value: clampedMossCoverage },
    highWaterMark: { value: clampedHighWaterMark },
    highWaterIntensity: { value: Math.max(0.0, highWaterIntensity) },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: CANYON_VERTEX_SHADER,
    fragmentShader: CANYON_FRAGMENT_SHADER,
    side: THREE.DoubleSide,
  }) as CanyonMaterial;

  return material;
}

/**
 * Create fallback MeshStandardMaterial for compatibility
 */
export function createFallbackCanyonMaterial(
  options: FallbackCanyonMaterialOptions = {},
): THREE.MeshStandardMaterial {
  const { biome = 'canyonSummer' } = options;
  
  const baseColor = isAutumnLike(biome) 
    ? new THREE.Color('#9c7850') 
    : new THREE.Color('#888880');

  return new THREE.MeshStandardMaterial({
    color: baseColor,
    roughness: 0.8,
    metalness: 0.1,
    side: THREE.DoubleSide,
  });
}

/**
 * Update material uniforms (call in useFrame).
 *
 * The second parameter is an update bag; the legacy positional `deltaTime`
 * number is still accepted and ignored, exactly as before.
 */
export function updateCanyonMaterial(
  material: CanyonUniformCarrier | null | undefined,
  deltaTime: CanyonMaterialUpdate | number | null | undefined,
  elapsedTime: number,
): void {
  if (!material || !material.uniforms) return;

  material.uniforms['time'].value = elapsedTime;

  const options: CanyonMaterialUpdate = (typeof deltaTime === 'object' && deltaTime !== null)
    ? deltaTime
    : {};

  if (options.flowSpeed !== undefined && material.uniforms['flowSpeed']) {
    material.uniforms['flowSpeed'].value = options.flowSpeed;
  }
  if (options.mossCoverage !== undefined && material.uniforms['mossCoverage']) {
    material.uniforms['mossCoverage'].value = Math.max(0.0, options.mossCoverage);
  }
  if (options.highWaterMark !== undefined && material.uniforms['highWaterMark']) {
    material.uniforms['highWaterMark'].value = Math.min(0.4, Math.max(0.0, options.highWaterMark));
  }
  if (options.highWaterIntensity !== undefined && material.uniforms['highWaterIntensity']) {
    material.uniforms['highWaterIntensity'].value = Math.max(0.0, options.highWaterIntensity);
  }
}
