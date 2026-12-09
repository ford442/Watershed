import { useMemo } from 'react';
import * as THREE from 'three';
import type { BiomeDecorationProps, PlacementTransform } from './types';
import { PooledInstances } from '../../rendering/instancing/InstancePools';
import { type PooledItem, type PoolSpec } from '../../rendering/instancing/instancePoolTypes';
import { sinHash } from '../../math/hash';

const hash = (n: number): number => sinHash(n * 12.9898);

/** Stable stand-in for absent transforms, so the instance memo is not rebuilt every render. */
const NO_TRANSFORMS: PlacementTransform[] = [];

function buildBarrel(): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(0.18, 0.22, 0.7, 10);
  geo.translate(0, 0.35, 0);
  geo.computeVertexNormals();
  return geo;
}

function buildPad(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(0.22, 10, 8);
  geo.scale(1, 0.35, 0.9);
  geo.computeVertexNormals();
  return geo;
}

function buildSpine(): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(0.015, 0.09, 1, 1);
  geo.translate(0, 0.045, 0);
  return geo;
}

const createBarrelMaterial = () =>
  new THREE.MeshStandardMaterial({ color: '#4a7c59', roughness: 0.9, metalness: 0 });
const createPadMaterial = () =>
  new THREE.MeshStandardMaterial({ color: '#5d8f5a', roughness: 0.86, metalness: 0 });
const createSpineMaterial = () =>
  new THREE.MeshStandardMaterial({ color: '#b5c3a3', roughness: 0.95, metalness: 0, side: THREE.DoubleSide });

/** One pool per part across every segment (#595 B.1). */
const BARREL_POOL: PoolSpec = { id: 'cactus-barrel', castShadow: true, receiveShadow: true };
const PAD_POOL: PoolSpec = { id: 'cactus-pad', castShadow: true, receiveShadow: true };
const SPINE_POOL: PoolSpec = { id: 'cactus-spine', receiveShadow: true };

interface CactusLayers {
  barrels: PooledItem[];
  pads: PooledItem[];
  spines: PooledItem[];
}

export default function Cactus({ transforms }: BiomeDecorationProps) {
  const safeTransforms = Array.isArray(transforms) ? transforms : NO_TRANSFORMS;

  const layers = useMemo((): CactusLayers => {
    const barrels: PooledItem[] = [];
    const pads: PooledItem[] = [];
    const spines: PooledItem[] = [];
    safeTransforms.forEach((transform, index) => {
      const position = transform.position;
      const rotation = transform.rotation ?? new THREE.Euler();
      const scale = transform.scale ?? new THREE.Vector3(1, 1, 1);
      const seed = position.x * 0.33 + position.z * 0.17 + index * 1.91;
      const padOffset = new THREE.Vector3(
        (hash(seed + 0.7) - 0.5) * 0.24,
        0.45 + hash(seed + 1.3) * 0.2,
        (hash(seed + 2.1) - 0.5) * 0.24
      );
      const padScale = new THREE.Vector3(
        0.9 + hash(seed + 2.9) * 0.35,
        0.9 + hash(seed + 3.7) * 0.25,
        0.9 + hash(seed + 4.5) * 0.35
      );
      const spineYaw = hash(seed + 5.3) * Math.PI * 2;

      barrels.push({ position, rotation, scale });
      pads.push({
        position: position.clone().add(padOffset),
        rotation: new THREE.Euler(Math.PI / 2, spineYaw, 0),
        scale: scale.clone().multiply(padScale),
      });
      spines.push({
        position: new THREE.Vector3(position.x, position.y + 0.56 * scale.y, position.z),
        rotation: new THREE.Euler(0, spineYaw, 0),
        scale: scale.clone(),
      });
    });
    return { barrels, pads, spines };
  }, [safeTransforms]);

  if (!layers.barrels.length) return null;

  return (
    <>
      <PooledInstances spec={BARREL_POOL} geometry={buildBarrel} material={createBarrelMaterial} items={layers.barrels} />
      <PooledInstances spec={PAD_POOL} geometry={buildPad} material={createPadMaterial} items={layers.pads} />
      <PooledInstances spec={SPINE_POOL} geometry={buildSpine} material={createSpineMaterial} items={layers.spines} />
    </>
  );
}
