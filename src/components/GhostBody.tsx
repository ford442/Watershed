import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import type * as THREE from 'three';
import type { GhostPose } from '../systems/ghost/ghostPlayback';

interface GhostBodyProps {
  /** The pose to draw this frame, written into `out`; null keeps the body where it is. */
  sample: (delta: number, out: GhostPose) => GhostPose | null;
  color: string;
  emissive: string;
  /** Draw a hull (a boat with an edge to show) rather than the runner's capsule. */
  hull: boolean;
  opacity?: number;
}

/**
 * The ghost renderer: a translucent body at whatever pose its source gives, hidden until there is
 * one. No physics body, and nothing on the river reads it. A recorded ghost plays back through it
 * (GhostReplayer) and so does the friend in a live race (src/race/RaceStage.tsx).
 */
export function GhostBody({ sample, color, emissive, hull, opacity = 0.32 }: GhostBodyProps) {
  const groupRef = useRef<THREE.Group>(null);
  const poseRef = useRef<GhostPose>({ px: 0, py: 0, pz: 0, qx: 0, qy: 0, qz: 0, qw: 1, edge: 0 });

  useFrame((_, delta) => {
    const group = groupRef.current;
    const pose = group && sample(delta, poseRef.current);
    if (!pose) return;
    group.visible = true;
    group.position.set(pose.px, pose.py, pose.pz);
    group.quaternion.set(pose.qx, pose.qy, pose.qz, pose.qw);
    // The edge rides on top of the pose, as on the live hull (KayakVehicle).
    group.rotateZ(-pose.edge);
  });

  return (
    <group ref={groupRef} visible={false}>
      <mesh castShadow={false} receiveShadow={false}>
        {hull ? <boxGeometry args={[0.6, 0.3, 2.7]} /> : <capsuleGeometry args={[0.35, 0.9, 6, 10]} />}
        <meshStandardMaterial
          color={color}
          transparent
          opacity={opacity}
          depthWrite={false}
          emissive={emissive}
          emissiveIntensity={0.35}
          roughness={0.85}
          metalness={0.05}
        />
      </mesh>
    </group>
  );
}
