import { useMemo } from 'react';
import * as THREE from 'three';
import { createRockSurfaceMaterial } from '../../materials/foliage/createFoliageSurfaceMaterial';
import { resolveMaterialBackend } from '../../rendering/materialBackend';
import type { PebblesProps } from './types';
import { PooledInstances } from '../../rendering/instancing/InstancePools';
import { type PooledItem, type PoolSpec } from '../../rendering/instancing/instancePoolTypes';

type PebbleShape = 'round' | 'flat' | 'angular';

const PEBBLE_GEOMETRIES: Record<PebbleShape, () => THREE.BufferGeometry> = {
  round: () => new THREE.IcosahedronGeometry(0.2, 1),
  flat: () => {
    const geo = new THREE.IcosahedronGeometry(0.22, 1);
    geo.scale(1.3, 0.55, 1.1);
    geo.computeVertexNormals();
    return geo;
  },
  angular: () => new THREE.OctahedronGeometry(0.2, 0),
};

const SHAPE_KEYS: PebbleShape[] = ['round', 'flat', 'angular'];
const DEFAULT_ROTATION = new THREE.Euler();
const DEFAULT_SCALE = new THREE.Vector3(1, 1, 1);

/** A clone of the segment's rock material (or the grey default) with the rock surface shader. */
function createPebbleMaterial(source: THREE.Material | undefined): THREE.Material {
  const base = source
    ? source.clone()
    : new THREE.MeshStandardMaterial({ color: '#666660', roughness: 0.85, metalness: 0.0 });
  return createRockSurfaceMaterial(resolveMaterialBackend().backend, base, {
    mossStrength: 0.45,
    streakStrength: 0.25,
    bandStrength: 0.0,
    dustStrength: 0.3,
    rimStrength: 0.1,
    wetnessRange: 1.2,
  });
}

/**
 * One pool per shape across every segment (#595 B.1); the variant also carries
 * the source material, which the treadmill shares between its segments.
 */
const PEBBLE_POOL: PoolSpec = { id: 'pebble', castShadow: true, receiveShadow: true };

export default function Pebbles({ transforms, material }: PebblesProps) {
  const grouped = useMemo(() => {
    const byShape: Record<PebbleShape, PooledItem[]> = { round: [], flat: [], angular: [] };
    if (!transforms) return byShape;

    transforms.forEach((t, i) => {
      const shape = SHAPE_KEYS[i % SHAPE_KEYS.length];
      const isHero = i % 17 === 0;
      const heroScale = isHero ? 2.4 : 1;
      const baseScale = t.scale ?? DEFAULT_SCALE;
      const scale = baseScale.clone().multiplyScalar(heroScale);

      byShape[shape].push({
        position: t.position,
        rotation: t.rotation ?? DEFAULT_ROTATION,
        scale,
      });
    });

    return byShape;
  }, [transforms]);

  if (!transforms || transforms.length === 0) return null;

  const materialKey = material?.uuid ?? 'default';

  return (
    <>
      {SHAPE_KEYS.map((shape) =>
        grouped[shape].length ? (
          <PooledInstances
            key={shape}
            spec={PEBBLE_POOL}
            variant={`${shape}:${materialKey}`}
            geometry={PEBBLE_GEOMETRIES[shape]}
            material={() => createPebbleMaterial(material)}
            items={grouped[shape]}
          />
        ) : null,
      )}
    </>
  );
}
