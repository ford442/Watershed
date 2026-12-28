/**
 * Rock.tsx — a segment's scatter rocks: scenery, no colliders. Solid rocks and the breakable
 * columns are the physics plan's (physics/levelWorld), drawn by LevelBodies.
 */
import React, { useMemo } from 'react';
import * as THREE from 'three';
import { SCATTER_VARIANTS_BY_TYPE, createRockVariantMaterial } from './rockVariants';
import { ROCK_GEOMETRY_BUILDERS, type RockGeometryKey } from './rockGeometry';
import { PooledInstances } from '../../rendering/instancing/InstancePools';
import { type PooledItem, type PoolSpec } from '../../rendering/instancing/instancePoolTypes';
import { pooledPackUpgrade } from '../../assets/biomePacks';
import type { BiomeId } from '../../configs/biomes';

export interface RockTransform {
  key?: string;
  position: THREE.Vector3;
  rotation: THREE.Euler;
  scale: THREE.Vector3;
  rockType?: string;
  color?: string;
}

export interface RockProps {
  scatterTransforms?: RockTransform[];
  material?: THREE.MeshStandardMaterial;
  castShadow?: boolean;
  /** The segment's biome: its pack's rock replaces the scatter primitives once loaded (#597 D.1). */
  biome?: BiomeId;
}

/**
 * Scatter rocks (no colliders) through the treadmill-wide pools (#595 B.1):
 * one pool per variant × rock material × shadow casting, for every segment.
 * TrackSegmentMeshes casts rock shadows by LOD quality, so that is two specs.
 */
const SCATTER_POOL: PoolSpec = { id: 'rock-scatter', castShadow: true, receiveShadow: true, colors: true };
const SCATTER_POOL_NO_SHADOW: PoolSpec = { id: 'rock-scatter-noshadow', receiveShadow: true, colors: true };

export default function Rock({ scatterTransforms = [], material, castShadow = true, biome }: RockProps) {
  const scatterUpgrade = biome ? pooledPackUpgrade('rock-scatter', biome) : null;

  const scatterGroups = useMemo(() => {
    const grouped: Record<string, RockTransform[]> = { boulder: [], slab: [], column: [] };
    scatterTransforms.forEach((t, i) => {
      const rockType = grouped[t.rockType ?? ''] ? (t.rockType as string) : 'boulder';
      grouped[rockType].push({ key: `scatter-${rockType}-${i}`, ...t });
    });

    const byVariant: Record<string, PooledItem[]> = {};
    Object.entries(grouped).forEach(([rockType, instances]) => {
      const variants =
        SCATTER_VARIANTS_BY_TYPE[rockType as keyof typeof SCATTER_VARIANTS_BY_TYPE] ??
        SCATTER_VARIANTS_BY_TYPE.boulder;
      instances.forEach((instance, i) => {
        const variant = variants[i % variants.length];
        if (!byVariant[variant]) byVariant[variant] = [];
        byVariant[variant].push({
          position: instance.position,
          rotation: instance.rotation,
          scale: instance.scale,
          color: instance.color ? new THREE.Color(instance.color) : null,
        });
      });
    });
    return byVariant;
  }, [scatterTransforms]);

  if (scatterTransforms.length === 0) return null;

  return (
    <group>
      {Object.entries(scatterGroups).map(([variant, items]) => {
        if (!items.length) return null;
        return (
          <PooledInstances
            key={`scatter-${variant}`}
            spec={castShadow ? SCATTER_POOL : SCATTER_POOL_NO_SHADOW}
            variant={`${variant}:${material?.uuid ?? 'default'}`}
            geometry={ROCK_GEOMETRY_BUILDERS[variant as RockGeometryKey]}
            material={() => createRockVariantMaterial(variant, material)}
            items={items}
            upgrade={scatterUpgrade}
          />
        );
      })}
    </group>
  );
}
