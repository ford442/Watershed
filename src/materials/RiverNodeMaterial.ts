/**
 * LIVE under the `?material=tsl` backend (#256 path A) — no longer dormant.
 *
 * Reached through the material hosts (src/materials/{river,canyon}/…), which are
 * what the scene calls; nothing constructs this directly. The default `glsl`
 * backend never loads this module. See docs/reference/RENDERER_CONTRACT.md.
 *
 * The node twin of `extendRiverMaterial` (utils/RiverShader.ts), term for term
 * and stage for stage (#555 A.2): the `map_fragment` replacement is the
 * `colorNode` (colour × parallax / triplanar texel), the `color_fragment`
 * additions run on the resolved diffuse colour (`setDiffuseColorPost`, so the
 * vertex and instance colour sit under them as in GLSL), and the varyings are
 * RiverShader's own (raw attributes through `modelMatrix`).
 */

import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import {
  float,
  vec2,
  vec3,
  vec4,
  uniform,
  attribute,
  texture,
  uv,
  positionGeometry,
  normalGeometry,
  modelWorldMatrix,
  cameraPosition,
  diffuseColor,
  reference,
  smoothstep,
  mix,
  dot,
  normalize,
  sin,
  clamp,
  max,
  pow,
  abs,
  step,
  select,
  materialRoughness,
  varying,
} from 'three/tsl';
import { WALL_WATERLINE_Y, SHADERS, ROCK_SHADER } from '../constants/game';
import { MOSS_HEIGHT_FADE, MOSS_NORMAL_MASK } from './tsl/riverConstants';
import { fbm2, riverNoise, hash2 } from './tsl/noise';
import { copyStandard } from './tsl/copyMaterial';
import { setDiffuseColorPost } from './tsl/stageHooks';
import type { FloatNode, FloatUniform, Vec2Node, Vec3Node, Vec4Node } from './tsl/nodeTypes';

const WHITE_TEXTURE = (() => {
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
})();

export interface RiverMaterialOptions {
  enableWetness?: boolean;
  enableMoss?: boolean;
  enableTriplanar?: boolean;
  waterLevel?: number;
  wetnessRange?: number;
}

export interface RiverUniformRefs {
  uTime: FloatUniform;
  uWaterLevel: FloatUniform;
  uWetnessRange: FloatUniform;
  uWeatherWetness: FloatUniform;
}

/**
 * RiverShader's vertex varyings, as it computes them: from the raw `position` /
 * `normal` attributes through `modelMatrix` only — no instance matrix, no
 * displacement (an instanced debris pool shades every instance at its mesh-space
 * position, as the GLSL does) — and the view direction normalised per vertex.
 */
function riverVaryings() {
  const vertexWorldPos = modelWorldMatrix.mul(vec4(positionGeometry, 1)).xyz;
  const worldPos = varying(vertexWorldPos, 'vRiverWorldPos') as unknown as Vec3Node;
  const worldNormal = varying(
    normalize(modelWorldMatrix.mul(vec4(normalGeometry, 0)).xyz),
    'vRiverWorldNormal',
  ) as unknown as Vec3Node;
  const viewDir = varying(normalize(cameraPosition.sub(vertexWorldPos)), 'vRiverViewDir') as unknown as Vec3Node;
  return { worldPos, worldNormal, viewDir };
}

/** `map.matrix` (GLSL `mapTransform`), refreshed per object as WebGLMaterials refreshes it. */
function textureTransform(map: THREE.Texture) {
  return uniform(map.matrix).onObjectUpdate(() => {
    if (map.matrixAutoUpdate) map.updateMatrix();
    return map.matrix;
  });
}

/**
 * The `map_fragment` replacement: the albedo sampled with a cheap parallax
 * offset off the displacement map, blended toward a raw-`uv2` projection on
 * high and steep faces. Only with a map (USE_MAP); the triplanar half only
 * without a light / AO map (they claim `uv2` in GLSL). Returns colour × texel
 * — what `diffuseColor` holds after `map_fragment` — and the parallax offset,
 * which the crack noise reads (zero without a map).
 */
function buildRiverAlbedo(
  material: MeshStandardNodeMaterial,
  enableTriplanar: boolean,
  heightAboveWater: FloatNode,
  worldNormal: Vec3Node,
  viewDir: Vec3Node,
) {
  const map = material.map;
  // Bound to this material, not to whichever one draws: the shadow pass derives
  // its own NodeMaterial (no `.color`) and runs this graph against it.
  const color = reference('color', 'color', material) as unknown as Vec3Node;
  if (!map) {
    return { albedo: vec4(color, 1) as unknown as Vec4Node, parallaxOffset: vec2(0, 0) as unknown as Vec2Node };
  }

  const uDisplacementScale = uniform(ROCK_SHADER.DISPLACEMENT_SCALE);
  const mapUv = varying(textureTransform(map).mul(vec3(uv(map.channel), 1)).xy, 'vRiverMapUv') as unknown as Vec2Node;
  const dispHeight = texture(material.displacementMap ?? WHITE_TEXTURE, mapUv).r;
  const parallaxOffset = viewDir.xy.mul(dispHeight).mul(uDisplacementScale) as unknown as Vec2Node;
  let texel = texture(map, mapUv.add(parallaxOffset)) as unknown as Vec4Node;

  if (enableTriplanar && !material.lightMap && !material.aoMap) {
    const triplanarSample = texture(map, attribute<'vec2'>('uv2', 'vec2').add(parallaxOffset));
    const triplanarBlend = smoothstep(float(3), float(12), heightAboveWater);
    const cliffBlend = pow(float(1).sub(abs(dot(normalize(worldNormal), vec3(0, 1, 0)))), float(1.35));
    const projectionBlend = clamp(max(triplanarBlend, cliffBlend.mul(0.85)), float(0), float(1));
    texel = mix(texel, triplanarSample, projectionBlend.mul(0.85)) as unknown as Vec4Node;
  }
  return { albedo: vec4(color.mul(texel.rgb), texel.a) as unknown as Vec4Node, parallaxOffset };
}

/** The `color_fragment` additions, on the resolved diffuse colour (vertex / instance colour included). */
function buildRiverColorTerms(
  options: Required<RiverMaterialOptions>,
  uniforms: RiverUniformRefs,
  worldPos: Vec3Node,
  worldNormal: Vec3Node,
  heightAboveWater: FloatNode,
  parallaxOffset: Vec2Node,
) {
  const { enableWetness, enableMoss } = options;
  const { uTime, uWetnessRange, uWeatherWetness } = uniforms;

  const uMossColor = uniform(new THREE.Color(SHADERS.MOSS_COLOR));
  const uLichenColor = uniform(new THREE.Color(SHADERS.LICHEN_COLOR));
  const uMossIntensity = uniform(0.6);
  const uCrackIntensity = uniform(ROCK_SHADER.CRACK_INTENSITY);
  const uCrackScale = uniform(ROCK_SHADER.CRACK_SCALE);
  const uStratificationStrength = uniform(ROCK_SHADER.STRATIFICATION_STRENGTH);
  const uStratificationScale = uniform(ROCK_SHADER.STRATIFICATION_SCALE);
  const uWarmColor = uniform(new THREE.Color(ROCK_SHADER.WARM_COLOR));
  const uCoolColor = uniform(new THREE.Color(ROCK_SHADER.COOL_COLOR));
  const uColorVariationStrength = uniform(ROCK_SHADER.COLOR_VARIATION_STRENGTH);

  let diffuse = diffuseColor.rgb as unknown as Vec3Node;

  const macroNoise = fbm2(worldPos.xz.mul(0.01).add(vec2(91, 47)));
  const macroWarm = vec3(1.05, 0.97, 0.9);
  const macroCool = vec3(0.92, 0.97, 1.04);
  diffuse = diffuse.mul(mix(macroWarm, macroCool, macroNoise));
  diffuse = diffuse.mul(float(0.9).add(macroNoise.mul(0.2)));

  const pocketNoise = fbm2(worldPos.xz.mul(0.2).add(vec2(worldPos.y.mul(0.05).add(11), float(-4))));
  const shadowPocket = smoothstep(float(0.6), float(0.85), pocketNoise).mul(
    float(1).sub(smoothstep(float(0.85), float(1), pocketNoise))
  );
  diffuse = diffuse.mul(float(1).sub(shadowPocket.mul(0.55)));

  const veinNoise = fbm2(worldPos.xz.mul(0.5).add(vec2(worldPos.y.mul(0.3).add(33), float(-19))));
  const vein = smoothstep(float(0.96), float(0.99), float(1).sub(abs(veinNoise.mul(2).sub(1)))).mul(
    smoothstep(float(0.3), float(0.55), macroNoise),
  );
  const veinColor = mix(vec3(0.92, 0.8, 0.5), vec3(0.85, 0.92, 0.95), step(float(0.5), macroNoise));
  diffuse = mix(diffuse, veinColor, vein.mul(0.85));

  const causticPattern = sin(worldPos.x.mul(0.6).add(uTime.mul(1.3))).mul(
    sin(worldPos.z.mul(0.6).sub(uTime.mul(1)))
  );
  const causticBand = smoothstep(uWetnessRange, float(0), abs(heightAboveWater));
  diffuse = diffuse.add(causticPattern.mul(causticBand).mul(0.04));

  let highWaterMaskAttr: FloatNode = float(0);

  if (enableMoss) {
    const mossMaskAttr = attribute<'float'>('mossMask', 'float');
    highWaterMaskAttr = attribute<'float'>('highWaterMask', 'float');

    const explosionNoise = riverNoise(worldPos.xz.mul(0.06).add(13.7));
    const mossExplosion = smoothstep(float(0.74), float(0.9), explosionNoise)
      .mul(smoothstep(float(-1), float(2), heightAboveWater))
      .mul(float(1).sub(smoothstep(float(3), float(6), heightAboveWater)));
    diffuse = mix(diffuse, uMossColor.mul(1.7), mossExplosion.mul(0.45));

    const maskMax = max(mossMaskAttr, highWaterMaskAttr);
    const mossNoise = riverNoise(worldPos.xz.mul(0.5).add(uTime.mul(0.05)));
    const mossNoise2 = riverNoise(worldPos.xz.mul(1.2).sub(uTime.mul(0.03)));
    const heightFactor = smoothstep(float(0), float(3), heightAboveWater);
    const growthColor = mix(uMossColor, uLichenColor, heightFactor);
    const floodBand = clamp(highWaterMaskAttr.mul(1.15), float(0), float(1));
    const intensity = max(mossMaskAttr, floodBand.mul(0.65))
      .mul(uMossIntensity)
      .mul(float(0.7).add(mossNoise.mul(0.3)))
      .mul(float(0.8).add(mossNoise2.mul(0.2)));
    const mossHeightFade = float(1).sub(
      smoothstep(float(MOSS_HEIGHT_FADE.low), float(MOSS_HEIGHT_FADE.high), heightAboveWater)
    );
    const normalFactor = smoothstep(
      float(MOSS_NORMAL_MASK.low),
      float(MOSS_NORMAL_MASK.high),
      dot(normalize(worldNormal), vec3(0, 1, 0))
    );
    const mossIntensity = intensity.mul(mossHeightFade).mul(normalFactor);
    // GLSL: `if (max(vMossMask, vHighWaterMask) > 0.08)`.
    diffuse = select(maskMax.greaterThan(0.08), mix(diffuse, growthColor, mossIntensity), diffuse);
  }

  if (enableWetness) {
    const wetnessNoise = fbm2(worldPos.xz.mul(0.3).add(vec2(worldPos.y.mul(0.15), float(0)))).mul(1.6).sub(0.8);
    const wetRange = max(float(0.05), uWetnessRange.add(wetnessNoise));
    const baseWetness = float(1).sub(smoothstep(float(0), wetRange, heightAboveWater));
    const weatherWetnessFactor = uWeatherWetness.mul(
      float(1).sub(smoothstep(float(0), wetRange.mul(1.5), heightAboveWater))
    );
    const combinedWetness = clamp(baseWetness.add(weatherWetnessFactor), float(0), float(1));
    // RiverShader bakes `(1 - WETNESS_DARKEN).toFixed(2)` into its source.
    const wetDarken = float(1).sub(combinedWetness.mul(Number((1 - ROCK_SHADER.WETNESS_DARKEN).toFixed(2))));
    diffuse = diffuse.mul(wetDarken);
  }

  const crackNoise = fbm2(worldPos.xz.mul(uCrackScale).add(parallaxOffset.mul(2)));
  const crackMask = smoothstep(float(0.55), float(0.65), crackNoise);
  diffuse = diffuse.mul(float(1).sub(crackMask.mul(uCrackIntensity)));

  const stratWarp = fbm2(worldPos.xz.mul(uStratificationScale.mul(0.35)).add(vec2(4.1, -2.7)));
  const strat = sin(
    worldPos.y.mul(uStratificationScale).add(stratWarp.mul(4.5)).add(hash2(worldPos.xz).mul(2))
  )
    .mul(0.5)
    .add(0.5);
  const stratContrast = smoothstep(float(0.18), float(0.82), strat);
  diffuse = mix(diffuse, diffuse.mul(float(0.78).add(stratContrast.mul(0.32))), uStratificationStrength.mul(0.7));

  const heightRatio = clamp(heightAboveWater.div(12), float(0), float(1));
  const heightTint = mix(uWarmColor, uCoolColor, heightRatio);
  diffuse = mix(diffuse, heightTint, uColorVariationStrength.mul(float(0.35).add(heightRatio.mul(0.65))));

  if (enableMoss) {
    diffuse = diffuse.mul(float(1).sub(clamp(highWaterMaskAttr, float(0), float(1)).mul(0.08)));
  }

  return diffuse;
}

/** The `roughnessmap_fragment` addition — injected whatever `enableWetness` says, as in GLSL. */
function buildRiverRoughnessNode(heightAboveWater: FloatNode, uWetnessRange: FloatUniform, uWeatherWetness: FloatUniform) {
  const baseWetnessR = float(1).sub(smoothstep(float(0), uWetnessRange, heightAboveWater));
  const weatherWetnessR = uWeatherWetness.mul(
    float(1).sub(smoothstep(float(0), uWetnessRange.mul(1.5), heightAboveWater))
  );
  const combinedWetnessR = clamp(baseWetnessR.add(weatherWetnessR), float(0), float(1));
  return materialRoughness.mul(float(1).sub(combinedWetnessR.mul(0.35)));
}

/** Give a standard node material RiverShader's graph (`extendRiverMaterial`, term for term). */
function applyRiverGraph(material: MeshStandardNodeMaterial, options: RiverMaterialOptions): MeshStandardNodeMaterial {
  const {
    enableWetness = true,
    enableMoss = true,
    enableTriplanar = true,
    waterLevel = WALL_WATERLINE_Y,
    wetnessRange = 4.0,
  } = options;

  const uTime = uniform(0);
  const uWaterLevel = uniform(waterLevel);
  const uWetnessRange = uniform(wetnessRange);
  const uWeatherWetness = uniform(0);
  const uniforms: RiverUniformRefs = { uTime, uWaterLevel, uWetnessRange, uWeatherWetness };

  const { worldPos, worldNormal, viewDir } = riverVaryings();
  const heightAboveWater = worldPos.y.sub(uWaterLevel);

  const { albedo, parallaxOffset } = buildRiverAlbedo(material, enableTriplanar, heightAboveWater, worldNormal, viewDir);
  material.colorNode = albedo;
  setDiffuseColorPost(
    material,
    buildRiverColorTerms(
      { enableWetness, enableMoss, enableTriplanar, waterLevel, wetnessRange },
      uniforms,
      worldPos,
      worldNormal,
      heightAboveWater,
      parallaxOffset,
    ) as unknown as Node,
  );
  material.roughnessNode = buildRiverRoughnessNode(heightAboveWater, uWetnessRange, uWeatherWetness);

  material.userData['riverUniforms'] = uniforms;
  material.userData['riverShader'] = { waterLevel, wetnessRange, time: 0 };
  return material;
}

export function createRiverNodeMaterial(
  parameters: THREE.MeshStandardMaterialParameters = {},
  options: RiverMaterialOptions = {}
): MeshStandardNodeMaterial {
  return applyRiverGraph(new MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0.1, ...parameters }), options);
}

/** The node twin of `extendRiverMaterial(source)`: every property of the source, plus the graph. */
export function copyStandardPropsToRiverMaterial(
  source: THREE.MeshStandardMaterial,
  options: RiverMaterialOptions = {}
): MeshStandardNodeMaterial {
  return applyRiverGraph(copyStandard(source), options);
}

export function updateRiverNodeMaterial(
  material: MeshStandardNodeMaterial,
  time: number,
  options: { waterLevel?: number; weatherWetness?: number } | number = {}
) {
  const refs = material.userData['riverUniforms'] as RiverUniformRefs | undefined;
  if (!refs) return;

  refs.uTime.value = time;

  if (typeof options === 'number') {
    refs.uWaterLevel.value = options;
  } else if (options && typeof options === 'object') {
    if (options.waterLevel !== undefined) refs.uWaterLevel.value = options.waterLevel;
    if (options.weatherWetness !== undefined) refs.uWeatherWetness.value = options.weatherWetness;
  }
}
