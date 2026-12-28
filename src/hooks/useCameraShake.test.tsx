/**
 * The camera is sim input (the runner steers by it): a shake moves it for the render and gives it
 * back bit for bit, so a run is the same whatever shakes it.
 */
import { render } from '@testing-library/react';
import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type FrameFn = (state: unknown, delta: number) => void;
const frames = vi.hoisted(() => ({ list: [] as { fn: unknown; priority: number }[], camera: null as unknown }));
vi.mock('@react-three/fiber', () => ({
  useFrame: (fn: unknown, priority = 0) => void frames.list.push({ fn, priority }),
  useThree: () => ({ camera: frames.camera }),
}));
vi.mock('../input/haptics', () => ({ pulse: () => {} }));
const comfort = vi.hoisted(() => ({ shake: 1 }));
vi.mock('../systems/settings/comfortRuntime', () => ({ getComfort: () => comfort }));

import { gameEvents } from '../systems/events/GameEvents';
import { CameraShake, triggerCameraShake } from './useCameraShake';

let camera: THREE.PerspectiveCamera;
const pose = () => [...camera.position.toArray(), ...camera.quaternion.toArray()];
/** One frame: the callbacks in priority order; returns the pose the render saw. */
function frame(delta = 1 / 60): number[] {
  const [apply, restore] = [...frames.list].sort((a, b) => a.priority - b.priority) as { fn: FrameFn }[];
  apply!.fn(null, delta);
  const drawn = pose();
  restore!.fn(null, delta);
  return drawn;
}

beforeEach(() => {
  frames.list.length = 0;
  comfort.shake = 1;
  camera = new THREE.PerspectiveCamera();
  camera.position.set(0.1, 2.7, -31.3);
  camera.quaternion.setFromEuler(new THREE.Euler(0.31, -0.77, 0.013));
  frames.camera = camera;
  render(<CameraShake />);
});

describe('CameraShake', () => {
  it('moves the drawn camera and restores the exact pose', () => {
    const before = pose();
    gameEvents.emit('camera-shake', { intensity: 1, duration: 0.5, frequency: 8, angular: 0.2 });
    let moved = 0;
    for (let i = 0; i < 20; i += 1) {
      const drawn = frame();
      if (drawn.some((value, k) => value !== before[k])) moved += 1;
      // toEqual on doubles: bit for bit.
      expect(pose()).toEqual(before);
    }
    expect(moved).toBeGreaterThan(15);
  });

  it('ends, and a rumble holds until it is turned off', () => {
    const before = pose();
    triggerCameraShake(0.5, 0.1);
    for (let i = 0; i < 10; i += 1) frame();
    expect(frame()).toEqual(before);
    gameEvents.emit('camera-rumble', { intensity: 0.4 });
    triggerCameraShake(0.1, 0.1);
    frame();
    expect(frame()).not.toEqual(before);
    gameEvents.emit('camera-rumble', { intensity: 0 });
    for (let i = 0; i < 10; i += 1) frame();
    expect(frame()).toEqual(before);
  });

  it('does nothing with the shake setting at 0', () => {
    comfort.shake = 0;
    const before = pose();
    triggerCameraShake(1, 1);
    expect(frame()).toEqual(before);
  });
});
