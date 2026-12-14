/**
 * The slot-canyon wall node material (#256 path A): 5-layer geological strata,
 * weathering streaks, moss, high-water staining and parallax on a
 * MeshBasicNodeMaterial, with biome-aware colour adaptation.
 *
 * Reached through the material host (src/materials/canyon/createCanyonSurfaceMaterial.ts),
 * which is what the scene calls; nothing constructs this directly.
 */

import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import type { UniformNode } from 'three/webgpu';
import {
  Fn,
  float,
  vec2,
  vec3,
  vec4,
  uniform,
  attribute,
  uv,
  positionWorld,
  normalGeometry,
  cameraPosition,
  smoothstep,
  mix,
  dot,
  normalize,
  sin,
  clamp,
  max,
  min,
  abs,
  step,
  floor,
  fract,
  select,
  transformNormalToView,
  varying,
} from 'three/tsl';
import { fbm4, valueNoise } from './tsl/noise';
import type { FloatNode, FloatUniform, Vec2Node, Vec3Node } from './tsl/nodeTypes';

const GEOLOGICAL_LAYERS = {
  bedrock: '#3d3530',
  sedimentary: '#5c5048',
  granite: '#7a7068',
  moss: '#4a5a40',
  soil: '#5a5040',
};

type ColorUniform = UniformNode<'color', THREE.Color>;

const BIOME_ADAPTATIONS: Record<
  string,
  {
    mossColor: string;
    soilColor: string;
    weatheringIntensity: number;
    bedrockColor?: string;
    sedimentaryColor?: string;
    graniteColor?: string;
  }
> = {
  summer: { mossColor: '#587248', soilColor: '#5a5040', weatheringIntensity: 0.8 },
  autumn: { mossColor: '#7a6640', soilColor: '#6a5848', weatheringIntensity: 0.9 },
  alpine: { mossColor: '#4a5a50', soilColor: '#505850', weatheringIntensity: 0.6 },
  sunset: { mossColor: '#6a5840', soilColor: '#705848', weatheringIntensity: 0.85 },
  midnight: { mossColor: '#3a4a40', soilColor: '#3a4038', weatheringIntensity: 0.7 },
  slotCanyon: {
    mossColor: '#5a3a1a',
    soilColor: '#c87840',
    weatheringIntensity: 1.0,
    bedrockColor: '#5c2a1a',
    sedimentaryColor: '#a85a30',
    graniteColor: '#d4884c',
  },
};

export interface CanyonMaterialOptions {
  biome?: string;
  wallHeight?: number;
  parallaxScale?: number;
  time?: number;
  flowSpeed?: number;
  mossCoverage?: number;
  highWaterMark?: number;
  highWaterIntensity?: number;
}

export interface CanyonUniformRefs {
  time: FloatUniform;
  wallHeight: FloatUniform;
  parallaxScale: FloatUniform;
  flowSpeed: FloatUniform;
  mossCoverage: FloatUniform;
  highWaterMark: FloatUniform;
  highWaterIntensity: FloatUniform;
  weatheringIntensity: FloatUniform;
  bedrockColor: ColorUniform;
  sedimentaryColor: ColorUniform;
  graniteColor: ColorUniform;
  mossColor: ColorUniform;
  soilColor: ColorUniform;
}

const mod289v2 = (x: Vec2Node) => x.sub(floor(x.mul(1 / 289)).mul(289));
const mod289v3 = (x: Vec3Node) => x.sub(floor(x.mul(1 / 289)).mul(289));
const permute = (x: Vec3Node) => mod289v3(x.mul(34).add(1).mul(x));

/** The vertex `snoise`: 2D simplex noise (Ashima / McEwan). */
const snoise = Fn(([v]: [Vec2Node]) => {
  const C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
  const i0 = floor(v.add(dot(v, C.yy)));
  const x0 = v.sub(i0).add(dot(i0, C.xx));
  const i1 = select(x0.x.greaterThan(x0.y), vec2(1, 0), vec2(0, 1));
  const x12 = x0.xyxy.add(C.xxzz).sub(vec4(i1, 0, 0));
  const i = mod289v2(i0);
  const p = permute(permute(vec3(0, i1.y, 1).add(i.y)).add(i.x).add(vec3(0, i1.x, 1)));
  const m0 = max(vec3(0.5).sub(vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw))), 0);
  const m2 = m0.mul(m0);
  const m4 = m2.mul(m2);
  const x = fract(p.mul(C.www)).mul(2).sub(1);
  const h = abs(x).sub(0.5);
  const ox = floor(x.add(0.5));
  const a0 = x.sub(ox);
  const m = m4.mul(float(1.79284291400159).sub(a0.mul(a0).add(h.mul(h)).mul(0.85373472095314)));
  const g = vec3(
    a0.x.mul(x0.x).add(h.x.mul(x0.y)),
    a0.y.mul(x12.x).add(h.y.mul(x12.y)),
    a0.z.mul(x12.z).add(h.z.mul(x12.w)),
  );
  return dot(m, g).mul(130);
});

function buildCanyonColorNode(uniforms: CanyonUniformRefs) {
  const {
    time,
    wallHeight,
    parallaxScale,
    flowSpeed,
    mossCoverage,
    highWaterMark,
    highWaterIntensity,
    weatheringIntensity,
    bedrockColor,
    sedimentaryColor,
    graniteColor,
    mossColor,
    soilColor,
  } = uniforms;

  // The varyings: world position, the VIEW-space
  // normal (normalMatrix * normal, normalised per vertex, not per fragment), the
  // view direction normalised per vertex, and the wall height with its simplex
  // surface noise.
  const worldPos = positionWorld;
  const vNormal = varying(normalize(transformNormalToView(normalGeometry)), 'vCanyonNormal') as Vec3Node;
  const vViewDir = varying(normalize(cameraPosition.sub(worldPos)), 'vCanyonViewDir') as Vec3Node;
  const vertexColor = attribute<'vec3'>('color', 'vec3');
  const mossMaskAttr = attribute<'float'>('mossMask', 'float');
  const highWaterMaskAttr = attribute<'float'>('highWaterMask', 'float');

  const surfaceNoise = snoise(worldPos.xz.mul(0.15)).mul(0.3).add(snoise(worldPos.xz.mul(0.5)).mul(0.1));
  const h = varying(
    clamp(worldPos.y.add(5).div(wallHeight).add(surfaceNoise.mul(0.05)), float(0), float(1)),
    'vCanyonHeight',
  ) as FloatNode;

  const parallaxOffset = vViewDir.xy.mul(parallaxScale).mul(float(1).sub(dot(vNormal, vec3(0, 1, 0))));
  const sampleUv = uv().add(parallaxOffset);

  let color: ColorUniform | Vec3Node = bedrockColor;

  const layerMix1 = smoothstep(float(0), float(0.5), h).sub(smoothstep(float(0.5), float(0.7), h));
  color = mix(color, sedimentaryColor, layerMix1);

  const layerMix2 = smoothstep(float(0.5), float(0.7), h).sub(smoothstep(float(0.7), float(0.85), h));
  color = mix(color, graniteColor, layerMix2);

  const baseCoverage = smoothstep(float(0.8), float(0.95), h);
  const noiseVar = fbm4(sampleUv.mul(2).add(time.mul(0.01))).mul(0.4).add(0.6);
  const proceduralCoverage = baseCoverage.mul(noiseVar).mul(weatheringIntensity);
  const authoredCoverage = mossMaskAttr.mul(mossCoverage);
  const mossAmt = max(proceduralCoverage.mul(0.4), authoredCoverage);
  color = mix(color, mossColor, mossAmt.mul(0.7));

  const layerMix5 = smoothstep(float(0.95), float(1), h);
  color = mix(color, soilColor, layerMix5);

  const macroNoise = fbm4(worldPos.xz.mul(0.012).add(vec2(91, 47)));
  const macroWarm = vec3(1.05, 0.97, 0.9);
  const macroCool = vec3(0.92, 0.97, 1.04);
  color = color.mul(mix(macroWarm, macroCool, macroNoise));
  color = color.mul(float(0.9).add(macroNoise.mul(0.2)));

  const pocketNoise = fbm4(worldPos.xz.mul(0.22).add(vec2(worldPos.y.mul(0.05).add(7), float(3))));
  const shadowPocket = smoothstep(float(0.6), float(0.85), pocketNoise).mul(
    float(1).sub(smoothstep(float(0.85), float(1), pocketNoise))
  );
  color = color.mul(float(1).sub(shadowPocket.mul(0.6)));

  const veinNoise = fbm4(worldPos.xz.mul(0.55).add(vec2(worldPos.y.mul(0.35).add(31), float(-17))));
  const vein = smoothstep(float(0.965), float(0.99), float(1).sub(abs(veinNoise.mul(2).sub(1)))).mul(
    smoothstep(float(0.3), float(0.55), macroNoise),
  );
  const veinColor = mix(vec3(0.92, 0.8, 0.5), vec3(0.85, 0.92, 0.95), step(float(0.5), macroNoise));
  color = mix(color, veinColor, vein.mul(0.85));

  const explosionNoise = fbm4(worldPos.xz.mul(0.07).add(vec2(13.7, -8.2)));
  const mossExplosion = smoothstep(float(0.74), float(0.9), explosionNoise).mul(
    smoothstep(float(0.05), float(0.4), h)
  );
  color = mix(color, mossColor.mul(1.6), mossExplosion.mul(0.5));

  const causticPattern = sin(worldPos.x.mul(0.6).add(time.mul(1.3))).mul(
    sin(worldPos.z.mul(0.6).sub(time.mul(1)))
  );
  const causticBand = float(1)
    .sub(smoothstep(float(0), float(0.18), h))
    .mul(smoothstep(float(0), float(0.05), h));
  color = color.add(causticPattern.mul(causticBand).mul(0.05).mul(weatheringIntensity));

  const flowAnim = time.mul(float(0.03).add(flowSpeed.mul(0.02)));
  // weatheringStreaks: three vertical channels of single-octave value noise.
  const streak = (offset: number) =>
    smoothstep(
      float(0.6),
      float(0.9),
      valueNoise(
        vec2(
          sampleUv.x.mul(0.3).add(sin(sampleUv.y.mul(0.5).add(offset).add(flowAnim)).mul(0.3)).mul(3),
          sampleUv.y.mul(0.2).sub(flowAnim),
        ),
      ),
    );
  const streak0 = streak(0);
  const streak1 = streak(10);
  const streak2 = streak(20);
  const streaks = streak0.add(streak1).add(streak2).mul(0.3);
  const lowerBand = max(float(0), highWaterMark.sub(0.14));
  const upperBand = min(float(1), highWaterMark.add(0.26));
  const streakBand = float(1).sub(smoothstep(lowerBand, upperBand, h));
  const weatheringStreaks = streaks.mul(streakBand).mul(weatheringIntensity);
  color = mix(color, color.mul(0.7), weatheringStreaks);

  // seepStreaks: single-octave value noise.
  const crackSeed = valueNoise(vec2(worldPos.x.mul(0.08).add(worldPos.z.mul(0.04)), worldPos.z.mul(0.09)));
  const anchor = smoothstep(float(0.62), float(0.92), crackSeed);
  const verticalRun = smoothstep(float(0.2), float(0.95), float(1).sub(h));
  const waviness = valueNoise(vec2(worldPos.x.mul(0.12), worldPos.y.mul(0.08).sub(time.mul(0.04))));
  const stripe = smoothstep(float(0.58), float(0.86), waviness);
  const seeps = anchor.mul(verticalRun).mul(stripe).mul(weatheringIntensity);
  const mineralTint = mix(vec3(0.28, 0.22, 0.16), vec3(0.48, 0.34, 0.22), smoothstep(float(0.1), float(0.75), h));
  color = mix(color, color.mul(0.58), seeps.mul(0.55));
  color = mix(color, mineralTint, seeps.mul(0.16));

  const crackNoise = fbm4(sampleUv.mul(4).add(vec2(time.mul(0.02).add(flowSpeed.mul(0.03)), time.mul(-0.01))));
  const cracks = smoothstep(float(0.7), float(0.75), crackNoise).mul(0.3);
  color = mix(color, color.mul(0.6), cracks);

  const floodStripe = clamp(highWaterMaskAttr.mul(highWaterIntensity), float(0), float(1));
  const luma = dot(color, vec3(0.299, 0.587, 0.114));
  const floodDesat = mix(color, vec3(luma), floodStripe.mul(0.55));
  color = mix(color, floodDesat.mul(0.82), floodStripe);

  const detailNoise = fbm4(sampleUv.mul(8)).mul(0.1).sub(0.05);
  color = color.add(detailNoise);

  // The view-space normal against the world-space view direction, as written.
  const rim = float(1).sub(dot(vNormal, normalize(vViewDir)));
  const rimFactor = smoothstep(float(0.4), float(0.8), rim);
  const rimColor = vec3(0.3, 0.25, 0.2).mul(rimFactor).mul(0.3);
  color = color.add(rimColor);

  const heatGlow = vec3(1.0, 0.45, 0.15).mul(rimFactor).mul(weatheringIntensity).mul(0.4);
  color = color.add(heatGlow);

  color = color.mul(vertexColor);

  return color;
}

/** @public — reached through the lazy `nodeMaterials` namespace. */
export function createCanyonNodeMaterial(options: CanyonMaterialOptions = {}): MeshBasicNodeMaterial {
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

  const uniforms: CanyonUniformRefs = {
    time: uniform(time),
    wallHeight: uniform(wallHeight),
    parallaxScale: uniform(parallaxScale ?? defaultParallaxScale),
    flowSpeed: uniform(flowSpeed),
    mossCoverage: uniform(Math.max(0, mossCoverage)),
    highWaterMark: uniform(Math.min(0.4, Math.max(0, highWaterMark))),
    highWaterIntensity: uniform(Math.max(0, highWaterIntensity)),
    weatheringIntensity: uniform(biomeAdapt.weatheringIntensity),
    bedrockColor: uniform(new THREE.Color(biomeAdapt.bedrockColor || GEOLOGICAL_LAYERS.bedrock)),
    sedimentaryColor: uniform(new THREE.Color(biomeAdapt.sedimentaryColor || GEOLOGICAL_LAYERS.sedimentary)),
    graniteColor: uniform(new THREE.Color(biomeAdapt.graniteColor || GEOLOGICAL_LAYERS.granite)),
    mossColor: uniform(new THREE.Color(biomeAdapt.mossColor)),
    soilColor: uniform(new THREE.Color(biomeAdapt.soilColor)),
  };

  // The canyon wall never fogs (node materials do by default, #594 B.2).
  const material = new MeshBasicNodeMaterial({ side: THREE.DoubleSide, fog: false });
  material.lights = false;
  material.colorNode = buildCanyonColorNode(uniforms);
  material.userData['canyonUniforms'] = uniforms;

  return material;
}

/** @public — reached through the lazy `nodeMaterials` namespace. */
export function updateCanyonNodeMaterial(
  material: MeshBasicNodeMaterial,
  deltaTime: { flowSpeed?: number; mossCoverage?: number; highWaterMark?: number; highWaterIntensity?: number } | number,
  elapsedTime: number
) {
  const refs = material.userData['canyonUniforms'] as CanyonUniformRefs | undefined;
  if (!refs) return;

  refs.time.value = elapsedTime;

  const options = typeof deltaTime === 'object' && deltaTime !== null ? deltaTime : {};

  if (options.flowSpeed !== undefined) refs.flowSpeed.value = options.flowSpeed;
  if (options.mossCoverage !== undefined) refs.mossCoverage.value = Math.max(0, options.mossCoverage);
  if (options.highWaterMark !== undefined) {
    refs.highWaterMark.value = Math.min(0.4, Math.max(0, options.highWaterMark));
  }
  if (options.highWaterIntensity !== undefined) {
    refs.highWaterIntensity.value = Math.max(0, options.highWaterIntensity);
  }
}
