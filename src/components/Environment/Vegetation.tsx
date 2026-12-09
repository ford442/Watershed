import { useMemo } from 'react';
import * as THREE from 'three';
import { buildTreeGeometry, TREE_SPECIES_LOOK, type TreeSpecies } from './TreeAssets';
import { createTreeSurfaceMaterial, updateTreeSurfaceMaterial } from '../../materials/foliage/createFoliageSurfaceMaterial';
import { resolveMaterialBackend } from '../../rendering/materialBackend';
import { WATER_LEVEL } from '../../constants/game';
import { isAutumnLike } from '../../configs/biomes';
import type { TreePlacement, VegetationProps } from './types';
import { PooledInstances } from '../../rendering/instancing/InstancePools';
import { type PooledItem, type PoolSpec } from '../../rendering/instancing/instancePoolTypes';

type PaletteSeason = 'summer' | 'autumn';

const SSS_TINTS: Record<PaletteSeason, string> = {
  summer: '#dff0a8',
  autumn: '#ffd27a',
};

const PALETTES: Record<PaletteSeason, string[]> = {
  summer: ['#2d4c1e', '#228b22', '#556b2f', '#1e3312'],
  autumn: ['#d35400', '#e67e22', '#f1c40f', '#c0392b', '#8e44ad', '#dbc632'],
};

const RIM_PALETTES: Record<PaletteSeason | 'slotCanyon', string[]> = {
  summer: ['#1c2518', '#1f2b1b', '#233321'],
  autumn: ['#2a1e17', '#33261e', '#3d3027'],
  slotCanyon: ['#1a1714', '#211d19', '#27221e'],
};

/** Draw order of the species layers, as the old per-segment meshes had it. */
const SPECIES_ORDER: readonly TreeSpecies[] = ['conifer', 'broadleaf', 'birch', 'snag'];

const DEFAULT_ROTATION = new THREE.Euler();
const DEFAULT_SCALE = new THREE.Vector3(1, 1, 1);

function resolvePaletteSeason(biome: string): PaletteSeason {
  return biome.includes('autumn') ? 'autumn' : 'summer';
}

function resolveSpecies(species: string | undefined): TreeSpecies {
  if (species === 'broadleaf' || species === 'birch' || species === 'snag') return species;
  return 'conifer';
}

/** Wind / subsurface tree material for one species and season; the rim / floor palette rides per instance. */
function createTreeMaterial(species: TreeSpecies, season: PaletteSeason): THREE.Material {
  const look = TREE_SPECIES_LOOK[species];
  const material = new THREE.MeshStandardMaterial({
    color: look.baseTint,
    roughness: species === 'snag' ? 0.96 : 0.86,
    metalness: 0,
    vertexColors: true,
  });
  return createTreeSurfaceMaterial(resolveMaterialBackend().backend, material, {
    windStrength: look.swayAmount * 1.6,
    windSpeed: 1.35,
    sssColor: SSS_TINTS[season],
    sssStrength: species === 'snag' ? 0 : 0.35,
    waterLevel: WATER_LEVEL,
    rustleRadius: 6.0,
    rustleStrength: 2.5,
  });
}

/** One pool per species × season across every segment, floor and rim alike (#595 B.1). */
const TREE_POOL: PoolSpec = {
  id: 'tree',
  castShadow: true,
  receiveShadow: true,
  colors: true,
  frame: (material, state) => updateTreeSurfaceMaterial(material, state.clock.elapsedTime, state.camera.position),
};

/** Stable stand-in for absent transforms, so the instance memo is not rebuilt every render. */
const NO_TRANSFORMS: TreePlacement[] = [];

export default function Vegetation({ transforms, biome = 'canyonSummer', isRim = false }: VegetationProps) {
  const safeTransforms = Array.isArray(transforms) ? transforms : NO_TRANSFORMS;
  const season = resolvePaletteSeason(biome);

  const itemsBySpecies = useMemo(() => {
    const palette = isRim
      ? (biome === 'slotCanyon' ? RIM_PALETTES.slotCanyon : RIM_PALETTES[season])
      : PALETTES[season];

    const grouped: Record<TreeSpecies, PooledItem[]> = {
      conifer: [],
      broadleaf: [],
      birch: [],
      snag: [],
    };

    safeTransforms.forEach((t: TreePlacement, i: number) => {
      const colorHex = palette[i % palette.length] ?? palette[0];
      const color = new THREE.Color(colorHex);
      const shadeSeed = (t.speciesIndex ?? i) * 31 + i * 17;
      const shade = 0.82 + (shadeSeed % 19) / 100;
      const species = resolveSpecies(t.species);

      if (species === 'snag') {
        color.lerp(new THREE.Color('#8c7866'), 0.65);
      } else if (species === 'birch') {
        color.lerp(new THREE.Color('#eef3dd'), 0.55);
      } else if (species === 'broadleaf') {
        color.lerp(new THREE.Color('#ffd0a2'), isAutumnLike(biome) ? 0.35 : 0.15);
      }

      color.multiplyScalar(shade);

      grouped[species].push({
        position: t.position,
        rotation: t.rotation ?? DEFAULT_ROTATION,
        scale: t.scale ?? DEFAULT_SCALE,
        color,
      });
    });

    return grouped;
  }, [safeTransforms, biome, season, isRim]);

  if (safeTransforms.length === 0) return null;

  return (
    <group>
      {SPECIES_ORDER.map((species) =>
        itemsBySpecies[species].length ? (
          <PooledInstances
            key={species}
            spec={TREE_POOL}
            variant={`${species}:${season}`}
            geometry={() => buildTreeGeometry(species)}
            material={() => createTreeMaterial(species, season)}
            items={itemsBySpecies[species]}
          />
        ) : null,
      )}
    </group>
  );
}
