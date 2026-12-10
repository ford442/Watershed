/**
 * cameraSwap.ts — draw a frame from the Director's camera without moving the
 * gameplay camera.
 *
 * The runner's camera is sim state: movement is camera-relative, mouse / stick
 * look accumulates on its rotation, and the treadmill samples its position. So
 * the Director never hands the frame a different camera object (every render
 * consumer — the post chain, the planar mirror, the node pipeline — holds the
 * default one). It lends the default camera its view for the render only:
 * `lendView` after every gameplay subscriber has run, `restoreCamera` after the
 * post pipeline has drawn, both inside the same R3F frame.
 *
 * The restore is exact, bit for bit. A plain `rotation.copy` would re-derive
 * the quaternion through `setFromEuler` (and a `quaternion.copy` the Euler),
 * which need not round-trip to the same last bit; the next frame's look and
 * movement would then start from a different camera than the replay's, and the
 * run would drift. So each linked pair is restored with its change callback
 * held off, and every derived matrix is copied back rather than recomputed.
 */
import * as THREE from 'three';

export interface CameraSnapshot {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  rotation: THREE.Euler;
  scale: THREE.Vector3;
  matrix: THREE.Matrix4;
  matrixWorld: THREE.Matrix4;
  matrixWorldInverse: THREE.Matrix4;
  projectionMatrix: THREE.Matrix4;
  projectionMatrixInverse: THREE.Matrix4;
  fov: number;
  aspect: number;
  near: number;
  far: number;
  zoom: number;
  /** False until `saveCamera` fills it: `restoreCamera` is then a no-op. */
  held: boolean;
}

export function createCameraSnapshot(): CameraSnapshot {
  return {
    position: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    rotation: new THREE.Euler(),
    scale: new THREE.Vector3(),
    matrix: new THREE.Matrix4(),
    matrixWorld: new THREE.Matrix4(),
    matrixWorldInverse: new THREE.Matrix4(),
    projectionMatrix: new THREE.Matrix4(),
    projectionMatrixInverse: new THREE.Matrix4(),
    fov: 50,
    aspect: 1,
    near: 0.1,
    far: 2000,
    zoom: 1,
    held: false,
  };
}

export function saveCamera(camera: THREE.PerspectiveCamera, out: CameraSnapshot): void {
  out.position.copy(camera.position);
  out.quaternion.copy(camera.quaternion);
  out.rotation.copy(camera.rotation);
  out.scale.copy(camera.scale);
  out.matrix.copy(camera.matrix);
  out.matrixWorld.copy(camera.matrixWorld);
  out.matrixWorldInverse.copy(camera.matrixWorldInverse);
  out.projectionMatrix.copy(camera.projectionMatrix);
  out.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
  out.fov = camera.fov;
  out.aspect = camera.aspect;
  out.near = camera.near;
  out.far = camera.far;
  out.zoom = camera.zoom;
  out.held = true;
}

const noop = () => {};

/** Put `camera` back exactly as `saveCamera` found it; the snapshot is spent. */
export function restoreCamera(camera: THREE.PerspectiveCamera, snapshot: CameraSnapshot): void {
  if (!snapshot.held) return;
  snapshot.held = false;
  camera.position.copy(snapshot.position);
  camera.scale.copy(snapshot.scale);
  const onRotation = camera.rotation._onChangeCallback;
  const onQuaternion = camera.quaternion._onChangeCallback;
  camera.rotation._onChangeCallback = noop;
  camera.quaternion._onChangeCallback = noop;
  try {
    camera.rotation.copy(snapshot.rotation);
    camera.quaternion.copy(snapshot.quaternion);
  } finally {
    camera.rotation._onChangeCallback = onRotation;
    camera.quaternion._onChangeCallback = onQuaternion;
  }
  camera.matrix.copy(snapshot.matrix);
  camera.matrixWorld.copy(snapshot.matrixWorld);
  camera.matrixWorldInverse.copy(snapshot.matrixWorldInverse);
  camera.projectionMatrix.copy(snapshot.projectionMatrix);
  camera.projectionMatrixInverse.copy(snapshot.projectionMatrixInverse);
  camera.fov = snapshot.fov;
  camera.aspect = snapshot.aspect;
  camera.near = snapshot.near;
  camera.far = snapshot.far;
  camera.zoom = snapshot.zoom;
}

/**
 * Save `camera` into `snapshot`, then give it `view`'s pose and lens (and
 * `aspect`, the frame's shape). Its layers stay its own.
 */
export function lendView(
  camera: THREE.PerspectiveCamera,
  view: THREE.PerspectiveCamera,
  aspect: number,
  snapshot: CameraSnapshot,
): void {
  saveCamera(camera, snapshot);
  camera.position.copy(view.position);
  camera.quaternion.copy(view.quaternion);
  camera.fov = view.fov;
  camera.aspect = aspect;
  camera.near = view.near;
  camera.far = view.far;
  camera.zoom = 1;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
}
