/**
 * rockGeometry.ts — procedural rock geometries (displaced icosahedra, layered
 * columns) and the lazily built library, split from Rock.tsx.
 */
import { useMemo } from 'react';
import * as THREE from 'three';

const displaceGeometry = (geometry: THREE.BufferGeometry, seed: number, amount = 0.18, yScale = 1) => {
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const vertex = new THREE.Vector3();
  const vertexNormal = new THREE.Vector3();

  for (let i = 0; i < position.count; i++) {
    vertex.fromBufferAttribute(position, i);
    vertexNormal.fromBufferAttribute(normal, i);
    const wave =
      Math.sin(vertex.x * 3.7 + seed) +
      Math.cos(vertex.y * 4.9 - seed * 0.5) +
      Math.sin(vertex.z * 5.3 + seed * 1.7);
    vertex.addScaledVector(vertexNormal, (wave / 3) * amount);
    vertex.y *= yScale;
    position.setXYZ(i, vertex.x, vertex.y, vertex.z);
  }

  position.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
};

const layerColumnGeometry = (geometry: THREE.BufferGeometry, seed = 0) => {
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const vertex = new THREE.Vector3();
  const vertexNormal = new THREE.Vector3();

  for (let i = 0; i < position.count; i++) {
    vertex.fromBufferAttribute(position, i);
    vertexNormal.fromBufferAttribute(normal, i);
    const band = Math.floor((vertex.y + seed) * 2.2);
    const bandOffset = band % 2 === 0 ? 0.045 : -0.035;
    const noise = Math.sin(vertex.x * 6.1 + seed) * 0.02;
    vertex.addScaledVector(vertexNormal, bandOffset + noise);
    position.setXYZ(i, vertex.x, vertex.y, vertex.z);
  }

  position.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
};

export const ROCK_GEOMETRY_BUILDERS = {
  boulderRiverworn: () => displaceGeometry(new THREE.IcosahedronGeometry(1, 2), 0.7, 0.1, 0.92),
  boulderAngular: () => displaceGeometry(new THREE.IcosahedronGeometry(1, 1), 2.4, 0.26, 0.95),
  slab: () => {
    const slab = displaceGeometry(new THREE.DodecahedronGeometry(1, 0), 1.9, 0.12, 0.42);
    slab.scale(1.45, 0.65, 1.15);
    slab.computeVertexNormals();
    return slab;
  },
  columnFractured: () => {
    const columnFractured = new THREE.CylinderGeometry(0.62, 0.82, 3.2, 7, 3);
    displaceGeometry(columnFractured, 3.3, 0.1, 1);
    columnFractured.translate(0, 1.6, 0);
    columnFractured.computeVertexNormals();
    return columnFractured;
  },
  columnLayered: () => {
    const columnLayered = new THREE.CylinderGeometry(0.7, 0.9, 3.4, 8, 6);
    layerColumnGeometry(columnLayered, 1.2);
    columnLayered.translate(0, 1.7, 0);
    columnLayered.computeVertexNormals();
    return columnLayered;
  },
  scree: () => displaceGeometry(new THREE.IcosahedronGeometry(0.35, 0), 4.2, 0.1, 0.75),
} satisfies Record<string, () => THREE.BufferGeometry>;

export type RockGeometryKey = keyof typeof ROCK_GEOMETRY_BUILDERS;

/** Every variant's geometry, built only when `needed` (collidable or crumbling rocks: the scatter layer uses the pools). */
export function useGeometryLibrary(needed: boolean) {
  return useMemo(() => {
    const library = {} as Record<RockGeometryKey, THREE.BufferGeometry>;
    if (!needed) return library;
    for (const key of Object.keys(ROCK_GEOMETRY_BUILDERS) as RockGeometryKey[]) library[key] = ROCK_GEOMETRY_BUILDERS[key]();
    return library;
  }, [needed]);
}
