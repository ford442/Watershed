/**
 * Node twins of the critter `onBeforeCompile` hosts in createCritterMaterials.ts,
 * term for term (#555 A.2). The flap and the swim edit `transformed` after
 * `begin_vertex` — the mesh's own space, before `instanceMatrix` — so they run
 * through `setPreInstancePosition` (a `positionNode` would see instanced
 * positions: the flap would rotate around a hinge in the wrong space and the
 * swim wave would key off the instance's world z).
 */
import * as THREE from 'three';
import type { MeshBasicNodeMaterial, MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, Node } from 'three/webgpu';
import { Fn, attribute, cos, materialOpacity, positionLocal, select, sin, uniform, vec3 } from 'three/tsl';
import { copyBasic, copyStandardOrPhysical } from '../tsl/copyMaterial';
import { setPreInstancePosition } from '../tsl/stageHooks';

/**
 * attachGlslFlap: wings (aFlap = ±1) rotate about aHinge in the XY plane, the
 * back pair (aFlap < 0) half a beat behind; aFlap = 0 (body, head) stays put.
 */
function flapMaterial(source: THREE.MeshStandardMaterial): MeshStandardNodeMaterial | MeshPhysicalNodeMaterial {
  const uTime = uniform(0);
  const material = copyStandardOrPhysical(source);
  const aFlap = attribute<'float'>('aFlap', 'float');
  const aHinge = attribute<'vec3'>('aHinge', 'vec3');
  const instancePhase = attribute<'float'>('instancePhase', 'float');
  const flapped = Fn(() => {
    const flapFreq = instancePhase.mul(10).add(24);
    const phaseOffset = select(aFlap.greaterThan(0), 0, 3.14159);
    const flapAngle = sin(uTime.mul(flapFreq).add(instancePhase.mul(6.2831)).add(phaseOffset)).mul(0.65).add(0.15);
    const rel = positionLocal.sub(aHinge);
    const ca = cos(flapAngle);
    const sa = sin(flapAngle);
    const rotated = vec3(rel.x.mul(ca).sub(rel.y.mul(sa)), rel.x.mul(sa).add(rel.y.mul(ca)), rel.z);
    return select(aFlap.notEqual(0), aHinge.add(rotated), positionLocal);
  })();
  setPreInstancePosition(material, flapped as unknown as Node);
  material.userData['uniforms'] = { uTime };
  material.userData['materialBackend'] = 'tsl';
  material.userData['shader'] = { uniforms: { uTime } };
  return material;
}

export function createDragonflyBodyNodeMaterial(source: THREE.MeshStandardMaterial): MeshStandardNodeMaterial | MeshPhysicalNodeMaterial {
  return flapMaterial(source);
}

/** The wing source is a MeshPhysicalMaterial (transparent, iridescent): it stays physical. */
export function createDragonflyWingNodeMaterial(source: THREE.MeshStandardMaterial): MeshStandardNodeMaterial | MeshPhysicalNodeMaterial {
  return flapMaterial(source);
}

/** attachGlslSwim: a tail wave along the mesh's own z. */
export function createFishNodeMaterial(source: THREE.MeshStandardMaterial): MeshStandardNodeMaterial | MeshPhysicalNodeMaterial {
  const uTime = uniform(0);
  const material = copyStandardOrPhysical(source);
  const aTailWeight = attribute<'float'>('aTailWeight', 'float');
  const instancePhase = attribute<'float'>('instancePhase', 'float');
  const instanceFreq = attribute<'float'>('instanceFreq', 'float');
  const swum = Fn(() => {
    const swimWave = sin(uTime.mul(instanceFreq).add(instancePhase.mul(6.2831)).add(positionLocal.z.mul(-3)));
    return positionLocal.add(vec3(swimWave.mul(0.16).mul(aTailWeight), 0, 0));
  })();
  setPreInstancePosition(material, swum as unknown as Node);
  material.userData['uniforms'] = { uTime };
  material.userData['materialBackend'] = 'tsl';
  material.userData['shader'] = { uniforms: { uTime } };
  return material;
}

/** attachGlslRing: the source's alpha × the per-instance `ringAlpha`. */
export function createFishRingNodeMaterial(source: THREE.MeshBasicMaterial): MeshBasicNodeMaterial {
  const material = copyBasic(source);
  const ringAlpha = attribute<'float'>('ringAlpha', 'float');
  material.opacityNode = materialOpacity.mul(ringAlpha);
  material.userData['materialBackend'] = 'tsl';
  return material;
}
