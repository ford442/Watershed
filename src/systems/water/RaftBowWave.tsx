/**
 * RaftBowWave — the raft's bow-wave plane (SplashSystem split). The mesh is
 * deformed on the CPU by SplashSystem's `updateBowWave` and by its shader.
 */

import React, { useMemo } from 'react';
import * as THREE from 'three';
import { resolveMaterialBackend } from '../../rendering/materialBackend';
import { createSplashBowWaveMaterial } from '../../materials/vfx/createVfxMaterials';

/** Raft bow-wave plane with CPU + shader deformation. */
export function RaftBowWave({
  meshRef,
  waterLevel,
}: {
  meshRef: React.MutableRefObject<THREE.Mesh | null>;
  waterLevel: number;
}) {
  const geometry = useMemo(() => {
    const geo = new THREE.PlaneGeometry(3, 4, 16, 16);
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, 0, -2);
    return geo;
  }, []);

  const material = useMemo(
    () => createSplashBowWaveMaterial(resolveMaterialBackend().backend),
    [],
  );

  return (
    <mesh
      ref={meshRef}
      geometry={geometry}
      material={material}
      position={[0, waterLevel, 0]}
      visible={false}
    />
  );
}
