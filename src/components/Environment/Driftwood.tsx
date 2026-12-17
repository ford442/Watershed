import { useMemo } from 'react';
import * as THREE from 'three';
import { buildDriftwoodGeometry, createDriftwoodBaseMaterial } from './DebrisAssets';
import {
  createRiverSurfaceMaterial,
  updateRiverSurfaceMaterial,
} from '../../materials/river/createRiverSurfaceMaterial';
import type { BiomeDecorationProps } from './types';
import { PooledInstances } from '../../rendering/instancing/InstancePools';
import { type PooledItem, type PoolSpec } from '../../rendering/instancing/instancePoolTypes';
import { pooledPackUpgrade } from '../../assets/biomePacks';
import { normalizeBiomeId } from '../../configs/biomes';

const DEFAULT_ROTATION = new THREE.Euler();
const DEFAULT_SCALE = new THREE.Vector3(1, 1, 1);

const createDriftwoodMaterial = (): THREE.Material =>
  createRiverSurfaceMaterial(createDriftwoodBaseMaterial(), { enableMoss: false });

/** One pool across every segment (#595 B.1). */
const DRIFTWOOD_POOL: PoolSpec = {
  id: 'driftwood',
  castShadow: true,
  receiveShadow: true,
  frame: (material, state) => updateRiverSurfaceMaterial(material, state.clock.elapsedTime),
};

export default function Driftwood({ transforms, biome }: BiomeDecorationProps) {
  // #597 D.1: the biome pack's log (lumber, delta) replaces the primitive once it lands.
  const upgrade = biome ? pooledPackUpgrade('driftwood', normalizeBiomeId(biome)) : null;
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
      upgrade={upgrade}
    />
  );
}
