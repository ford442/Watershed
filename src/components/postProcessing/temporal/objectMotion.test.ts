import * as THREE from 'three';
import { INSTANCES_MOVED, countInstanceMove } from '../../../rendering/instancing/instancePoolSupport';
import { MOVED_INSTANCES_REACTIVE, ObjectMotion, REACTIVE_ELEMENT } from './objectMotion';

/** A camera thousands of metres down the river, as it is by the end of a run. */
const cameraAt = (step: number) =>
  new THREE.Matrix4().makeRotationY(0.4 + step * 0.02).setPosition(1200 + step * 0.5, -640 - step * 0.1, -8200 - step);
const viewOf = (world: THREE.Matrix4) => world.clone().invert();

function rig() {
  const motion = new ObjectMotion();
  let frame = -1;
  let previous = cameraAt(0);
  return {
    motion,
    next() {
      frame += 1;
      const now = cameraAt(frame);
      motion.begin(frame, now, viewOf(previous));
      const before = previous;
      previous = now;
      return { now, before };
    },
  };
}

const placed = (object: THREE.Object3D) => {
  object.updateMatrixWorld();
  return object;
};

describe('ObjectMotion', () => {
  it('takes a point of a moving object back to where it was in the previous view', () => {
    const r = rig();
    const mesh = new THREE.Mesh();
    mesh.position.set(1190, -645, -8230);
    r.next();
    r.motion.matrixFor(placed(mesh));

    const local = new THREE.Vector3(0.7, -0.3, 1.1);
    const wasAt = local.clone().applyMatrix4(mesh.matrixWorld);
    mesh.position.x += 0.6;
    mesh.rotation.y = 0.3;
    placed(mesh);
    const { now, before } = r.next();
    const viewNow = local.clone().applyMatrix4(mesh.matrixWorld).applyMatrix4(viewOf(now));
    const got = viewNow.applyMatrix4(r.motion.matrixFor(mesh));
    expect(got.distanceTo(wasAt.applyMatrix4(viewOf(before)))).toBeLessThan(1e-6);
  });

  it('gives everything that stood still the camera delta', () => {
    const r = rig();
    const mesh = placed(new THREE.Mesh());
    r.next();
    r.motion.matrixFor(mesh);
    r.next();
    expect(r.motion.matrixFor(mesh).equals(r.motion.cameraDelta)).toBe(true);
  });

  it('answers the same twice in a frame, and treats an object back from a cull as still', () => {
    const r = rig();
    const mesh = new THREE.Mesh();
    r.next();
    r.motion.matrixFor(placed(mesh));
    mesh.position.x = 2;
    placed(mesh);
    r.next();
    const first = r.motion.matrixFor(mesh).clone();
    expect(r.motion.matrixFor(mesh).equals(first)).toBe(true);
    expect(first.equals(r.motion.cameraDelta)).toBe(false);

    r.next();
    r.next();
    mesh.position.x = 40;
    expect(r.motion.matrixFor(placed(mesh)).equals(r.motion.cameraDelta)).toBe(true);
  });

  it('survives a collapsed object', () => {
    const r = rig();
    const mesh = new THREE.Mesh();
    r.next();
    r.motion.matrixFor(placed(mesh));
    mesh.scale.setScalar(0);
    r.next();
    expect(r.motion.matrixFor(placed(mesh)).elements.every(Number.isFinite)).toBe(true);
  });

  it('marks instances reactive in the frame they move: a pool by its count, any other mesh by its upload', () => {
    const r = rig();
    const pool = new THREE.InstancedMesh(new THREE.BufferGeometry(), new THREE.Material(), 2);
    pool.userData[INSTANCES_MOVED] = 0;
    const plain = new THREE.InstancedMesh(new THREE.BufferGeometry(), new THREE.Material(), 2);
    const reactive = () => [pool, plain].map((m) => r.motion.matrixFor(m).elements[REACTIVE_ELEMENT]);
    r.next();
    expect(reactive()).toEqual([0, 0]);

    // A re-sort uploads both; only the plain mesh has nothing better to go by.
    pool.instanceMatrix.needsUpdate = true;
    plain.instanceMatrix.needsUpdate = true;
    r.next();
    expect(reactive()).toEqual([0, MOVED_INSTANCES_REACTIVE]);

    countInstanceMove(pool);
    r.next();
    expect(reactive()).toEqual([MOVED_INSTANCES_REACTIVE, 0]);
    r.next();
    expect(reactive()).toEqual([0, 0]);
  });
});
