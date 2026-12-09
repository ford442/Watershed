import { useMemo } from 'react';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createVegetationSurfaceMaterial, updateVegetationSurfaceMaterial } from '../../materials/foliage/createFoliageSurfaceMaterial';
import { resolveMaterialBackend } from '../../rendering/materialBackend';
import type { BiomeScopedDecorationProps } from './types';
import { PooledInstances } from '../../rendering/instancing/InstancePools';
import { type PooledItem, type PoolSpec } from '../../rendering/instancing/instancePoolTypes';
import { sinHash } from '../../math/hash';

const BASE_COLORS = {
  default: '#4e7336',
  slotCanyon: '#c8a86e',
};

const TIP_COLORS = {
  default: '#9bcf5a',
  slotCanyon: '#e0c98a',
};

const hash = (n: number): number => sinHash(n * 7.531);

const buildBlade = (
  height: number,
  width: number,
  curve: number,
  baseColor: THREE.Color,
  tipColor: THREE.Color,
): THREE.BufferGeometry => {
  const geo = new THREE.PlaneGeometry(width, height, 1, 4);
  geo.translate(0, height / 2, 0);

  const positions = geo.attributes['position'];
  const colors = new Float32Array(positions.count * 3);
  const c = new THREE.Color();

  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i);
    const y = positions.getY(i);
    const t = THREE.MathUtils.clamp(y / height, 0, 1);

    // Taper toward the tip
    positions.setX(i, x * (1 - t * 0.85));
    // Gentle bend toward the tip
    positions.setZ(i, -Math.pow(t, 2) * curve);

    // Vertex color gradient: darker base, brighter sun-catching tip
    c.copy(baseColor).lerp(tipColor, t);
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
};

/** Grass pools by palette: every segment of one palette shares one draw (#595 B.1). */
const GRASS_POOL: PoolSpec = {
  id: 'grass',
  receiveShadow: true,
  colors: true,
  frame: (material, state) => updateVegetationSurfaceMaterial(material, state.clock.elapsedTime),
};

/** 3 crossed tapered blade cards, vertex-coloured base → tip. */
function buildGrassGeometry(baseColor: string, tipColor: string): THREE.BufferGeometry {
  const base = new THREE.Color(baseColor);
  const tip = new THREE.Color(tipColor);
  const blades = [
    buildBlade(1.0, 0.16, 0.18, base, tip),
    buildBlade(0.85, 0.14, 0.22, base, tip).rotateY(Math.PI / 3),
    buildBlade(0.95, 0.15, 0.15, base, tip).rotateY(-Math.PI / 3),
  ];
  const merged = mergeGeometries(blades) || blades[0];
  merged.computeVertexNormals();
  return merged;
}

/** Vertex-coloured, with per-blade wind sway. */
function createGrassMaterial(): THREE.Material {
  const mat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.85,
    metalness: 0,
    side: THREE.DoubleSide,
    vertexColors: true,
  });
  return createVegetationSurfaceMaterial(resolveMaterialBackend().backend, mat, { plantHeight: 1.0, windStrength: 0.07, windSpeed: 1.6 });
}

export default function Grass({ transforms, biome = 'canyonSummer' }: BiomeScopedDecorationProps) {
  const palette = biome === 'slotCanyon' ? 'slotCanyon' : 'default';

  const items = useMemo((): PooledItem[] => {
    if (!transforms) return [];
    return transforms.map((t, i) => {
      const seed = t.position.x * 0.31 + t.position.z * 0.19 + i * 1.17;
      const shade = 0.85 + hash(seed) * 0.3;
      return {
        position: t.position,
        rotation: t.rotation,
        scale: t.scale,
        color: new THREE.Color(0xffffff).multiplyScalar(shade),
      };
    });
  }, [transforms]);

  if (!transforms || transforms.length === 0) return null;

  return (
    <PooledInstances
      spec={GRASS_POOL}
      variant={palette}
      geometry={() => buildGrassGeometry(BASE_COLORS[palette], TIP_COLORS[palette])}
      material={createGrassMaterial}
      items={items}
    />
  );
}
