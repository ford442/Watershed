/**
 * LevelFragments — the pieces of shattered pillars, and the sound of a trestle board going (#657 C).
 * The bodies are `LevelPhysicsWorld`'s; this draws their poses.
 */
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { usePhysics } from '../physics/PhysicsStage';
import { MAX_LIVE_PILLAR_FRAGMENTS } from '../physics/levelWorld/pillarBreak';
import { getAudioManager } from '../systems/audio/AudioSystem';
import { gameEvents } from '../systems/events/GameEvents';

const _position = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _matrix = new THREE.Matrix4();

function fragmentGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.IcosahedronGeometry(1, 1);
  const position = geometry.getAttribute('position');
  for (let i = 0; i < position.count; i += 1) {
    const s = 0.85 + (Math.sin(i * 2.1) * 0.5 + 0.5) * 0.3;
    position.setXYZ(i, position.getX(i) * s, position.getY(i) * s, position.getZ(i) * s);
  }
  geometry.computeVertexNormals();
  return geometry;
}

export default function LevelFragments({ castShadow = false }: { castShadow?: boolean }) {
  const { level } = usePhysics();
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const geometry = useMemo(fragmentGeometry, []);
  const material = useMemo(() => new THREE.MeshStandardMaterial({ color: '#8b6f52', roughness: 0.92, metalness: 0.05 }), []);
  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material],
  );

  useEffect(
    () =>
      gameEvents.on('trestleBreak', ({ impactPoint: { x, y, z } }) => {
        getAudioManager()?.playSound('collide_wood', 0.9, 0.9, new THREE.Vector3(x, y, z));
      }),
    [],
  );

  useFrame(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const { fragments } = level;
    mesh.visible = fragments.length > 0;
    if (!mesh.visible) return;
    fragments.forEach(({ body, scale }, i) => {
      const at = body.translation();
      const rotation = body.rotation();
      _position.set(at.x, at.y, at.z);
      _quaternion.set(rotation.x, rotation.y, rotation.z, rotation.w);
      mesh.setMatrixAt(i, _matrix.compose(_position, _quaternion, _scale.set(scale.x, scale.y, scale.z)));
    });
    mesh.count = fragments.length;
    mesh.instanceMatrix.needsUpdate = true;
  });

  return (
    <instancedMesh
      ref={meshRef}
      args={[geometry, material, MAX_LIVE_PILLAR_FRAGMENTS]}
      visible={false}
      frustumCulled={false}
      castShadow={castShadow}
      receiveShadow
    />
  );
}
