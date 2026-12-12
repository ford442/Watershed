/**
 * SwimmerFigure — the player in the water (#624 A), drawn from the swimmer's body each frame.
 *
 * A capsule lying along the river, as wide as the swimmer's ball, hidden while the player is
 * aboard. Presentation only: the swimmer system owns the body, this reads it after SimCore.
 */
import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import type * as THREE from 'three';
import { SWIMMER_BODY } from './swimmerBody';
import type { SwimmerSimSystem } from './swimmerSimSystem';

export function SwimmerFigure({ system }: { system: SwimmerSimSystem }) {
  const ref = useRef<THREE.Mesh>(null);
  useFrame(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const body = system.swimmer();
    mesh.visible = body !== null;
    if (!body) return;
    const p = body.translation();
    mesh.position.set(p.x, p.y, p.z);
  });
  return (
    <mesh ref={ref} visible={false} castShadow rotation={[Math.PI / 2, 0, 0]}>
      <capsuleGeometry args={[SWIMMER_BODY.RADIUS * 0.7, 1.1, 6, 12]} />
      <meshStandardMaterial color="#e0643c" roughness={0.7} />
    </mesh>
  );
}
