/**
 * RaftCosmetics.tsx — the raft's Journey unlocks (#611 A): the hull finish and a
 * pair of paddles stowed on the deck. Look only: the paddles are meshes under the
 * body with no collider (the body's colliders are explicit, raftHull.ts), and the
 * finish is the dry colour the wet tint darkens from. The defaults draw the raft
 * as it was.
 */
import React, { useMemo, useSyncExternalStore } from 'react';
import * as THREE from 'three';
import { WATER_PHYSICS } from '../../constants/waterPhysics';
import { PADDLES, RAFT_SKINS } from '../../systems/journey/cosmetics';
import { getEquippedCosmetic, subscribeCosmetics } from '../../systems/journey/cosmeticsRuntime';

const W = WATER_PHYSICS.RAFT_WIDTH;
const H = WATER_PHYSICS.RAFT_HEIGHT;
const L = WATER_PHYSICS.RAFT_LENGTH;
/** Top of the deck plate (raftHull.ts: DECK_Y + half its 0.2 m). */
const DECK_TOP = H * 0.5 + 0.2;

const useEquipped = (slot: 'raftSkin' | 'paddle'): string | null =>
  useSyncExternalStore(subscribeCosmetics, () => getEquippedCosmetic(slot), () => null);

/**
 * The dry colour the hull's wet tint starts from: the equipped finish, or the
 * hull's own. A new Color per change, never the asset's (which other mounts share).
 */
export function useRaftHullDryColor(own: THREE.Color): THREE.Color {
  const skin = useEquipped('raftSkin');
  return useMemo(() => {
    const hex = skin ? RAFT_SKINS[skin] : null;
    return hex ? new THREE.Color(hex) : own;
  }, [skin, own]);
}

/** Two paddles lying across the deck, blades aft, in the equipped finish (none by default). */
export function RaftPaddles() {
  const id = useEquipped('paddle');
  const look = id ? PADDLES[id] : null;
  const parts = useMemo(() => {
    if (!look) return null;
    const shaftLength = L * 0.55;
    return {
      shaft: new THREE.CylinderGeometry(0.025, 0.025, shaftLength, 8),
      blade: new THREE.BoxGeometry(0.2, 0.025, 0.42),
      shaftMat: new THREE.MeshStandardMaterial({ color: look.shaft, roughness: 0.7 }),
      bladeMat: new THREE.MeshStandardMaterial({ color: look.blade, roughness: 0.55 }),
      shaftLength,
    };
  }, [look]);
  React.useEffect(
    () => () => {
      if (!parts) return;
      parts.shaft.dispose();
      parts.blade.dispose();
      parts.shaftMat.dispose();
      parts.bladeMat.dispose();
    },
    [parts],
  );
  if (!parts) return null;
  return (
    <>
      {[-1, 1].map((side) => (
        <group key={side} position={[side * W * 0.28, DECK_TOP + 0.03, 0]} rotation={[0, side * 0.18, 0]}>
          <mesh geometry={parts.shaft} material={parts.shaftMat} rotation={[Math.PI / 2, 0, 0]} castShadow />
          <mesh geometry={parts.blade} material={parts.bladeMat} position={[0, 0, parts.shaftLength / 2 + 0.18]} castShadow />
        </group>
      ))}
    </>
  );
}
