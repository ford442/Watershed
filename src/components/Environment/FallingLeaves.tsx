import { useMemo } from 'react';
import * as THREE from 'three';
import type { BiomeId } from '../../configs/biomes';
import type { FallingLeavesProps } from './types';
import { PooledInstances } from '../../rendering/instancing/InstancePools';
import { type PooledItem, type PoolSpec } from '../../rendering/instancing/instancePoolTypes';
import { createRng } from '../../math/random';

/** This module's seeded stream (#503 A): draws are reproducible run to run. */
const random = createRng(0x02eb3df2);

const LEAF_PALETTES: Record<string, string[]> = {
  summer: ['#4a6b2f', '#6b8c42', '#3d5229', '#8f9e58'],
  autumn: ['#d35400', '#e67e22', '#f1c40f', '#c0392b', '#a04000'],
  canyonSummer: ['#4a6b2f', '#6b8c42', '#3d5229', '#8f9e58'],
  canyonAutumn: ['#d35400', '#e67e22', '#f1c40f', '#c0392b', '#a04000'],
};

const DEFAULT_SCALE = new THREE.Vector3(1, 1, 1);

/** Leaf colours for a biome — shared with WindLeaves. */
export function resolveLeafPalette(biome: BiomeId | string | undefined): string[] {
  if (biome && LEAF_PALETTES[biome]) return LEAF_PALETTES[biome];
  if (biome && String(biome).includes('autumn')) return LEAF_PALETTES['autumn'];
  return LEAF_PALETTES['summer'];
}

function buildLeafGeometry(): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(0.3, 0.3);
  geo.rotateX(-Math.PI / 2);
  geo.rotateY(Math.PI / 4);
  return geo;
}

// Nothing in it depends on `floating`, so both layers share one material.
const createLeafMaterial = () => new THREE.MeshBasicMaterial({ color: '#ffffff' });

/** One leaf pool across every segment, for both the falling and floating layers (#595 B.1). */
const LEAF_POOL: PoolSpec = { id: 'falling-leaves', castShadow: true, receiveShadow: true, colors: true };

export default function FallingLeaves({
  transforms,
  biome = 'canyonSummer',
}: FallingLeavesProps) {
  const items = useMemo((): PooledItem[] => {
    if (!transforms) return [];
    const palette = resolveLeafPalette(biome);
    return transforms.map((t) => {
      const hex = palette[Math.floor(random() * palette.length)] ?? palette[0];
      const color = new THREE.Color(hex);
      color.offsetHSL(0, 0, (random() - 0.5) * 0.1);
      return {
        position: t.position,
        rotation: new THREE.Euler(0, t.rotation?.y ?? 0, 0),
        scale: t.scale ?? DEFAULT_SCALE,
        color,
      };
    });
  }, [transforms, biome]);

  if (!transforms || transforms.length === 0) return null;

  return <PooledInstances spec={LEAF_POOL} geometry={buildLeafGeometry} material={createLeafMaterial} items={items} />;
}
