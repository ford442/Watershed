/**
 * PhotoStage.tsx — Photo mode's camera and capture, inside the Canvas (E.1).
 *
 * Mounted only while Photo mode is open (InnerExperience, lazy). The sim is paused, so nothing
 * here touches gameplay: the free camera is *lent* to the default camera for the render only
 * (`lendView` after every gameplay subscriber, `restoreCamera` after the post pass has drawn —
 * the Director's trick, `director/cameraSwap.ts`), and the runner's own pose comes back bit for
 * bit. Input is keyboard (WASD / arrows, Q E, Shift), a gamepad (sticks, triggers, RB), and the
 * panel's pointer surface and move buttons (drag, wheel, pinch, touch pad) through `photoInput`.
 *
 * Capture: the PNG is `canvas.toBlob` called in the same frame the post chain drew, so no
 * `preserveDrawingBuffer` is needed. ×2 raises the Canvas dpr for three frames, then puts it back.
 */
import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { createCameraSnapshot, lendView, restoreCamera } from '../director/cameraSwap';
import { getSegmentFrames } from '../systems/map/segmentFrames';
import { canvasBlob } from '../systems/photo/captureCanvas';
import { clampToCanyon } from '../systems/photo/photoBounds';
import { poseLooking, stepFly, type FlyInput, type FlyPose } from '../systems/photo/photoFly';
import { clearPhotoInput, photoInput, usePhotoStore } from '../systems/photo/photoState';
import { useSessionStore } from '../systems/session/sessionStore';
import { getActiveMapId } from '../utils/runContext';
import { wallClockEpochMs } from '../utils/wallClock';

/** Radians of look per pixel of drag at the 70° reference FOV. */
const DRAG_RAD_PER_PX = 0.0035;
/** Right-stick look rate at full deflection (rad/s). */
const PAD_LOOK_RAD_PER_S = 1.9;
const PAD_DEAD = 0.15;
/** Largest canvas side a ×2 capture asks for (px). */
const MAX_CAPTURE_SIDE = 8192;
const WAIT_FRAMES_X2 = 3;

const dead = (v: number) => (Math.abs(v) < PAD_DEAD ? 0 : v);

function isTextTarget(el: EventTarget | null): boolean {
  const n = el as HTMLElement | null;
  if (!n) return false;
  return n.isContentEditable || n.tagName === 'TEXTAREA' || (n.tagName === 'INPUT' && (n as HTMLInputElement).type !== 'range');
}

interface Capture {
  frames: number;
  scale: 1 | 2;
  prevDpr: number;
}

export default function PhotoStage() {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const gl = useThree((s) => s.gl);
  const setDpr = useThree((s) => s.setDpr);
  const size = useThree((s) => s.size);
  const dprNow = useThree((s) => s.viewport.dpr);

  const pose = useRef<FlyPose | null>(null);
  const origin = useRef({ x: 0, y: 0, z: 0 });
  const view = useRef(new THREE.PerspectiveCamera());
  const snapshot = useRef(createCameraSnapshot());
  const euler = useRef(new THREE.Euler(0, 0, 0, 'YXZ'));
  const keys = useRef(new Set<string>());
  const capture = useRef<Capture | null>(null);
  const lent = useRef(false);

  // Start where the player stands, looking where they looked; hand the lens to the panel.
  useEffect(() => {
    const p = new THREE.Vector3();
    const d = new THREE.Vector3();
    camera.getWorldPosition(p);
    camera.getWorldDirection(d);
    pose.current = poseLooking(p.x, p.y, p.z, d.x, d.y, d.z);
    origin.current = { x: p.x, y: p.y, z: p.z };
    usePhotoStore.setState({ fov: camera.fov });
    clearPhotoInput();
    return () => clearPhotoInput();
  }, [camera]);

  useEffect(() => {
    const held = keys.current;
    const onDown = (e: KeyboardEvent) => {
      if (isTextTarget(e.target)) return;
      // Inside the panel the arrow keys walk its controls (and step a focused slider).
      if (e.code.startsWith('Arrow') && e.target instanceof HTMLElement && e.target.closest('.photo-panel')) return;
      held.add(e.code);
    };
    const onUp = (e: KeyboardEvent) => void held.delete(e.code);
    const onBlur = () => held.clear();
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  const input = useRef<FlyInput>({ right: 0, forward: 0, up: 0, lookYaw: 0, lookPitch: 0, boost: 1 });

  // After every gameplay subscriber: step the free camera and lend it to the render.
  useFrame((state, delta) => {
    const p = pose.current;
    if (!p) return;
    const dt = Math.min(delta, 0.1);
    const k = keys.current;
    const f = input.current;
    const axis = (pos: string[], neg: string[]) =>
      (pos.some((c) => k.has(c)) ? 1 : 0) - (neg.some((c) => k.has(c)) ? 1 : 0);
    f.right = axis(['KeyD', 'ArrowRight'], ['KeyA', 'ArrowLeft']) + photoInput.right;
    f.forward = axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']) + photoInput.forward;
    f.up = axis(['KeyE', 'Space'], ['KeyQ', 'KeyC']) + photoInput.up;
    f.boost = k.has('ShiftLeft') || k.has('ShiftRight') ? 3 : 1;
    const fovScale = camera.fov > 0 ? usePhotoStore.getState().fov / 70 : 1;
    f.lookYaw = photoInput.dragDx * DRAG_RAD_PER_PX * fovScale;
    f.lookPitch = photoInput.dragDy * DRAG_RAD_PER_PX * fovScale;
    photoInput.dragDx = 0;
    photoInput.dragDy = 0;

    const pad = typeof navigator !== 'undefined' && navigator.getGamepads ? Array.from(navigator.getGamepads()).find((g) => g?.connected) : undefined;
    if (pad) {
      f.right += dead(pad.axes[0] ?? 0);
      f.forward -= dead(pad.axes[1] ?? 0);
      f.lookYaw += dead(pad.axes[2] ?? 0) * PAD_LOOK_RAD_PER_S * dt * fovScale;
      f.lookPitch += dead(pad.axes[3] ?? 0) * PAD_LOOK_RAD_PER_S * dt * fovScale;
      f.up += (pad.buttons[7]?.value ?? 0) - (pad.buttons[6]?.value ?? 0);
      if (pad.buttons[5]?.pressed) f.boost = 3;
    }
    f.right = Math.max(-1, Math.min(1, f.right));
    f.forward = Math.max(-1, Math.min(1, f.forward));
    f.up = Math.max(-1, Math.min(1, f.up));

    stepFly(p, f, dt);
    if (photoInput.dolly !== 0) {
      const dolly = photoInput.dolly;
      photoInput.dolly = 0;
      p.x += -Math.sin(p.yaw) * Math.cos(p.pitch) * dolly;
      p.y += Math.sin(p.pitch) * dolly;
      p.z += -Math.cos(p.yaw) * Math.cos(p.pitch) * dolly;
    }
    clampToCanyon(p, getSegmentFrames(), origin.current);

    const v = view.current;
    v.position.set(p.x, p.y, p.z);
    v.quaternion.setFromEuler(euler.current.set(p.pitch, p.yaw, 0, 'YXZ'));
    v.fov = usePhotoStore.getState().fov;
    v.near = camera.near;
    v.far = camera.far;
    lendView(camera, v, state.size.width / Math.max(1, state.size.height), snapshot.current);
    lent.current = true;

    // A capture request opens a short wait for the frame at the asked size.
    const req = usePhotoStore.getState().request;
    if (req && !capture.current) {
      const cap: Capture = { frames: req.scale === 2 ? WAIT_FRAMES_X2 : 1, scale: req.scale, prevDpr: dprNow };
      if (req.scale === 2) {
        const maxDpr = MAX_CAPTURE_SIDE / Math.max(1, size.width, size.height);
        setDpr(Math.max(1, Math.min(dprNow * 2, maxDpr)));
        // The adaptive valve may have lowered the draw size; a photo is taken at full scale.
        useSessionStore.setState({ renderScale: 1 });
      }
      capture.current = cap;
    }
  }, 0.5);

  // After the post pass: put the runner's camera back, then take the picture.
  useFrame(() => {
    if (lent.current) {
      restoreCamera(camera, snapshot.current);
      lent.current = false;
    }
  }, 2);

  useFrame(() => {
    const cap = capture.current;
    if (!cap) return;
    cap.frames -= 1;
    if (cap.frames > 0) return;
    capture.current = null;
    const canvas = gl.domElement as HTMLCanvasElement;
    const width = canvas.width;
    const height = canvas.height;
    const hour = Math.floor(usePhotoStore.getState().hour ?? 0);
    const name = `watershed-${getActiveMapId()}-${cap.scale}x-${wallClockEpochMs().toString(36)}-h${String(hour).padStart(2, '0')}.png`;
    const done = (ok: boolean) => {
      if (cap.scale === 2) setDpr(cap.prevDpr);
      usePhotoStore.getState().finishShot({ ok, name, width, height });
    };
    // Called in the frame that drew it; the copy is taken here, the encoding finishes later.
    void canvasBlob(canvas, 'image/png').then((blob) => {
      if (!blob) {
        done(false);
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      done(true);
    });
  }, 3);

  return null;
}
