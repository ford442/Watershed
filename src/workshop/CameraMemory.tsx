import { useEffect } from 'react';
import { useThree } from '@react-three/fiber';
import type * as THREE from 'three';
import { frameRiver } from './framing';
import { useWorkshop, workshopStore } from './workshopStore';

/**
 * Restores the camera the Workshop last closed with, and remembers it on unmount. A newly loaded
 * river is framed whole instead (the game's river is far longer than any fixed starting view).
 */
export function CameraMemory() {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as unknown as {
    target: { set(x: number, y: number, z: number): void; x: number; y: number; z: number };
    update(): void;
  } | null;
  useEffect(() => {
    if (!controls) return undefined;
    const saved = workshopStore.getState().camera;
    if (saved) {
      camera.position.set(...saved.position);
      controls.target.set(...saved.target);
      controls.update();
    }
    return () => {
      workshopStore.getState().setCamera({
        position: [camera.position.x, camera.position.y, camera.position.z],
        target: [controls.target.x, controls.target.y, controls.target.z],
      });
    };
  }, [camera, controls]);

  // After the restore above: a river loaded since then wins over the remembered view.
  const needsFraming = useWorkshop((s) => s.needsFraming);
  useEffect(() => {
    const { level, framed } = workshopStore.getState();
    if (!controls || !needsFraming || !level) return;
    const centre = frameRiver(camera as THREE.PerspectiveCamera, level);
    if (centre) {
      controls.target.set(centre.x, centre.y, centre.z);
      controls.update();
    }
    framed();
  }, [camera, controls, needsFraming]);
  return null;
}
