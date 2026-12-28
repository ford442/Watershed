/**
 * viewportPrimitives.tsx — orbit controls (three's own JSM addon rather than
 * drei's wrapper) and lines with a width, for the Workshop viewport.
 *
 * Why not drei's `OrbitControls` / `Line`: they import from the `three-stdlib`
 * barrel, which the game's `PointerLockControls` (in vendor-three, on the boot
 * path) also imports. Rollup files every three-stdlib module the bundle uses
 * under that barrel's chunk, so drei's two would have added ~33 kB to
 * vendor-three for a feature most players never open. three/examples/jsm has
 * no such barrel: these land in the Workshop's own lazy chunk. The same trap
 * applies to drei's TransformControls / PivotControls (spline gizmos, phase B).
 */
import React, { useEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import * as THREE from 'three';

interface OrbitProps {
  enableRotate?: boolean;
  minDistance?: number;
  maxDistance?: number;
}

/** Orbit controls registered as R3F's default controls (`useThree(s => s.controls)`). */
export function WorkshopOrbitControls({ enableRotate = true, minDistance = 0, maxDistance = Infinity }: OrbitProps) {
  const camera = useThree((s) => s.camera);
  const domElement = useThree((s) => s.gl.domElement);
  const set = useThree((s) => s.set);
  const controls = useMemo(() => new OrbitControls(camera, domElement), [camera, domElement]);

  useEffect(() => {
    set({ controls: controls as unknown as THREE.EventDispatcher });
    return () => {
      set({ controls: null });
      controls.dispose();
    };
  }, [controls, set]);

  useEffect(() => {
    controls.enableRotate = enableRotate;
    controls.minDistance = minDistance;
    controls.maxDistance = maxDistance;
  }, [controls, enableRotate, minDistance, maxDistance]);

  useFrame(() => controls.update());
  return null;
}

interface LineProps {
  points: ReadonlyArray<THREE.Vector3>;
  color: string;
  /** Width in metres. */
  width: number;
  opacity?: number;
}

/**
 * A line with a width: a thin tube. Not three's `Line2`, whose `LineMaterial` is a GLSL
 * ShaderMaterial the node renderer refuses ("not compatible": the path was never drawn), and
 * not a plain line, which is one pixel wide at any zoom.
 */
export function WorkshopLine({ points, color, width, opacity = 1 }: LineProps) {
  const geometry = useMemo(
    () =>
      points.length < 2
        ? null
        : new THREE.TubeGeometry(new THREE.CatmullRomCurve3([...points]), Math.max(8, points.length), width / 2, 5),
    [points, width],
  );
  useEffect(() => () => geometry?.dispose(), [geometry]);
  if (!geometry) return null;
  // Keyed: a mesh whose geometry is swapped draws one more frame from the disposed buffers.
  return (
    <mesh key={geometry.uuid} geometry={geometry} raycast={NO_RAYCAST}>
      <meshBasicMaterial color={color} transparent={opacity < 1} opacity={opacity} />
    </mesh>
  );
}

/** `userData` flag of what is the editor's, not the river's: a shared picture is taken without it. */
export const EDITOR_ONLY = 'editorOnly';

/** Drawn, never picked: a click goes on to the segment planes behind it. */
export const NO_RAYCAST = () => undefined;
