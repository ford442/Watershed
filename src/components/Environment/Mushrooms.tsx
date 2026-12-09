import { useMemo } from 'react';
import * as THREE from 'three';
import type { BiomeScopedDecorationProps } from './types';
import { PooledInstances } from '../../rendering/instancing/InstancePools';
import { type PooledItem, type PoolSpec } from '../../rendering/instancing/instancePoolTypes';
import { sinHash } from '../../math/hash';

const PALETTES: Record<string, string[]> = {
  summer: ['#ff4444', '#ff6600', '#ffaa00', '#ffffff'],
  autumn: ['#8b4513', '#d2691e', '#daa520', '#cd853f'],
  canyonSummer: ['#ff4444', '#ff6600', '#ffaa00', '#ffffff'],
  canyonAutumn: ['#8b4513', '#d2691e', '#daa520', '#cd853f'],
};

const CAP_TYPES = ['button', 'table', 'young'] as const;
type CapType = typeof CAP_TYPES[number];

const DEFAULT_ROTATION = new THREE.Euler();
const DEFAULT_SCALE = new THREE.Vector3(1, 1, 1);

const hash = (n: number): number => sinHash(n * 5.371);

function resolvePalette(biome: string): string[] {
  if (PALETTES[biome]) return PALETTES[biome];
  return biome.includes('autumn') ? PALETTES['autumn'] : PALETTES['summer'];
}

/** Geometry per cap type, plus the gill disc every type shares. */
function buildCap(capType: CapType): THREE.BufferGeometry {
  let geo: THREE.BufferGeometry;
  if (capType === 'button') {
    geo = new THREE.SphereGeometry(0.25, 8, 8, 0, Math.PI * 2, 0, Math.PI / 2);
    geo.scale(1, 0.5, 1);
    geo.translate(0, 0.3, 0);
  } else if (capType === 'table') {
    geo = new THREE.SphereGeometry(0.34, 9, 8, 0, Math.PI * 2, 0, Math.PI / 2.6);
    geo.scale(1, 0.32, 1);
    geo.translate(0, 0.22, 0);
  } else {
    geo = new THREE.ConeGeometry(0.16, 0.32, 7);
    geo.translate(0, 0.42, 0);
  }
  geo.computeVertexNormals();
  return geo;
}

function buildStem(capType: CapType): THREE.BufferGeometry {
  const geo =
    capType === 'button'
      ? new THREE.CylinderGeometry(0.04, 0.06, 0.35, 5).translate(0, 0.175, 0)
      : capType === 'table'
        ? new THREE.CylinderGeometry(0.05, 0.07, 0.24, 5).translate(0, 0.12, 0)
        : new THREE.CylinderGeometry(0.035, 0.045, 0.42, 5).translate(0, 0.21, 0);
  geo.computeVertexNormals();
  return geo;
}

function buildGill(): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(0.21, 0.24, 0.015, 9);
  geo.computeVertexNormals();
  return geo;
}

const createCapMaterial = () => new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.7, metalness: 0 });
const createStemMaterial = () => new THREE.MeshStandardMaterial({ color: '#e8e8d8', roughness: 0.9, metalness: 0 });
const createGillMaterial = () => new THREE.MeshStandardMaterial({ color: '#3a2a28', roughness: 0.95, metalness: 0 });

/** One pool per part (× cap type for stem and cap) across every segment (#595 B.1). */
const STEM_POOL: PoolSpec = { id: 'mushroom-stem', castShadow: true, receiveShadow: true };
const GILL_POOL: PoolSpec = { id: 'mushroom-gill', receiveShadow: true };
const CAP_POOL: PoolSpec = { id: 'mushroom-cap', castShadow: true, receiveShadow: true, colors: true };

interface MushroomLayers {
  stems: PooledItem[];
  gills: PooledItem[];
  caps: PooledItem[];
}

export default function Mushrooms({ transforms, biome = 'canyonSummer' }: BiomeScopedDecorationProps) {
  const layersByCap = useMemo(() => {
    const grouped: Record<CapType, MushroomLayers> = {
      button: { stems: [], gills: [], caps: [] },
      table: { stems: [], gills: [], caps: [] },
      young: { stems: [], gills: [], caps: [] },
    };
    if (!transforms) return grouped;

    const palette = resolvePalette(biome);

    transforms.forEach((t, i) => {
      const seed = t.position.x * 0.41 + t.position.z * 0.37 + i * 1.91;
      const capType = CAP_TYPES[Math.floor(hash(seed) * CAP_TYPES.length)] ?? 'button';

      const colorHex = palette[Math.floor(hash(seed + 3.3) * palette.length)] ?? palette[0];
      const color = new THREE.Color(colorHex);
      const shade = 0.9 + hash(seed + 1.7) * 0.2;
      color.multiplyScalar(shade);

      const capScaleY = capType === 'table' ? 0.22 : capType === 'young' ? 0.26 : 0.3;
      const gillPosition = t.position.clone();
      gillPosition.y += capScaleY * (t.scale?.y ?? 1);

      const rotation = t.rotation ?? DEFAULT_ROTATION;
      const scale = t.scale ?? DEFAULT_SCALE;
      const layers = grouped[capType];
      layers.stems.push({ position: t.position, rotation, scale });
      layers.gills.push({ position: gillPosition, rotation, scale });
      layers.caps.push({ position: t.position, rotation, scale, color });
    });

    return grouped;
  }, [transforms, biome]);

  if (!transforms || transforms.length === 0) return null;

  return (
    <>
      {CAP_TYPES.map((capType) => {
        const layers = layersByCap[capType];
        if (!layers.caps.length) return null;
        return (
          <group key={capType}>
            <PooledInstances
              spec={STEM_POOL}
              variant={capType}
              geometry={() => buildStem(capType)}
              material={createStemMaterial}
              items={layers.stems}
            />
            <PooledInstances spec={GILL_POOL} geometry={buildGill} material={createGillMaterial} items={layers.gills} />
            <PooledInstances
              spec={CAP_POOL}
              variant={capType}
              geometry={() => buildCap(capType)}
              material={createCapMaterial}
              items={layers.caps}
            />
          </group>
        );
      })}
    </>
  );
}
