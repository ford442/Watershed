/**
 * The river-aware surface node graph: wetness, moss / lichen, caustic shimmer,
 * triplanar + parallax albedo, cracks, stratification and height tint on a
 * MeshStandardNodeMaterial (#256 path A, #555 A.2).
 *
 * Reached through the material host (src/materials/river/createRiverSurfaceMaterial.ts),
 * which is what the scene calls; nothing constructs this directly.
 * `copyStandardPropsToRiverMaterial` is the one owner of the graph.
 *
 * Stage for stage: the albedo replacement is the `colorNode` (colour × parallax /
 * triplanar texel), the colour additions run on the resolved diffuse colour
 * (`setDiffuseColorPost`, so the vertex and instance colour sit under them), and
 * the varyings come from the raw attributes through `modelMatrix`.
 */

import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import type { Node, UniformNode } from 'three/webgpu';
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
  /**
   * Segment-relative surfaces: read the height above the water from this float
   * vertex attribute (the treadmill floor and wall carry `waterlineHeight`)
   * instead of world Y − `waterLevel`. The river descends hundreds of metres,
   * so a world-Y waterline is only right on the first segments. Every mesh drawn
   * with the material must carry the attribute. In this mode `uStageRise` lifts
   * the wet band (the SWE stage) and the splash-zone moss band is drawn.
   */
  heightAttribute?: string | null;
  /**
   * Waterline → rim grade stops (BiomePalette `wallWaterlineTint` / `wallRimColor`).
   * Needs `heightAttribute`; null draws no grade.
   */
  grade?: { waterlineTint: THREE.ColorRepresentation; rimColor: THREE.ColorRepresentation } | null;
  /** The moss / splash-band colour (BiomePalette `rockMossColor`); default SHADERS.MOSS_COLOR. */
  mossColor?: THREE.ColorRepresentation | null;
}

/** The grade's colour uniforms, when the material was built with `grade`. */
export interface RiverGradeRefs {
  uWaterlineTint: UniformNode<'color', THREE.Color>;
  uRimColor: UniformNode<'color', THREE.Color>;
}

export interface RiverUniformRefs {
  uTime: FloatUniform;
  uWaterLevel: FloatUniform;
  uWetnessRange: FloatUniform;
  uWeatherWetness: FloatUniform;
  /** Metres the wet band rides above the surface's own waterline (`heightAttribute` mode only). */
  uStageRise: FloatUniform;
  uMossColor: UniformNode<'color', THREE.Color>;
  grade: RiverGradeRefs | null;
}

/**
 * The vertex varyings: from the raw `position` /
 * `normal` attributes through `modelMatrix` only — no instance matrix, no
 * displacement (an instanced debris pool shades every instance at its mesh-space
 * position) — and the view direction normalised per vertex.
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

/** `map.matrix`, refreshed per object. */
function textureTransform(map: THREE.Texture) {
  return uniform(map.matrix).onObjectUpdate(() => {
    if (map.matrixAutoUpdate) map.updateMatrix();
    return map.matrix;
  });
}

/**
 * The albedo sampled with a cheap parallax
 * offset off the displacement map, blended toward a raw-`uv2` projection on
 * high and steep faces. Only with a map; the triplanar half only
 * without a light / AO map (they claim `uv2`). Returns colour × texel
 * — what `diffuseColor` holds after the albedo — and the parallax offset,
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

/**
 * Waterline → rim grade: darker and more saturated toward the waterline, the
 * biome's dry rim colour toward the top. The rim target keeps the texel's
 * relative brightness so the rock does not flatten to a swatch.
 */
function applyWaterlineGrade(diffuse: Vec3Node, grade: RiverGradeRefs, height: FloatNode, worldPos: Vec3Node): Vec3Node {
  const jitter = fbm2(worldPos.xz.mul(0.18).add(vec2(worldPos.y.mul(0.07), float(5.3)))).mul(1.2).sub(0.6);
  const h = height.add(jitter);
  const luma = dot(diffuse, vec3(0.299, 0.587, 0.114));
  const saturated = mix(vec3(luma), diffuse, float(ROCK_SHADER.GRADE_SATURATION));
  const waterlineBand = float(1).sub(smoothstep(float(0), float(ROCK_SHADER.GRADE_WATERLINE_SPAN), h));
  const waterlineTarget = mix(saturated.mul(0.62), grade.uWaterlineTint.mul(luma.mul(2.2)), float(0.35));
  let graded = mix(diffuse, waterlineTarget, waterlineBand.mul(ROCK_SHADER.GRADE_WATERLINE_STRENGTH)) as unknown as Vec3Node;
  const rimBand = smoothstep(float(ROCK_SHADER.GRADE_RIM_LOW), float(ROCK_SHADER.GRADE_RIM_HIGH), h);
  const rimTarget = grade.uRimColor.mul(float(0.7).add(luma.mul(1.5)));
  graded = mix(graded, rimTarget, rimBand.mul(ROCK_SHADER.GRADE_RIM_STRENGTH)) as unknown as Vec3Node;
  return graded;
}

/**
 * Splash-zone moss: a band just above the waterline, on faces that look up
 * (geometry normal · up), broken by a noise mask — where spray keeps the rock wet.
 */
function applySplashMoss(
  diffuse: Vec3Node,
  mossColor: UniformNode<'color', THREE.Color>,
  height: FloatNode,
  worldPos: Vec3Node,
  worldNormal: Vec3Node,
): Vec3Node {
  const band = smoothstep(float(ROCK_SHADER.SPLASH_MOSS_LOW), float(ROCK_SHADER.SPLASH_MOSS_PEAK), height).mul(
    float(1).sub(smoothstep(float(ROCK_SHADER.SPLASH_MOSS_PEAK), float(ROCK_SHADER.SPLASH_MOSS_HIGH), height)),
  );
  const facing = smoothstep(
    float(MOSS_NORMAL_MASK.low),
    float(MOSS_NORMAL_MASK.high),
    dot(normalize(worldNormal), vec3(0, 1, 0)),
  );
  const mask = smoothstep(float(0.42), float(0.68), fbm2(worldPos.xz.mul(0.35).add(vec2(-3.1, 8.4))));
  const amount = band.mul(facing).mul(mask).mul(ROCK_SHADER.SPLASH_MOSS_STRENGTH);
  return mix(diffuse, mossColor.mul(float(0.8).add(mask.mul(0.4))), amount) as unknown as Vec3Node;
}

/** The colour additions, on the resolved diffuse colour (vertex / instance colour included). */
function buildRiverColorTerms(
  options: { enableWetness: boolean; enableMoss: boolean; segmentRelative: boolean },
  uniforms: RiverUniformRefs,
  worldPos: Vec3Node,
  worldNormal: Vec3Node,
  heightAboveWater: FloatNode,
  wetHeight: FloatNode,
  parallaxOffset: Vec2Node,
) {
  const { enableWetness, enableMoss, segmentRelative } = options;
  const { uTime, uWetnessRange, uWeatherWetness, uMossColor, grade } = uniforms;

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
    // Moss only where the larger of the two masks exceeds 0.08.
    diffuse = select(maskMax.greaterThan(0.08), mix(diffuse, growthColor, mossIntensity), diffuse);
  }

  if (grade) {
    diffuse = applyWaterlineGrade(diffuse, grade, heightAboveWater, worldPos);
  }

  if (segmentRelative) {
    diffuse = applySplashMoss(diffuse, uMossColor, heightAboveWater, worldPos, worldNormal);
  }

  if (enableWetness) {
    const wetnessNoise = fbm2(worldPos.xz.mul(0.3).add(vec2(worldPos.y.mul(0.15), float(0)))).mul(1.6).sub(0.8);
    const wetRange = max(float(0.05), uWetnessRange.add(wetnessNoise));
    const baseWetness = float(1).sub(smoothstep(float(0), wetRange, wetHeight));
    const weatherWetnessFactor = uWeatherWetness.mul(
      float(1).sub(smoothstep(float(0), wetRange.mul(1.5), wetHeight))
    );
    const combinedWetness = clamp(baseWetness.add(weatherWetnessFactor), float(0), float(1));
    // The darkening factor is quantised to two decimals.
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

/** The wet-roughness reduction — applied whatever `enableWetness` says. */
function buildRiverRoughnessNode(
  wetHeight: FloatNode,
  uWetnessRange: FloatUniform,
  uWeatherWetness: FloatUniform,
  wetDrop: number,
) {
  const baseWetnessR = float(1).sub(smoothstep(float(0), uWetnessRange, wetHeight));
  const weatherWetnessR = uWeatherWetness.mul(
    float(1).sub(smoothstep(float(0), uWetnessRange.mul(1.5), wetHeight))
  );
  const combinedWetnessR = clamp(baseWetnessR.add(weatherWetnessR), float(0), float(1));
  return materialRoughness.mul(float(1).sub(combinedWetnessR.mul(wetDrop)));
}

/** Give a standard node material the river graph. */
function applyRiverGraph(material: MeshStandardNodeMaterial, options: RiverMaterialOptions): MeshStandardNodeMaterial {
  const {
    enableWetness = true,
    enableMoss = true,
    enableTriplanar = true,
    waterLevel = WALL_WATERLINE_Y,
    wetnessRange = 4.0,
    heightAttribute = null,
    grade = null,
    mossColor = null,
  } = options;
  const segmentRelative = !!heightAttribute;

  const uTime = uniform(0);
  const uWaterLevel = uniform(waterLevel);
  const uWetnessRange = uniform(wetnessRange);
  const uWeatherWetness = uniform(0);
  const uStageRise = uniform(0);
  const uMossColor = uniform(new THREE.Color(mossColor ?? SHADERS.MOSS_COLOR));
  const gradeRefs: RiverGradeRefs | null =
    segmentRelative && grade
      ? { uWaterlineTint: uniform(new THREE.Color(grade.waterlineTint)), uRimColor: uniform(new THREE.Color(grade.rimColor)) }
      : null;
  const uniforms: RiverUniformRefs = {
    uTime,
    uWaterLevel,
    uWetnessRange,
    uWeatherWetness,
    uStageRise,
    uMossColor,
    grade: gradeRefs,
  };

  const { worldPos, worldNormal, viewDir } = riverVaryings();
  // Segment-relative: the attribute is the height above this row's water surface.
  const heightAboveWater: FloatNode = heightAttribute
    ? (varying(attribute<'float'>(heightAttribute, 'float'), 'vRiverWaterlineHeight') as unknown as FloatNode)
    : worldPos.y.sub(uWaterLevel);
  // The wet band rides the stage: a rise of r metres wets r metres more wall.
  const wetHeight = segmentRelative ? heightAboveWater.sub(uStageRise) : heightAboveWater;

  const { albedo, parallaxOffset } = buildRiverAlbedo(material, enableTriplanar, heightAboveWater, worldNormal, viewDir);
  material.colorNode = albedo;
  setDiffuseColorPost(
    material,
    buildRiverColorTerms(
      { enableWetness, enableMoss, segmentRelative },
      uniforms,
      worldPos,
      worldNormal,
      heightAboveWater,
      wetHeight,
      parallaxOffset,
    ) as unknown as Node,
  );
  material.roughnessNode = buildRiverRoughnessNode(
    wetHeight,
    uWetnessRange,
    uWeatherWetness,
    segmentRelative ? ROCK_SHADER.WET_ROUGHNESS_DROP : 0.35,
  );

  material.userData['riverUniforms'] = uniforms;
  material.userData['riverShader'] = { waterLevel, wetnessRange, time: 0, heightAttribute };
  return material;
}

/** @public — reached through the lazy `nodeMaterials` namespace. */
export function createRiverNodeMaterial(
  parameters: THREE.MeshStandardMaterialParameters = {},
  options: RiverMaterialOptions = {}
): MeshStandardNodeMaterial {
  return applyRiverGraph(new MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0.1, ...parameters }), options);
}

/** Every property of the source, plus the river graph. @public */
export function copyStandardPropsToRiverMaterial(
  source: THREE.MeshStandardMaterial,
  options: RiverMaterialOptions = {}
): MeshStandardNodeMaterial {
  return applyRiverGraph(copyStandard(source), options);
}

/** @public — reached through the lazy `nodeMaterials` namespace. */
export function updateRiverNodeMaterial(
  material: MeshStandardNodeMaterial,
  time: number,
  options: { waterLevel?: number; weatherWetness?: number; stageRise?: number } | number = {}
) {
  const refs = material.userData['riverUniforms'] as RiverUniformRefs | undefined;
  if (!refs) return;

  refs.uTime.value = time;

  if (typeof options === 'number') {
    refs.uWaterLevel.value = options;
  } else if (options && typeof options === 'object') {
    if (options.waterLevel !== undefined) refs.uWaterLevel.value = options.waterLevel;
    if (options.weatherWetness !== undefined) refs.uWeatherWetness.value = options.weatherWetness;
    if (options.stageRise !== undefined) {
      refs.uStageRise.value = Math.max(0, Math.min(ROCK_SHADER.STAGE_RISE_MAX, options.stageRise));
    }
  }
}
