import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { RapierBody } from '../../physics/rapierTypes';
import { getComfort } from '../../systems/settings/comfortRuntime';
import { createRaftCameraState, syncRaftCamera } from './raftCameraSync';

const still = { x: 0, y: 0, z: 0 };
const raftAt = (z: number) => ({ translation: () => ({ x: 0, y: 0, z }), linvel: () => still, angvel: () => still }) as unknown as RapierBody;

describe('syncRaftCamera', () => {
  const follow = (from: number, to: number) => {
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 0, from);
    syncRaftCamera(camera, raftAt(to), createRaftCameraState(), getComfort());
    return camera.position.z;
  };

  it('eases toward a raft that moved within a segment', () => {
    const z = follow(0, -80);
    expect(z).toBeLessThan(0);
    expect(z).toBeGreaterThan(-40);
  });

  it('cuts to a raft that was sent further than a segment', () => {
    expect(Math.abs(follow(0, -570) - -570)).toBeLessThan(20);
  });
});
