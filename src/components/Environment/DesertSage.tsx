import { useMemo } from 'react';
import * as THREE from 'three';
import type { BiomeDecorationProps, PlacementTransform } from './types';
import { PooledInstances } from '../../rendering/instancing/InstancePools';
import { type PooledItem, type PoolSpec } from '../../rendering/instancing/instancePoolTypes';
import { sinHash } from '../../math/hash';

const hash = (n: number): number => sinHash(n * 18.233);

/** Stable stand-in for absent transforms, so the instance memo is not rebuilt every render. */
const NO_TRANSFORMS: PlacementTransform[] = [];

function buildSage(): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(0.3, 0);
  geo.scale(1.25, 0.9, 1.15);
  geo.translate(0, 0.24, 0);
  geo.computeVertexNormals();
  return geo;
}

const createSageMaterial = () =>
  new THREE.MeshStandardMaterial({ color: '#8fa89f', roughness: 0.95, metalness: 0 });

/** Every segment's sage shares one draw (#595 B.1). */
const SAGE_POOL: PoolSpec = { id: 'desert-sage', castShadow: true, receiveShadow: true, colors: true };

export default function DesertSage({ transforms }: BiomeDecorationProps) {
  const safeTransforms = Array.isArray(transforms) ? transforms : NO_TRANSFORMS;

  const items = useMemo((): PooledItem[] => safeTransforms.map((transform, index) => {
    const position = transform.position;
    const rotation = transform.rotation ?? new THREE.Euler();
    const scale = transform.scale ?? new THREE.Vector3(1, 1, 1);
    const seed = position.x * 0.21 + position.z * 0.37 + index * 2.13;
    const scaleJitter = 0.85 + hash(seed + 0.9) * 0.45;
    return {
      position,
      rotation,
      scale: new THREE.Vector3(
        scale.x * (0.95 + hash(seed + 1.7) * 0.35),
        scale.y * scaleJitter,
        scale.z * (0.95 + hash(seed + 2.5) * 0.35),
      ),
      color: new THREE.Color('#8fa89f').multiplyScalar(0.85 + hash(seed + 3.1) * 0.25),
    };
  }), [safeTransforms]);

  if (!items.length) return null;

  return <PooledInstances spec={SAGE_POOL} geometry={buildSage} material={createSageMaterial} items={items} />;
}
