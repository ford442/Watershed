import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { getComfort } from '../systems/settings/comfortRuntime';
import { gameEvents, type CameraShakeDetail } from '../systems/events/GameEvents';
import { pulse } from '../input/haptics';

/** Frequency defaults to 20 (lower = heavier/slower; the waterfall uses 8), roll to 0. */
type ShakeEvent = Required<CameraShakeDetail>;

/** One-shot camera shake (any system; useCameraShake applies it). Impacts also pulse the active gamepad. */
export const triggerCameraShake = (intensity: number, duration: number = 0.3) => {
  pulse('impact', Math.min(1, intensity * 1.8));
  gameEvents.emit('camera-shake', { intensity, duration });
};

/** After every gameplay subscriber, before a view that borrows the camera (0.5) and the post pass (1). */
const SHAKE_APPLY_PRIORITY = 0.25;
/** After the borrowers have handed the camera back (2), before a photo is taken (3). */
const SHAKE_RESTORE_PRIORITY = 2.5;

/** A camera's place and orientation, component for component. */
interface HeldPose {
  held: boolean;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
}

/**
 * useCameraShake — spring-damped camera shake with optional angular roll, for the picture only.
 *
 * The camera is sim input: the runner steers by its orientation, and its place is where the
 * treadmill and the segment detection look from. So the shake is lent to the render and taken
 * back in the same frame, bit for bit (the pose is saved and restored, not subtracted): a run
 * plays the same whatever shakes it, the player's shake setting included, and a headless
 * re-simulation, which draws nothing, reads the camera a page read (RUN_RECORD.md).
 *
 * - Squared-progress decay: snappier punch, smoother tail-off vs linear.
 * - Separate rumble channel for continuous low-intensity tremor.
 * - Angular roll driven by low-frequency sine — gives waterfall plunge "tumble" feel.
 *
 * Its two frame callbacks have positive priorities, which turn R3F's own render off: mount it
 * only beside the post pipeline that draws instead (`<CameraShake>` in InnerExperience).
 */
export function useCameraShake() {
  const { camera } = useThree();
  const shakeRef = useRef<ShakeEvent | null>(null);
  const shakeTimeRef = useRef(0);
  const rumbleIntensityRef = useRef(0);
  const pose = useRef<HeldPose>({ held: false, position: new THREE.Vector3(), quaternion: new THREE.Quaternion() });

  useEffect(() => {
    const offShake = gameEvents.on('camera-shake', ({ intensity, duration, frequency = 20, angular = 0 }) => {
      shakeRef.current = { intensity, duration, frequency, angular };
      shakeTimeRef.current = 0;
    });
    const offRumble = gameEvents.on('camera-rumble', ({ intensity }) => {
      rumbleIntensityRef.current = Math.max(0, intensity);
    });
    return () => {
      offShake();
      offRumble();
    };
  }, []);

  useFrame((_, frameDelta) => {
    const delta = Number.isFinite(frameDelta) && frameDelta > 0 ? frameDelta : 0;
    let transientIntensity = 0;
    let freq = 20;
    let angularAmp = 0;

    if (shakeRef.current) {
      shakeTimeRef.current += delta;
      if (shakeTimeRef.current >= shakeRef.current.duration) {
        shakeRef.current = null;
      } else {
        const progress = shakeTimeRef.current / shakeRef.current.duration;
        // Squared decay: punchy start, graceful tail-off
        transientIntensity = shakeRef.current.intensity * Math.pow(1 - progress, 2);
        freq = shakeRef.current.frequency;
        angularAmp = shakeRef.current.angular;
      }
    }

    // Comfort (#486 D): the player's shake amplitude, 0 under reduced motion.
    // Scaling intensity scales position and roll alike (roll rides on transient).
    const comfortShake = getComfort().shake;
    transientIntensity *= comfortShake;
    const intensity = transientIntensity + rumbleIntensityRef.current * comfortShake;
    if (!(intensity > 0) || !Number.isFinite(intensity)) return;
    // A camera already broken (a teleport, a physics glitch) is not this hook's to move:
    // the NaN guards report it.
    const { position, quaternion } = camera;
    if (!Number.isFinite(position.x + position.y + position.z + quaternion.x + quaternion.y + quaternion.z + quaternion.w)) return;

    const p = pose.current;
    p.position.copy(position);
    p.quaternion.copy(quaternion);
    p.held = true;

    const t = shakeTimeRef.current * freq;
    const posAmp = intensity * 0.3;
    // Two-frequency superposition per axis — avoids regular periodicity
    position.x += (Math.sin(t * 1.3) + Math.sin(t * 2.7)) * 0.5 * posAmp;
    position.y += (Math.cos(t * 1.7) + Math.cos(t * 2.3)) * 0.5 * posAmp;
    position.z += (Math.sin(t * 2.1) + Math.cos(t * 3.1)) * 0.5 * posAmp * 0.65;
    // Angular roll: low-frequency sine driven by transient shake only
    if (transientIntensity > 0) camera.rotation.z += Math.sin(t * 0.55) * angularAmp * transientIntensity;
  }, SHAKE_APPLY_PRIORITY);

  useFrame(() => {
    const p = pose.current;
    if (!p.held) return;
    p.held = false;
    camera.position.copy(p.position);
    camera.quaternion.copy(p.quaternion);
    camera.updateMatrixWorld();
  }, SHAKE_RESTORE_PRIORITY);
}

/** The shake as a component, to mount beside the post pipeline. */
export function CameraShake(): null {
  useCameraShake();
  return null;
}
