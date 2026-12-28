/**
 * kayakVisual.tsx — what a kayak run draws of its own: the hull and paddle (the `core` pack's,
 * primitives until it lands) and the boulders standing in the channel. Presentation only: the
 * colliders are kayakBody.ts's and the sim system's.
 */
import { useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { AssetInstance } from '../../assets/AssetRegistry';
import { useAssetInstance } from '../../assets/useAssetInstance';
import { BOULDER, type KayakBoulder } from './kayakBoulders';
import { KAYAK_PADDLE } from './kayakTuning';
import { kayakRunState } from './kayakState';
import type { KayakSimSystem } from './kayakSimSystem';

const HULL_COLOR = '#d9531e';

/** A pointed hull from two four-sided cones and a deck: what shows before the pack lands. */
export function buildKayakHullPrimitive(): AssetInstance {
  const material = new THREE.MeshStandardMaterial({ color: HULL_COLOR, roughness: 0.55, flatShading: true });
  const object = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const add = (geometry: THREE.BufferGeometry, z: number) => {
    geometries.push(geometry);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.z = z;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    object.add(mesh);
  };
  for (const end of [-1, 1]) {
    const cone = new THREE.ConeGeometry(0.34, 1.15, 4);
    cone.rotateX((end * Math.PI) / 2);
    cone.scale(1, 0.5, 1);
    add(cone, end * 0.77);
  }
  add(new THREE.BoxGeometry(0.46, 0.24, 0.42), 0);
  return {
    object,
    tintMaterial: material,
    dryColor: new THREE.Color(HULL_COLOR),
    source: 'primitive',
    dispose() {
      for (const g of geometries) g.dispose();
      material.dispose();
    },
  };
}

export function buildKayakPaddlePrimitive(): AssetInstance {
  const material = new THREE.MeshStandardMaterial({ color: '#2b2b2b', roughness: 0.6 });
  const object = new THREE.Group();
  const shaft = new THREE.CylinderGeometry(0.025, 0.025, 2, 6);
  shaft.rotateZ(Math.PI / 2);
  const blade = new THREE.BoxGeometry(0.42, 0.2, 0.02);
  object.add(new THREE.Mesh(shaft, material));
  for (const x of [-1.1, 1.1]) {
    const mesh = new THREE.Mesh(blade, material);
    mesh.position.x = x;
    object.add(mesh);
  }
  return {
    object,
    tintMaterial: material,
    dryColor: new THREE.Color('#2b2b2b'),
    source: 'primitive',
    dispose() {
      shaft.dispose();
      blade.dispose();
      material.dispose();
    },
  };
}

/** The paddle dips on the side of the last stroke, and lies level between strokes. */
export function KayakPaddle() {
  const ref = useRef<THREE.Group>(null);
  const paddle = useAssetInstance('kayak.paddle.default', buildKayakPaddlePrimitive, { castShadow: true });
  useFrame(() => {
    const group = ref.current;
    if (!group) return;
    const k = kayakRunState();
    const t = Math.min(1, k.strokeAge / KAYAK_PADDLE.PERIOD);
    const swing = Math.sin(Math.PI * t);
    group.rotation.z = -k.strokeSide * swing * 0.55;
    group.rotation.y = k.strokeSide * (k.strokeReverse ? -1 : 1) * (t - 0.5) * swing * 1.2;
  });
  return (
    <group ref={ref} position={[0, 0.42, -0.15]}>
      <primitive object={paddle.object} />
    </group>
  );
}

/** The run's standing boulders, redrawn when the sim system's set changes. */
export function KayakBoulders({ system }: { system: KayakSimSystem }) {
  const [shown, setShown] = useState<{ version: number; rocks: readonly KayakBoulder[] }>({ version: -1, rocks: [] });
  useFrame(() => {
    const version = system.bouldersVersion();
    if (version !== shown.version) setShown({ version, rocks: system.boulders() });
  });
  return (
    <>
      {shown.rocks.map((r) => (
        <mesh
          key={`${r.x}:${r.z}`}
          position={[r.x, r.sheetY + BOULDER.FREEBOARD - r.radius * 0.75, r.z]}
          scale={[r.radius, r.radius * 0.8, r.radius]}
          rotation={[0, (r.x * 7.3) % Math.PI, 0]}
          castShadow
          receiveShadow
        >
          <dodecahedronGeometry args={[1.05, 0]} />
          <meshStandardMaterial color="#6f6a62" roughness={0.95} flatShading />
        </mesh>
      ))}
    </>
  );
}
