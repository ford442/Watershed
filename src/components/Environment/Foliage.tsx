import { useMemo } from 'react';
import * as THREE from 'three';
import type { RootState } from '@react-three/fiber';
import type { BiomeDecorationTransform, FoliageProps } from './types';
import { createVegetationSurfaceMaterial, updateVegetationSurfaceMaterial } from '../../materials/foliage/createFoliageSurfaceMaterial';
import { resolveMaterialBackend } from '../../rendering/materialBackend';
import { PooledInstances } from '../../rendering/instancing/InstancePools';
import { type PooledItem, type PoolSpec } from '../../rendering/instancing/instancePoolTypes';
import { createRng } from '../../math/random';

type PaletteSeason = 'summer' | 'autumn';

interface ColorPalette {
  tree: string[];
  bush: string[];
  grass: string[];
}

interface FoliageInstance extends PooledItem {
  position: THREE.Vector3;
  rotation: THREE.Euler;
  scale: THREE.Vector3;
  color: THREE.Color;
}

interface FoliageData {
  bushes: FoliageInstance[];
  grass: FoliageInstance[];
  plants: FoliageInstance[];
}

const COLOR_PALETTES: Record<PaletteSeason, ColorPalette> = {
  summer: {
    tree: ['#2a4f2a', '#3a6f3a', '#2d5c2d', '#3d7a3d', '#1e401e'],
    bush: ['#3a5f3a', '#4a7f4a', '#4d8c4d', '#5a9d5a', '#3d6b3d'],
    grass: ['#4a6f3a', '#5a8f4a', '#6a9f5a', '#5c8f3d', '#4d7a3d'],
  },
  autumn: {
    tree: ['#8b4513', '#a0522d', '#cd853f', '#d2691e', '#b8860b'],
    bush: ['#9acd32', '#6b8e23', '#556b2f', '#8fbc8f', '#808000'],
    grass: ['#bdb76b', '#9acd32', '#808000', '#6b8e23', '#556b2f'],
  },
};

const DEFAULT_ROTATION = new THREE.Euler();
const DEFAULT_SCALE = new THREE.Vector3(1, 1, 1);

function resolvePaletteSeason(biome: string): PaletteSeason {
  return biome.includes('autumn') ? 'autumn' : 'summer';
}

/** Low poly bush: an icosahedron sitting on the ground, y from −0.4 to 1.2. */
function buildBushGeometry(): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1, 0);
  geo.scale(1, 0.8, 1);
  geo.translate(0, 0.4, 0); // Sit on ground
  geo.computeVertexNormals();
  return geo;
}

/** Grass blade: a plane tapered to be wider at the bottom, pivot at its base (y 0–1). */
function buildGrassGeometry(): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(1, 1, 1, 3);
  const positions = geo.attributes['position'];
  for (let i = 0; i < positions.count; i++) {
    const y = positions.getY(i);
    const x = positions.getX(i);
    // Taper width based on height (-0.5 to 0.5)
    const taperFactor = 0.3 + 0.7 * ((y + 0.5) / 1.0); // 0.3 at bottom, 1.0 at top
    positions.setX(i, x * taperFactor);
  }
  geo.translate(0, 0.5, 0); // Pivot at bottom
  geo.computeVertexNormals();
  return geo;
}

/** Low poly fern-like ground plant: an open cone, y 0–0.4. */
function buildPlantGeometry(): THREE.BufferGeometry {
  const geo = new THREE.ConeGeometry(1, 1, 5, 1, true);
  geo.scale(1, 0.4, 1);
  geo.translate(0, 0.2, 0);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Per-instance wind instead of the old whole-mesh rotation (which swung every
 * instance about the segment origin, metres far from it). Strength is the tip
 * displacement in geometry units, so strength / plantHeight ≈ the old angle.
 */
function createBushMaterial(): THREE.Material {
  const mat = new THREE.MeshStandardMaterial({
    color: '#ffffff', // White base for instance coloring
    roughness: 0.9,
    metalness: 0,
  });
  return createVegetationSurfaceMaterial(resolveMaterialBackend().backend, mat, { plantHeight: 1.2, windStrength: 0.024, windSpeed: 1.2 });
}

function createGrassMaterial(): THREE.Material {
  const mat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.95,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  return createVegetationSurfaceMaterial(resolveMaterialBackend().backend, mat, { plantHeight: 1.0, windStrength: 0.05, windSpeed: 2.5 });
}

function createPlantMaterial(): THREE.Material {
  const mat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.9,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  return createVegetationSurfaceMaterial(resolveMaterialBackend().backend, mat, { plantHeight: 0.4, windStrength: 0.012, windSpeed: 1.5 });
}

const updateWind = (material: THREE.Material, state: RootState) =>
  updateVegetationSurfaceMaterial(material, state.clock.elapsedTime);

/** One pool per foliage layer across every segment (#595 B.1); colours per instance. */
const BUSH_POOL: PoolSpec = { id: 'foliage-bush', castShadow: true, receiveShadow: true, colors: true, frame: updateWind };
const GRASS_POOL: PoolSpec = { id: 'foliage-grass', receiveShadow: true, colors: true, frame: updateWind };
const PLANT_POOL: PoolSpec = { id: 'foliage-plant', receiveShadow: true, colors: true, frame: updateWind };

export default function Foliage({ transforms, biome = 'canyonSummer', density = 1.0 }: FoliageProps) {
  const palette = COLOR_PALETTES[resolvePaletteSeason(biome)];

  // Generate foliage data with variety
  const foliageData = useMemo((): FoliageData => {
    if (!transforms || transforms.length === 0) {
      return { bushes: [], grass: [], plants: [] };
    }

    const bushes: FoliageInstance[] = [];
    const grass: FoliageInstance[] = [];
    const plants: FoliageInstance[] = [];

    transforms.forEach((t: BiomeDecorationTransform, i: number) => {
      const baseScale = (t.scale ?? DEFAULT_SCALE).x;
      const baseRotation = t.rotation ?? DEFAULT_ROTATION;
      // Per-instance stream: instance i looks the same on every mount (it used to
      // mix an unseeded random draw into the seed, so a remount reshuffled the shrubs).
      const rand = createRng(i);

      // Determine type based on random chance
      const typeRoll = rand();
      
      if (typeRoll > 0.6) {
        // Bush - rounded shrub
        const bushColors = palette.bush;
        const colorHex = bushColors[Math.floor(rand() * bushColors.length)];
        const color = new THREE.Color(colorHex);
        
        // Add brightness variation
        const shade = 0.85 + rand() * 0.3;
        color.multiplyScalar(shade);

        const scale = baseScale * (0.8 + rand() * 0.6) * density;
        
        bushes.push({
          position: t.position,
          rotation: baseRotation,
          scale: new THREE.Vector3(scale, scale * (0.7 + rand() * 0.4), scale),
          color
        });
      } else if (typeRoll > 0.25) {
        // Grass blades cluster
        const grassColors = palette.grass;
        const colorHex = grassColors[Math.floor(rand() * grassColors.length)];
        const color = new THREE.Color(colorHex);
        
        const shade = 0.9 + rand() * 0.2;
        color.multiplyScalar(shade);

        // Each transform spawns a cluster of 3-6 grass blades
        const clusterSize = 3 + Math.floor(rand() * 4);
        for (let g = 0; g < clusterSize; g++) {
          const spread = 0.8;
          const offsetX = (rand() - 0.5) * spread;
          const offsetZ = (rand() - 0.5) * spread;
          
          const pos = t.position.clone();
          pos.x += offsetX;
          pos.z += offsetZ;

          const heightScale = baseScale * (0.5 + rand() * 0.8) * density;
          const widthScale = baseScale * (0.15 + rand() * 0.1) * density;

          grass.push({
            position: pos,
            rotation: new THREE.Euler(
              (rand() - 0.5) * 0.3,
              baseRotation.y + (rand() - 0.5) * 0.5,
              (rand() - 0.5) * 0.3
            ),
            scale: new THREE.Vector3(widthScale, heightScale, widthScale),
            color
          });
        }
      } else {
        // Small ground plants/ferns
        const plantColors = palette.grass;
        const colorHex = plantColors[Math.floor(rand() * plantColors.length)];
        const color = new THREE.Color(colorHex);
        
        const shade = 0.85 + rand() * 0.25;
        color.multiplyScalar(shade);

        const scale = baseScale * (0.6 + rand() * 0.5) * density;
        
        plants.push({
          position: t.position,
          rotation: new THREE.Euler(0, baseRotation.y + rand() * Math.PI, 0),
          scale: new THREE.Vector3(scale, scale * 0.5, scale),
          color
        });
      }
    });

    return { bushes, grass, plants };
  }, [transforms, palette, density]);

  if (!transforms || transforms.length === 0) return null;

  return (
    <group>
      {/* Bushes - Rounded shrubs */}
      <PooledInstances spec={BUSH_POOL} geometry={buildBushGeometry} material={createBushMaterial} items={foliageData.bushes} />

      {/* Grass blades */}
      <PooledInstances spec={GRASS_POOL} geometry={buildGrassGeometry} material={createGrassMaterial} items={foliageData.grass} />

      {/* Ground plants */}
      <PooledInstances spec={PLANT_POOL} geometry={buildPlantGeometry} material={createPlantMaterial} items={foliageData.plants} />
    </group>
  );
}
