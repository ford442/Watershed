import { useMemo } from 'react';
import * as THREE from 'three';
import { buildDriftwoodGeometry, createDriftwoodBaseMaterial } from './DebrisAssets';
import {
  createRiverSurfaceMaterial,
  updateRiverSurfaceMaterial,
} from '../../materials/river/createRiverSurfaceMaterial';
import { resolveMaterialBackend } from '../../rendering/materialBackend';
import type { BiomeDecorationProps } from './types';
import { PooledInstances } from '../../rendering/instancing/InstancePools';
import { type PooledItem, type PoolSpec } from '../../rendering/instancing/instancePoolTypes';

const DEFAULT_ROTATION = new THREE.Euler();
const DEFAULT_SCALE = new THREE.Vector3(1, 1, 1);

const createDriftwoodMaterial = (): THREE.Material =>
  createRiverSurfaceMaterial(resolveMaterialBackend().backend, createDriftwoodBaseMaterial(), { enableMoss: false });

/** One pool across every segment (#595 B.1). */
const DRIFTWOOD_POOL: PoolSpec = {
  id: 'driftwood',
  castShadow: true,
  receiveShadow: true,
  frame: (material, state) => updateRiverSurfaceMaterial(material, state.clock.elapsedTime),
};

export default function Driftwood({ transforms }: BiomeDecorationProps) {
  const items = useMemo((): PooledItem[] => {
    if (!transforms) return [];
    return transforms.map((t) => ({
      position: t.position,
      rotation: t.rotation ?? DEFAULT_ROTATION,
      scale: t.scale ?? DEFAULT_SCALE,
    }));
  }, [transforms]);

  if (!transforms || transforms.length === 0) return null;

  return (
    <PooledInstances
      spec={DRIFTWOOD_POOL}
      geometry={buildDriftwoodGeometry}
      material={createDriftwoodMaterial}
      items={items}
    />
  );
}
