import { useMemo } from 'react';
import * as THREE from 'three';
import type { BiomeDecorationProps, BiomeDecorationTransform } from './types';
import { PooledInstances } from '../../rendering/instancing/InstancePools';
import { type PooledItem, type PoolSpec } from '../../rendering/instancing/instancePoolTypes';

const DEFAULT_ROTATION = new THREE.Euler();
const DEFAULT_SCALE = new THREE.Vector3(1, 1, 1);

/**
 * Every segment's rapids chunks in one pool (#595 B.1). Transparent on the
 * water surface: render order 0.5 like the rock foam, after the water (0)
 * whatever the whole treadmill's bounds sort against.
 */
const RAPIDS_POOL: PoolSpec = { id: 'rapids', renderOrder: 0.5 };

const buildGeometry = () => new THREE.IcosahedronGeometry(0.3, 0);

// The material does not read flowSpeed, so one pool serves every flow.
const buildMaterial = () =>
  new THREE.MeshStandardMaterial({
    color: '#e8f4f8',
    roughness: 0.4,
    metalness: 0,
    transparent: true,
    opacity: 0.85,
  });

export default function Rapids({ transforms }: BiomeDecorationProps) {
  const items = useMemo<PooledItem[]>(
    () =>
      (transforms ?? []).map((t: BiomeDecorationTransform) => ({
        position: t.position,
        rotation: t.rotation ?? DEFAULT_ROTATION,
        scale: t.scale ?? DEFAULT_SCALE,
      })),
    [transforms],
  );

  if (items.length === 0) return null;

  return <PooledInstances spec={RAPIDS_POOL} geometry={buildGeometry} material={buildMaterial} items={items} />;
}
