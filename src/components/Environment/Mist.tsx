import { useMemo, type RefObject } from 'react';
import * as THREE from 'three';
import { getSkyClock } from '../../systems/sky/skyClock';
import type { MistPlacement, MistProps } from './types';
import { resolveMaterialBackend } from '../../rendering/materialBackend';
import { createMistMaterial } from '../../materials/vfx/createVfxMaterials';
import { materialUniformBag } from '../../materials/dual/materialUniformBag';
import { PooledInstances } from '../../rendering/instancing/InstancePools';
import { type PooledItem, type PoolSpec } from '../../rendering/instancing/instancePoolTypes';
import { useGameStore } from '../../systems/GameState';

/** What a mist pool reads per frame, captured from the layer that built it (the same for every segment). */
interface MistSources {
  readonly flowSpeed: number;
  readonly isSlotCanyon: boolean;
  readonly playerVelocityRef?: RefObject<number>;
}
const mistSources = new WeakMap<THREE.Material, MistSources>();

function createPoolMaterial(sources: MistSources): THREE.Material {
  const material = createMistMaterial(resolveMaterialBackend().backend, {
    colorBase: new THREE.Color('#d8eaf0'),
    flowSpeed: sources.flowSpeed,
    isSlotCanyon: sources.isSlotCanyon,
  });
  mistSources.set(material, sources);
  return material;
}

/**
 * One mist pool per (flow speed, slot canyon) across every segment (#595 B.1).
 * The billboard's size and kind ride per instance (`instanceScale`, `mistType`)
 * beside the matrix, which carries only the position. Transparent with no
 * depth write: after the water (render order 1), since a pool sorts by the whole
 * treadmill's bounds rather than its segment's.
 */
const MIST_POOL: PoolSpec = {
  id: 'mist',
  renderOrder: 1,
  attributes: { instanceScale: 3, mistType: 1 },
  frame: (material, state) => {
    const sources = mistSources.get(material);
    const u = materialUniformBag(material);
    if (!sources || !u) return;
    u['time'].value = state.clock.elapsedTime;
    u['flowSpeed'].value = sources.flowSpeed;
    u['isSlotCanyon'].value = sources.isSlotCanyon ? 1.0 : 0.0;
    u['playerVelocity'].value = sources.playerVelocityRef?.current ?? 0;
    if (u['playerPos']?.value instanceof THREE.Vector3) {
      u['playerPos'].value.copy(state.camera.position);
    }

    const { night: nightFactor, golden: sunsetBlend } = getSkyClock().factors;
    if (u['tintColor']?.value instanceof THREE.Color) {
      if (nightFactor > sunsetBlend) {
        u['tintColor'].value.set('#9fb6e8');
        u['tintStrength'].value = nightFactor * 0.45;
      } else {
        u['tintColor'].value.set('#ffcf9e');
        u['tintStrength'].value = sunsetBlend * 0.5;
      }
    }

    const weatherType = useGameStore.getState().weather.type;
    u['stormBlend'].value = weatherType === 'storm' ? 1 : weatherType === 'overcast' ? 0.4 : 0;
  },
};

/**
 * The shader grows each billboard about its instance's position: up to 0.5 ×
 * 4 × 3.2 m wide and 0.5 × 7 × 2.8 m tall, times the speed stretch (≤ 2.8),
 * plus drift. Bounds that cover the largest, so the pool's block cull never
 * drops a sprite that reaches into view (the matrix must stay a pure
 * translation: both backends read the position from it).
 */
const MIST_BOUNDS_RADIUS = 30;

const buildGeometry = () => {
  const geometry = new THREE.PlaneGeometry(1, 1);
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), MIST_BOUNDS_RADIUS);
  return geometry;
};

export default function Mist({
  transforms,
  flowSpeed = 1.0,
  playerVelocityRef,
  isSlotCanyon = false,
}: MistProps) {
  const items = useMemo<PooledItem[]>(
    () =>
      (transforms ?? []).map((t: MistPlacement) => ({
        position: t.position,
        attributes: {
          instanceScale: [t.scale?.x ?? 1, t.scale?.y ?? 1, t.scale?.z ?? 1],
          mistType: t.type === 'column' ? 1 : 0,
        },
      })),
    [transforms],
  );

  if (items.length === 0) return null;

  return (
    <PooledInstances
      spec={MIST_POOL}
      variant={`${flowSpeed}|${isSlotCanyon}`}
      geometry={buildGeometry}
      material={() => createPoolMaterial({ flowSpeed, isSlotCanyon, playerVelocityRef })}
      items={items}
    />
  );
}
