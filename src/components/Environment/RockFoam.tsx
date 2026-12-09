import { useMemo } from 'react';
import * as THREE from 'three';
import type { BiomeDecorationProps } from './types';
import { resolveMaterialBackend } from '../../rendering/materialBackend';
import { createRockFoamMaterial } from '../../materials/vfx/createVfxMaterials';
import { materialUniformBag } from '../../materials/dual/materialUniformBag';
import { PooledInstances } from '../../rendering/instancing/InstancePools';
import { type PooledItem, type PoolSpec } from '../../rendering/instancing/instancePoolTypes';

const DEFAULT_ROTATION = new THREE.Euler();
const DEFAULT_SCALE = new THREE.Vector3(1, 1, 1);

const buildFoamGeometry = () => new THREE.PlaneGeometry(1, 1);

function createFoamMaterial(flowSpeed: number): THREE.Material {
  return createRockFoamMaterial(resolveMaterialBackend().backend, {
    flowSpeed,
    colorBase: new THREE.Color('#d8f0f4'),
  });
}

/**
 * One pool per flow speed across every segment (#595 B.1). Render order 0.5:
 * always after the per-segment water (0), which a pooled mesh would otherwise
 * sort against by the whole treadmill's bounding sphere and lose to the near
 * water; still before the sun shafts and pond mist (1), as before.
 */
const ROCK_FOAM_POOL: PoolSpec = {
  id: 'rock-foam',
  renderOrder: 0.5,
  frame: (material, state) => {
    const u = materialUniformBag(material);
    if (u?.['time']) u['time'].value = state.clock.elapsedTime;
  },
};

export default function RockFoam({ transforms, flowSpeed = 1.0 }: BiomeDecorationProps) {
  const items = useMemo<PooledItem[]>(
    () =>
      (transforms ?? []).map((t) => ({
        position: t.position,
        rotation: t.rotation ?? DEFAULT_ROTATION,
        scale: t.scale ?? DEFAULT_SCALE,
      })),
    [transforms],
  );

  if (!transforms || transforms.length === 0) return null;

  return (
    <PooledInstances
      spec={ROCK_FOAM_POOL}
      variant={String(flowSpeed)}
      geometry={buildFoamGeometry}
      material={() => createFoamMaterial(flowSpeed)}
      items={items}
    />
  );
}
