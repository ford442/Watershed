/**
 * Node twins of the foliage `onBeforeCompile` hosts — TreeShader.ts,
 * VegetationShader.ts, RockShader.ts — term for term (#555 A.2).
 *
 * The GLSL wind edits `transformed` after `begin_vertex`, i.e. in the mesh's
 * own space before `instanceMatrix`, and seeds its phase off the instance
 * origin (`instanceMatrix[3]`); `setPreInstancePosition` is that stage here.
 * The rock terms edit `diffuseColor` after `color_fragment` (so the instance
 * colour is in the seed and under the moss); `setDiffuseColorPost` is that.
 */
import * as THREE from 'three';
import type { MeshStandardNodeMaterial, Node, NodeBuilder } from 'three/webgpu';
import {
  Fn,
  abs,
  atan,
  attribute,
  clamp,
  cos,
  diffuseColor,
  dot,
  float,
  fract,
  length,
  materialEmissive,
  materialRoughness,
  max,
  mix,
  modelWorldMatrix,
  normalViewGeometry,
  normalWorldGeometry,
  normalize,
  positionLocal,
  positionView,
  positionWorld,
  pow,
  select,
  sin,
  smoothstep,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { TreeShaderOptions } from '../../utils/TreeShader';
import type { VegetationShaderOptions } from '../../utils/VegetationShader';
import type { RockShaderOptions } from '../../utils/RockShader';
import { WATER_LEVEL } from '../../constants/game';
import { valueNoise } from '../tsl/noise';
import { copyStandard } from '../tsl/copyMaterial';
import { instanceOrigin, setDiffuseColorPost, setPreInstancePosition } from '../tsl/stageHooks';
import type { FloatNode, Vec2Node, Vec3Node } from '../tsl/nodeTypes';

type NodeHandle = ReturnType<typeof float>;
const nd = (u: { value: unknown }): NodeHandle => u as unknown as NodeHandle;
const nv = (u: { value: unknown }): Vec3Node => u as unknown as Vec3Node;

/**
 * A float vertex attribute the GLSL hosts declare unconditionally: a geometry
 * without it reads 0 there (a disabled attribute array), and 0 here — without
 * the node builder's missing-attribute warning.
 */
function optionalFloat(name: string): FloatNode {
  return Fn((builder: NodeBuilder) =>
    builder.geometry.hasAttribute(name) ? attribute<'float'>(name, 'float') : float(0),
  )() as unknown as FloatNode;
}

function optionalVec2(name: string): Vec2Node {
  return Fn((builder: NodeBuilder) =>
    builder.geometry.hasAttribute(name) ? attribute<'vec2'>(name, 'vec2') : vec2(0, 0),
  )() as unknown as Vec2Node;
}

// ---------------------------------------------------------------------------
// TreeShader
// ---------------------------------------------------------------------------

export function createTreeNodeMaterial(
  source: THREE.MeshStandardMaterial,
  options: TreeShaderOptions = {},
): MeshStandardNodeMaterial {
  const uTime = uniform(0);
  const windStrength = uniform(options.windStrength ?? 0.12);
  const windSpeed = uniform(options.windSpeed ?? 1.6);
  const sssColor = uniform(new THREE.Color(options.sssColor ?? '#ffe8b0'));
  const sssStrength = uniform(options.sssStrength ?? 0.35);
  const waterLevel = uniform(options.waterLevel ?? WATER_LEVEL);
  const rustleRadius = uniform(options.rustleRadius ?? 6.0);
  const rustleStrength = uniform(options.rustleStrength ?? 2.5);
  const uPlayerPos = uniform(new THREE.Vector3(1e6, 1e6, 1e6));

  const windFactor = optionalFloat('windFactor');
  const isFoliage = optionalFloat('isFoliage');
  const isFoliageCard = optionalFloat('isFoliageCard');
  const leafSeed = optionalFloat('leafSeed');
  const cardUv = optionalVec2('cardUv');

  const material = copyStandard(source, { side: THREE.DoubleSide });

  // Vertex: wind sway + player rustle + leaf flutter, before instancing.
  const sway = Fn(() => {
    const instWorldPos = modelWorldMatrix.mul(vec4(instanceOrigin, 1)).xyz;
    const distToPlayer = length(instWorldPos.xz.sub(nv(uPlayerPos).xz));
    const rustle = float(1).sub(smoothstep(0, nd(rustleRadius), distToPlayer)).mul(nd(rustleStrength));

    const instSeed = instanceOrigin.x.mul(0.7).add(instanceOrigin.z.mul(1.3));
    const windPhase = nd(uTime).mul(nd(windSpeed)).add(instSeed);
    const windAmount = nd(windStrength).mul(rustle.add(1));
    const windSway = sin(windPhase).mul(windFactor).mul(windAmount);
    const windSwaySecondary = sin(windPhase.mul(2.3).add(1.7)).mul(windFactor).mul(windAmount).mul(0.35);

    const flutterPhase = nd(uTime).mul(rustle.mul(3).add(5)).add(leafSeed.mul(6.2831));
    const flutter = sin(flutterPhase).mul(0.05).mul(isFoliageCard).mul(rustle.add(1));
    const leafAngle = leafSeed.mul(6.2831);

    return positionLocal.add(
      vec3(
        windSway.add(flutter.mul(cos(leafAngle))),
        abs(flutter).mul(0.3),
        windSway.mul(0.6).add(windSwaySecondary).add(flutter.mul(sin(leafAngle))),
      ),
    );
  })();
  setPreInstancePosition(material, sway as unknown as Node);

  // Fragment: carve a serrated leaf/needle silhouette out of card quads.
  const lc = cardUv.sub(0.5);
  const angle = atan(lc.y, lc.x);
  const serration = sin(angle.mul(14)).mul(0.05).add(cos(angle.mul(5)).mul(0.03));
  const leafShape = lc.x.mul(lc.x).div(0.22 * 0.22).add(lc.y.mul(lc.y).div(0.5 * 0.5));
  material.maskNode = isFoliageCard.greaterThan(0.5).and(leafShape.greaterThan(float(1).sub(serration))).not();

  // Fresnel backlight / translucency for foliage (GLSL: raw vNormal · vViewPosition).
  const treeFresnel = pow(
    float(1).sub(max(dot(normalViewGeometry, normalize(positionView.negate())), 0)),
    2,
  );
  material.emissiveNode = materialEmissive.add(nv(sssColor).mul(treeFresnel).mul(isFoliage).mul(nd(sssStrength)));

  // Wet sheen near the waterline.
  const treeWetness = float(1)
    .sub(smoothstep(0, 3, abs(positionWorld.y.sub(nd(waterLevel)))))
    .mul(isFoliage);
  material.roughnessNode = materialRoughness.mul(float(1).sub(treeWetness.mul(0.45)));

  material.userData['treeUniforms'] = { uPlayerPos };
  material.userData['uniforms'] = {
    uTime,
    uWindStrength: windStrength,
    uWindSpeed: windSpeed,
    uSSSColor: sssColor,
    uSSSStrength: sssStrength,
    uWaterLevel: waterLevel,
    uRustleRadius: rustleRadius,
    uRustleStrength: rustleStrength,
    uPlayerPos,
  };
  material.userData['materialBackend'] = 'tsl';
  return material;
}

export function updateTreeNodeMaterial(
  material: THREE.Material,
  time: number,
  playerPos?: THREE.Vector3,
): void {
  const u = material.userData['uniforms'] as Record<string, { value: unknown }> | undefined;
  if (u?.['uTime']) u['uTime'].value = time;
  if (playerPos && material.userData['treeUniforms']?.uPlayerPos?.value instanceof THREE.Vector3) {
    material.userData['treeUniforms'].uPlayerPos.value.copy(playerPos);
  }
  if (playerPos && u?.['uPlayerPos']?.value instanceof THREE.Vector3) {
    u['uPlayerPos'].value.copy(playerPos);
  }
}

// ---------------------------------------------------------------------------
// VegetationShader
// ---------------------------------------------------------------------------

export function createVegetationNodeMaterial(
  source: THREE.MeshStandardMaterial,
  options: VegetationShaderOptions = {},
): MeshStandardNodeMaterial {
  const plantHeight = uniform(options.plantHeight ?? 1);
  const windStrength = uniform(options.windStrength ?? 0.06);
  const windSpeed = uniform(options.windSpeed ?? 1.4);
  const uTime = uniform(0);
  const bob = options.mode === 'bob';
  const material = copyStandard(source);

  const wind = Fn(() => {
    const t = nd(uTime).mul(nd(windSpeed));
    const ws = nd(windStrength);
    const phase = instanceOrigin.x.mul(0.9).add(instanceOrigin.z.mul(1.4));
    if (bob) {
      return positionLocal.add(
        vec3(
          sin(t.mul(0.4).add(phase.mul(1.3))).mul(ws).mul(0.4),
          sin(t.mul(0.6).add(phase)).mul(ws),
          cos(t.mul(0.5).add(phase.mul(0.9))).mul(ws).mul(0.4),
        ),
      );
    }
    const h = clamp(positionLocal.y.div(max(nd(plantHeight), 0.0001)), 0, 1);
    const heightWeight = h.mul(h);
    const sway = sin(t.add(phase)).mul(ws);
    const sway2 = sin(t.mul(2.3).add(phase.mul(1.7)).add(positionLocal.x.mul(2))).mul(ws).mul(0.35);
    return positionLocal.add(
      vec3(
        sway.add(sway2).mul(heightWeight),
        0,
        cos(t.mul(0.8).add(phase.mul(0.6))).mul(ws).mul(0.5).mul(heightWeight),
      ),
    );
  })();
  setPreInstancePosition(material, wind as unknown as Node);

  material.userData['vegetationShader'] = options;
  material.userData['uniforms'] = { uTime, uWindStrength: windStrength, uWindSpeed: windSpeed, uPlantHeight: plantHeight };
  material.userData['materialBackend'] = 'tsl';
  return material;
}

export function updateVegetationNodeMaterial(
  material: THREE.Material,
  time: number,
  intensity = 1,
): void {
  const u = material.userData['uniforms'] as Record<string, { value: number }> | undefined;
  const base = material.userData['vegetationShader'] as VegetationShaderOptions | undefined;
  if (u?.['uTime']) u['uTime'].value = time;
  if (u?.['uWindStrength']) u['uWindStrength'].value = (base?.windStrength ?? 0.06) * intensity;
}

// ---------------------------------------------------------------------------
// RockShader
// ---------------------------------------------------------------------------

/** RockShader `rockFbm`: three octaves, lacunarity 2.02. */
const rockFbm = Fn(([p]: [Vec2Node]) => {
  const n0 = valueNoise(p);
  const n1 = valueNoise(p.mul(2.02));
  const n2 = valueNoise(p.mul(2.02 * 2.02));
  return n0.mul(0.5).add(n1.mul(0.25)).add(n2.mul(0.125));
});

export function createRockNodeMaterial(
  source: THREE.MeshStandardMaterial,
  options: RockShaderOptions = {},
): MeshStandardNodeMaterial {
  const waterLevel = uniform(options.waterLevel ?? WATER_LEVEL);
  const mossStrength = uniform(options.mossStrength ?? 0.4);
  const mossColor = uniform(new THREE.Color(options.mossColor ?? '#3f5c2a'));
  const lichenColor = uniform(new THREE.Color(options.lichenColor ?? '#9aa66b'));
  const streakStrength = uniform(options.streakStrength ?? 0.3);
  const streakColor = uniform(new THREE.Color(options.streakColor ?? '#5a3322'));
  const bandStrength = uniform(options.bandStrength ?? 0.0);
  const bandScale = uniform(options.bandScale ?? 2.4);
  const dustStrength = uniform(options.dustStrength ?? 0.2);
  const dustColor = uniform(new THREE.Color(options.dustColor ?? '#cdbf9a'));
  const wetnessRange = uniform(options.wetnessRange ?? 2.5);
  const rimStrength = uniform(options.rimStrength ?? 0.25);
  const rimColor = uniform(new THREE.Color(options.rimColor ?? '#cfe6ff'));

  const material = copyStandard(source);

  // GLSL vRockNormal: the instanced geometry normal in world space, unflipped.
  const N = normalWorldGeometry;
  const wp = positionWorld;
  const heightAboveWater = wp.y.sub(nd(waterLevel));
  const upFacing = clamp(N.y, 0, 1);
  const wetness = float(1).sub(smoothstep(0, nd(wetnessRange), abs(heightAboveWater)));

  const rockColor = Fn(() => {
    let c: Vec3Node = diffuseColor.rgb as unknown as Vec3Node;
    // Per-instance seed from the resolved colour (instance colour included).
    const instSeed = fract(sin(dot(c, vec3(12.9898, 78.233, 37.719))).mul(43758.5453));

    // Moss / lichen on upward faces near the waterline.
    const mossNoise = rockFbm(wp.xz.mul(0.6).add(instSeed.mul(10)));
    const mossBand = float(1).sub(smoothstep(0, 4, max(heightAboveWater, 0)));
    const mossMask = upFacing.mul(mossBand).mul(smoothstep(0.25, 0.75, mossNoise));
    const growth = mix(nv(mossColor), nv(lichenColor), mossNoise);
    c = select(nd(mossStrength).greaterThan(0.001), mix(c, growth, mossMask.mul(nd(mossStrength))), c);

    // Iron-oxide / water-staining drip streaks.
    const streak = rockFbm(vec2(wp.x.mul(3).add(instSeed.mul(20)), wp.y.mul(0.6)));
    const streakMask = smoothstep(0.55, 0.85, streak).mul(float(1).sub(upFacing.mul(0.6)));
    c = select(nd(streakStrength).greaterThan(0.001), mix(c, nv(streakColor), streakMask.mul(nd(streakStrength))), c);

    // Sedimentary stratification bands.
    const bandWarp = rockFbm(wp.xz.mul(0.4).add(instSeed.mul(5)));
    const band = sin(wp.y.mul(nd(bandScale)).add(bandWarp.mul(3))).mul(0.5).add(0.5);
    const bandContrast = smoothstep(0.2, 0.8, band);
    const bandFactor = mix(
      float(0.82),
      float(1.12),
      bandContrast.mul(nd(bandStrength)).add(float(1).sub(nd(bandStrength)).mul(0.5)),
    );
    c = select(nd(bandStrength).greaterThan(0.001), c.mul(bandFactor), c);

    // Dust / sand on flat upward faces.
    const dustNoise = rockFbm(wp.xz.mul(1.4).sub(instSeed.mul(8)));
    const dustMask = upFacing.mul(smoothstep(0.3, 0.9, dustNoise));
    c = select(nd(dustStrength).greaterThan(0.001), mix(c, nv(dustColor), dustMask.mul(nd(dustStrength)).mul(0.5)), c);

    // Wetness near the waterline: darken.
    return c.mul(float(1).sub(wetness.mul(0.32)));
  })();
  setDiffuseColorPost(material, rockColor as unknown as Node);

  // Fresnel rim (GLSL: the world normal against the view-space vViewPosition, as written).
  const rockFresnel = pow(float(1).sub(max(dot(normalize(N), normalize(positionView.negate())), 0)), 3);
  material.emissiveNode = materialEmissive.add(nv(rimColor).mul(rockFresnel).mul(nd(rimStrength)));

  material.roughnessNode = materialRoughness.mul(float(1).sub(wetness.mul(0.4)));

  material.userData['uniforms'] = {
    uWaterLevel: waterLevel,
    uMossStrength: mossStrength,
    uMossColor: mossColor,
    uLichenColor: lichenColor,
    uStreakStrength: streakStrength,
    uStreakColor: streakColor,
    uBandStrength: bandStrength,
    uBandScale: bandScale,
    uDustStrength: dustStrength,
    uDustColor: dustColor,
    uWetnessRange: wetnessRange,
    uRimStrength: rimStrength,
    uRimColor: rimColor,
  };
  material.userData['materialBackend'] = 'tsl';
  return material;
}
