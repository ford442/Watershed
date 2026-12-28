import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { addVoiceSplash, readVoiceListener, setVoiceListener, setVoiceListenerActive, takeVoiceSplash } from './voiceListener';

/** The pose RiverVoiceAudio writes for `camera`. */
function fromCamera(camera: THREE.Camera) {
  camera.updateMatrixWorld(true);
  const dir = camera.getWorldDirection(new THREE.Vector3());
  const m = camera.matrixWorld.elements;
  setVoiceListener(1, 2, 3, dir.x, dir.y, dir.z, m[4]!, m[6]!, 0.5, -4);
  const { fx, fz } = readVoiceListener();
  return { fx, fz };
}

afterEach(() => {
  setVoiceListenerActive(false);
  setVoiceListener(0, 0, 0, 0, 0, -1, 0, 0, 0, 0);
});

describe('voiceListener heading', () => {
  it('is the look direction on the ground for a level camera', () => {
    const camera = new THREE.PerspectiveCamera();
    camera.lookAt(new THREE.Vector3(3, 0, -4));
    const { fx, fz } = fromCamera(camera);
    expect(fx).toBeCloseTo(0.6, 6);
    expect(fz).toBeCloseTo(-0.8, 6);
    expect(readVoiceListener()).toMatchObject({ x: 1, y: 2, z: 3, vx: 0.5, vz: -4 });
  });

  it('keeps the heading at any pitch, straight down and nearly straight up included', () => {
    for (const pitch of [-Math.PI / 2, -1.2, -0.4, 0.4, 1.2, Math.PI / 2 - 1e-4]) {
      const camera = new THREE.PerspectiveCamera();
      // Yaw to face −Z rotated 30° toward +X, then pitch (no roll), as the runner rig does.
      camera.rotation.set(pitch, -Math.PI / 6, 0, 'YXZ');
      const { fx, fz } = fromCamera(camera);
      expect(fx).toBeCloseTo(0.5, 5);
      expect(fz).toBeCloseTo(-Math.sqrt(3) / 2, 5);
    }
  });

  it('keeps the previous pose for a non-finite position or a degenerate heading', () => {
    setVoiceListener(1, 1, 1, 0, 0, -1, 0, 0, 0, 0);
    setVoiceListener(Number.NaN, 0, 0, 1, 0, 0, 0, 0, 0, 0);
    expect(readVoiceListener()).toMatchObject({ x: 1, fx: 0, fz: -1 });
    setVoiceListener(2, 2, 2, 0, 0, 0, 0, 0, Number.NaN, 0);
    expect(readVoiceListener()).toMatchObject({ x: 2, fx: 0, fz: -1, vx: 0 });
  });
});

describe('voice-only splashes (#659 D)', () => {
  it('gathers energy by side until taken, and only while a voice listens', () => {
    setVoiceListenerActive(false);
    addVoiceSplash('left', 0.2);
    setVoiceListenerActive(true);
    addVoiceSplash('left', 0.1);
    addVoiceSplash('left', 0.2);
    addVoiceSplash('right', 0.4);
    const taken = takeVoiceSplash();
    expect(taken.left).toBeCloseTo(0.3, 6);
    expect(taken.right).toBeCloseTo(0.4, 6);
    expect(takeVoiceSplash()).toEqual({ left: 0, right: 0 });
    setVoiceListenerActive(false);
  });
});
