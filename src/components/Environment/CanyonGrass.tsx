import { useMemo } from 'react';
import * as THREE from 'three';
import { createVegetationSurfaceMaterial, updateVegetationSurfaceMaterial } from '../../materials/foliage/createFoliageSurfaceMaterial';
import { resolveMaterialBackend } from '../../rendering/materialBackend';
import type { BiomeDecorationProps, PlacementTransform } from './types';
import { PooledInstances } from '../../rendering/instancing/InstancePools';
import { type PooledItem, type PoolSpec } from '../../rendering/instancing/instancePoolTypes';
import { sinHash } from '../../math/hash';

const hash = (n: number): number => sinHash(n * 9.173);

/** Stable stand-in for absent transforms, so the instance memo is not rebuilt every render. */
const NO_TRANSFORMS: PlacementTransform[] = [];

function buildCanyonGrass(): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(0.08, 0.65, 1, 3);
  geo.translate(0, 0.32, 0);

  // Vertex color gradient: dusty base, sun-bleached tip
  const positions = geo.attributes['position'];
  const colors = new Float32Array(positions.count * 3);
  const base = new THREE.Color('#a8845a');
  const tip = new THREE.Color('#e0c98a');
  const c = new THREE.Color();
  for (let i = 0; i < positions.count; i++) {
    const t = THREE.MathUtils.clamp(positions.getY(i) / 0.65, 0, 1);
    c.copy(base).lerp(tip, t);
    colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

function createCanyonGrassMaterial(): THREE.Material {
  const mat = new THREE.MeshStandardMaterial({
    color: '#c8a86e',
    roughness: 0.88,
    metalness: 0,
    side: THREE.DoubleSide,
    vertexColors: true,
  });
  return createVegetationSurfaceMaterial(resolveMaterialBackend().backend, mat, { plantHeight: 0.65, windStrength: 0.05, windSpeed: 1.3 });
}

/** Every segment's canyon grass shares one draw; wind is advanced once per frame for the pool (#595 B.1). */
const CANYON_GRASS_POOL: PoolSpec = {
  id: 'canyon-grass',
  receiveShadow: true,
  colors: true,
  frame: (material, state) => updateVegetationSurfaceMaterial(material, state.clock.elapsedTime),
};

export default function CanyonGrass({ transforms }: BiomeDecorationProps) {
  const safeTransforms = Array.isArray(transforms) ? transforms : NO_TRANSFORMS;

  const items = useMemo((): PooledItem[] => safeTransforms.map((transform, index) => {
    const position = transform.position;
    const rotation = transform.rotation ?? new THREE.Euler();
    const scale = transform.scale ?? new THREE.Vector3(1, 1, 1);
    const seed = position.x * 0.43 + position.z * 0.29 + index * 1.33;
    const yaw = rotation.y + (hash(seed + 0.7) - 0.5) * 0.4;
    const lean = (hash(seed + 1.4) - 0.5) * 0.35;
    return {
      position,
      rotation: new THREE.Euler(lean, yaw, (hash(seed + 2.1) - 0.5) * 0.12),
      scale: new THREE.Vector3(
        scale.x * (0.85 + hash(seed + 2.9) * 0.35),
        scale.y * (0.9 + hash(seed + 3.6) * 0.6),
        scale.z
      ),
      color: new THREE.Color(0xffffff).multiplyScalar(0.82 + hash(seed + 4.2) * 0.25),
    };
  }), [safeTransforms]);

  if (!items.length) return null;

  return (
    <PooledInstances
      spec={CANYON_GRASS_POOL}
      geometry={buildCanyonGrass}
      material={createCanyonGrassMaterial}
      items={items}
    />
  );
}
