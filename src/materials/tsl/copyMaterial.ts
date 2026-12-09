/**
 * copyMaterial — a classic three material's look carried onto its node twin.
 *
 * A GLSL host extends the material it is given (`onBeforeCompile`), so every
 * property of that source — maps, normal / roughness / AO maps, transparency,
 * side, physical lobes — draws on that path. A twin built from a hand-picked
 * subset of those properties silently drops the rest (the rock twin drew no
 * normal or roughness map; the dragonfly wing twin drew opaque, without its
 * iridescence). These copy every property the node material reads.
 */
import * as THREE from 'three';
import { MeshBasicNodeMaterial, MeshPhysicalNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';

/** Properties every `Material` draws with. */
const MATERIAL_KEYS = [
  'side',
  'transparent',
  'opacity',
  'alphaTest',
  'alphaToCoverage',
  'blending',
  'depthWrite',
  'depthTest',
  'colorWrite',
  'vertexColors',
  'premultipliedAlpha',
  'dithering',
  'polygonOffset',
  'polygonOffsetFactor',
  'polygonOffsetUnits',
  'shadowSide',
  'toneMapped',
] as const;

/** MeshBasicMaterial's own. */
const BASIC_KEYS = [
  'color',
  'map',
  'lightMap',
  'lightMapIntensity',
  'aoMap',
  'aoMapIntensity',
  'specularMap',
  'alphaMap',
  'envMap',
  'combine',
  'reflectivity',
  'refractionRatio',
  'wireframe',
  'fog',
] as const;

/** MeshStandardMaterial's own. */
const STANDARD_KEYS = [
  'color',
  'roughness',
  'metalness',
  'map',
  'lightMap',
  'lightMapIntensity',
  'aoMap',
  'aoMapIntensity',
  'emissive',
  'emissiveIntensity',
  'emissiveMap',
  'bumpMap',
  'bumpScale',
  'normalMap',
  'normalMapType',
  'normalScale',
  'displacementMap',
  'displacementScale',
  'displacementBias',
  'roughnessMap',
  'metalnessMap',
  'alphaMap',
  'envMap',
  'envMapIntensity',
  'wireframe',
  'flatShading',
  'fog',
] as const;

/** MeshPhysicalMaterial's own. */
const PHYSICAL_KEYS = [
  'anisotropy',
  'anisotropyRotation',
  'anisotropyMap',
  'clearcoat',
  'clearcoatMap',
  'clearcoatRoughness',
  'clearcoatRoughnessMap',
  'clearcoatNormalMap',
  'clearcoatNormalScale',
  'ior',
  'iridescence',
  'iridescenceMap',
  'iridescenceIOR',
  'iridescenceThicknessMap',
  'iridescenceThicknessRange',
  'sheen',
  'sheenColor',
  'sheenColorMap',
  'sheenRoughness',
  'sheenRoughnessMap',
  'transmission',
  'transmissionMap',
  'thickness',
  'thicknessMap',
  'attenuationDistance',
  'attenuationColor',
  'specularIntensity',
  'specularIntensityMap',
  'specularColor',
  'specularColorMap',
  'dispersion',
] as const;

/**
 * `source`'s values for `keys`. Vectors and arrays are cloned: a node material
 * built from three's shared defaults holds some of them by reference.
 */
function pick(source: THREE.Material, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const from = source as unknown as Record<string, unknown>;
  for (const key of keys) {
    const value = from[key];
    if (value === undefined) continue;
    if (value instanceof THREE.Vector2) out[key] = value.clone();
    else if (Array.isArray(value)) out[key] = [...value];
    else out[key] = value;
  }
  return out;
}

export function copyBasic(source: THREE.MeshBasicMaterial, extra?: THREE.MeshBasicMaterialParameters): MeshBasicNodeMaterial {
  return new MeshBasicNodeMaterial({ ...pick(source, [...MATERIAL_KEYS, ...BASIC_KEYS]), ...extra });
}

export function copyStandard(source: THREE.MeshStandardMaterial, extra?: THREE.MeshStandardMaterialParameters): MeshStandardNodeMaterial {
  return new MeshStandardNodeMaterial({ ...pick(source, [...MATERIAL_KEYS, ...STANDARD_KEYS]), ...extra });
}

/** A physical source keeps its physical lobes; a plain standard one draws as standard. */
export function copyStandardOrPhysical(
  source: THREE.MeshStandardMaterial,
): MeshStandardNodeMaterial | MeshPhysicalNodeMaterial {
  if (!(source as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) return copyStandard(source);
  return new MeshPhysicalNodeMaterial(pick(source, [...MATERIAL_KEYS, ...STANDARD_KEYS, ...PHYSICAL_KEYS]));
}
