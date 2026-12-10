/**
 * freeCamera.ts — a fly camera for placing rail keyframes (Director panel →
 * FREE CAMERA). WASD moves, Q / E sink and rise, Shift is fast, dragging on
 * the canvas looks. It starts from the shot on screen.
 *
 * A Director page is a replay: the keyboard never drives the run (InputHub
 * takes the scripted source), so these keys are the camera's. Motion is paced
 * by the wall clock — this is a preview tool, never part of an export.
 */
import type * as THREE from 'three';
import type { CameraPose } from './directorTypes';

const SPEED = 12;
const FAST = 4;
const LOOK = 0.004;
const KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft', 'ShiftRight']);

export interface FreeCamera {
  /** Fly (from `shot`, the pose on screen) or stop. */
  setEnabled(on: boolean, shot: CameraPose): void;
  /** The fly camera's pose (its own object, rewritten as it moves). */
  pose(): CameraPose;
  /** Called whenever the camera moves (to redraw a paused preview); returns the unsubscribe. */
  onMove(listener: () => void): () => void;
}

export function createFreeCamera(camera: THREE.PerspectiveCamera): FreeCamera {
  const pose: CameraPose = { position: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: -1 }, fov: 60 };
  const held = new Set<string>();
  const listeners = new Set<() => void>();
  let yaw = 0;
  let pitch = 0;
  let stop: (() => void) | null = null;

  const aim = () => {
    const cp = Math.cos(pitch);
    pose.target.x = pose.position.x - Math.sin(yaw) * cp * 10;
    pose.target.y = pose.position.y + Math.sin(pitch) * 10;
    pose.target.z = pose.position.z - Math.cos(yaw) * cp * 10;
  };
  const moved = () => {
    aim();
    camera.position.set(pose.position.x, pose.position.y, pose.position.z);
    camera.lookAt(pose.target.x, pose.target.y, pose.target.z);
    camera.fov = pose.fov;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    for (const listener of listeners) listener();
  };

  const start = (shot: CameraPose) => {
    // Start from what is on screen.
    pose.position = { ...shot.position };
    pose.fov = shot.fov;
    const dx = shot.target.x - shot.position.x;
    const dy = shot.target.y - shot.position.y;
    const dz = shot.target.z - shot.position.z;
    yaw = Math.atan2(-dx, -dz);
    pitch = Math.atan2(dy, Math.hypot(dx, dz));

    const typing = (e: KeyboardEvent) => e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement;
    const down = (e: KeyboardEvent) => {
      if (!KEYS.has(e.code) || typing(e)) return;
      held.add(e.code);
      e.preventDefault();
    };
    const up = (e: KeyboardEvent) => held.delete(e.code);
    let dragging = false;
    const press = (e: PointerEvent) => {
      dragging = e.target instanceof HTMLCanvasElement;
    };
    const release = () => {
      dragging = false;
    };
    const look = (e: PointerEvent) => {
      if (!dragging) return;
      yaw -= e.movementX * LOOK;
      pitch = Math.max(-1.45, Math.min(1.45, pitch - e.movementY * LOOK));
      moved();
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('pointerdown', press);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointermove', look);

    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (held.size > 0) {
        const speed = SPEED * (held.has('ShiftLeft') || held.has('ShiftRight') ? FAST : 1) * dt;
        const fwd = (held.has('KeyW') ? 1 : 0) - (held.has('KeyS') ? 1 : 0);
        const right = (held.has('KeyD') ? 1 : 0) - (held.has('KeyA') ? 1 : 0);
        const rise = (held.has('KeyE') ? 1 : 0) - (held.has('KeyQ') ? 1 : 0);
        const sy = Math.sin(yaw);
        const cy = Math.cos(yaw);
        const p = pose.position;
        p.x += (-sy * fwd + cy * right) * speed;
        p.z += (-cy * fwd - sy * right) * speed;
        p.y += rise * speed;
        moved();
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    moved();
    return () => {
      cancelAnimationFrame(raf);
      held.clear();
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('pointerdown', press);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointermove', look);
    };
  };

  return {
    setEnabled(on, shot) {
      if (on === (stop !== null)) return;
      if (on) stop = start(shot);
      else {
        stop?.();
        stop = null;
      }
    },
    pose: () => pose,
    onMove(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
