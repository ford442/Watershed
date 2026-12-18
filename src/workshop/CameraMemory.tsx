import { useEffect } from 'react';
import { useThree } from '@react-three/fiber';
import { workshopStore } from './workshopStore';

/** Restores the camera the Workshop last closed with, and remembers it on unmount. */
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
  return null;
}
