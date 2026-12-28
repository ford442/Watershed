/**
 * framing.ts — where a camera stands for the river, or a reach of it, to be in its picture.
 */
import * as THREE from 'three';
import { layoutRiver } from '../systems/map/riverLayout';
import type { LevelData } from '../systems/map/MapSystem.types';

/** Canyon and markers above the centreline that the overview keeps in view (m). */
const LIFT = 5;
const MARGIN = 1.2;

/**
 * Put `camera` out along `from` (a unit vector) from the middle of `points`, looking back at it, far
 * enough that every point is inside the half-angle tangents `tan`. Returns that middle.
 */
export function fitCamera(
  camera: THREE.PerspectiveCamera,
  points: readonly THREE.Vector3[],
  from: THREE.Vector3,
  tan: { v: number; h: number },
  margin: number,
): THREE.Vector3 {
  const centre = new THREE.Box3().setFromPoints([...points]).getCenter(new THREE.Vector3());
  camera.position.copy(centre).add(from);
  camera.lookAt(centre);
  camera.updateMatrixWorld();
  // Back off until every point is inside: each asks for the distance its offset needs.
  const view = new THREE.Vector3();
  let distance = 10;
  for (const point of points) {
    view.copy(point).applyMatrix4(camera.matrixWorldInverse);
    distance = Math.max(distance, view.z + 1 + margin * Math.max(Math.abs(view.y) / tan.v, Math.abs(view.x) / tan.h));
  }
  camera.position.copy(centre).addScaledVector(from, distance);
  camera.updateMatrixWorld();
  return centre;
}

/** The whole river across the viewport, seen from the side with downstream to the right. */
export function frameRiver(camera: THREE.PerspectiveCamera, level: LevelData): THREE.Vector3 | null {
  const laid = [...layoutRiver(level).values()].sort((a, b) => a.index - b.index);
  const points = laid.flatMap((segment) =>
    segment.curve.getPoints(8).flatMap((p) => [p, new THREE.Vector3(p.x, p.y + LIFT, p.z)]),
  );
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return null;
  const heading = new THREE.Vector3(last.x - first.x, 0, last.z - first.z);
  if (heading.lengthSq() < 1) heading.set(0, 0, -1);
  const from = heading.normalize().cross(new THREE.Vector3(0, 1, 0)).setY(0.8).normalize();
  const v = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  return fitCamera(camera, points, from, { v, h: v * camera.aspect }, MARGIN);
}
