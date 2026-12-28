/** PhysicsDebugLines — every collider in the page's world as lines (`?debug=1`, the physics-debug toggle). */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { usePhysics } from '../physics/PhysicsStage';

/** A geometry a frame: the line count changes with the world, and a buffer attribute cannot be resized. */
function linesGeometry(vertices: Float32Array, colors: Float32Array): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 4));
  return geometry;
}

export default function PhysicsDebugLines() {
  const { world } = usePhysics();
  const lines = useMemo(() => {
    const object = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ vertexColors: true, toneMapped: false }),
    );
    object.frustumCulled = false;
    return object;
  }, []);
  useEffect(
    () => () => {
      lines.geometry.dispose();
      lines.material.dispose();
    },
    [lines],
  );
  useFrame(() => {
    const { vertices, colors } = world.debugRender();
    lines.geometry.dispose();
    lines.geometry = linesGeometry(vertices, colors);
  });
  return <primitive object={lines} />;
}
