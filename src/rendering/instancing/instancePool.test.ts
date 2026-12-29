import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { InstancePool } from './instancePool';
import { CAPACITY_STEP, INSTANCES_MOVED, instancesBoundingSphere, roundCapacity } from './instancePoolSupport';

/** One instance per x, translated there, so a slot's x says whose it is. */
function block(...xs: number[]): Float32Array {
  const out = new Float32Array(xs.length * 16);
  xs.forEach((x, i) => new THREE.Matrix4().makeTranslation(x, 0, 0).toArray(out, i * 16));
  return out;
}

function pool(options: Partial<ConstructorParameters<typeof InstancePool>[0]> = {}) {
  return new InstancePool({
    key: 'test',
    geometry: new THREE.BoxGeometry(1, 1, 1),
    ownsGeometry: true,
    material: new THREE.MeshBasicMaterial(),
    ownsMaterial: true,
    colors: true,
    castShadow: true,
    receiveShadow: false,
    ...options,
  });
}

/** The x translation of each used slot, in order. */
function slotsX(p: InstancePool): number[] {
  const a = p.mesh.instanceMatrix.array;
  return Array.from({ length: p.size }, (_, i) => a[i * 16 + 12]!);
}

/** A camera at `z` looking down −Z. */
function camera(z: number, far = 50): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(60, 1, 0.1, far);
  cam.position.set(0, 0, z);
  cam.updateMatrixWorld(true);
  return cam;
}

describe('instancePool (#595 B.1)', () => {
  it('rounds capacity up to whole steps', () => {
    expect(roundCapacity(1)).toBe(CAPACITY_STEP);
    expect(roundCapacity(CAPACITY_STEP + 1)).toBe(CAPACITY_STEP * 2);
  });

  it('keeps blocks contiguous, oldest first before a focus, and compacts on remove', () => {
    const p = pool();
    const a = p.add({ ordinal: 3, matrices: block(3, 3), colors: null });
    p.add({ ordinal: 1, matrices: block(1), colors: null });
    p.add({ ordinal: 2, matrices: block(2, 2, 2), colors: null });
    expect(slotsX(p)).toEqual([1, 2, 2, 2, 3, 3]);
    p.remove(a);
    expect(slotsX(p)).toEqual([1, 2, 2, 2]);
    // The vacated tail is degenerate again.
    expect(Array.from(p.mesh.instanceMatrix.array.slice(4 * 16, 6 * 16)).every((v) => v === 0)).toBe(true);
  });

  it('lays blocks out from the focus: it, the segments ahead nearest first, then the ones behind', () => {
    const p = pool();
    for (const o of [1, 2, 3, 4, 5]) p.add({ ordinal: o, matrices: block(o), colors: null });
    p.setFocus(3);
    expect(slotsX(p)).toEqual([3, 4, 5, 2, 1]);
    // New blocks join in camera order.
    p.add({ ordinal: 6, matrices: block(6), colors: null });
    expect(slotsX(p)).toEqual([3, 4, 5, 6, 2, 1]);
  });

  it('writes each block’s colours beside its matrices and white where a block has none', () => {
    const p = pool();
    p.add({ ordinal: 2, matrices: block(2), colors: new Float32Array([0.5, 0.25, 0]) });
    p.add({ ordinal: 1, matrices: block(1), colors: null });
    expect(Array.from(p.mesh.instanceColor!.array.slice(0, 6))).toEqual([1, 1, 1, 0.5, 0.25, 0]);
  });

  it('grows into a new mesh and keeps every instance', () => {
    const onReplace = vi.fn();
    const p = pool({ onReplace });
    const first = p.mesh;
    const xs = Array.from({ length: CAPACITY_STEP }, (_, i) => i);
    p.add({ ordinal: 0, matrices: block(...xs), colors: null });
    expect(p.mesh).toBe(first);
    p.add({ ordinal: 1, matrices: block(-1), colors: null });
    expect(p.mesh).not.toBe(first);
    expect(onReplace).toHaveBeenCalledWith(first, p.mesh);
    expect(p.capacity).toBeGreaterThan(CAPACITY_STEP);
    expect(slotsX(p)).toEqual([...xs, -1]);
  });

  it('zeroes a hidden block in place and restores it when shown', () => {
    const p = pool();
    const t = p.add({ ordinal: 1, matrices: block(5), colors: null });
    p.setVisible(t, false);
    expect(Array.from(p.mesh.instanceMatrix.array.slice(0, 16)).every((v) => v === 0)).toBe(true);
    p.setVisible(t, true);
    expect(p.mesh.instanceMatrix.array[12]).toBe(5);
  });

  it('flushes one ranged upload covering what changed', () => {
    const p = pool();
    p.add({ ordinal: 1, matrices: block(1), colors: null });
    p.flush();
    // What the renderer does once it has uploaded the ranges.
    p.mesh.instanceMatrix.clearUpdateRanges();
    const version = p.mesh.instanceMatrix.version;
    p.add({ ordinal: 2, matrices: block(2, 2), colors: null });
    p.flush();
    expect(p.mesh.instanceMatrix.version).toBe(version + 1);
    expect(p.mesh.instanceMatrix.updateRanges).toEqual([{ start: 16, count: 32 }]);
  });

  it('merges a flush with a range the renderer has not uploaded yet, never dropping it', () => {
    const p = pool();
    p.add({ ordinal: 1, matrices: block(1), colors: null });
    p.add({ ordinal: 2, matrices: block(2), colors: null });
    p.add({ ordinal: 3, matrices: block(3), colors: null });
    p.flush();
    p.mesh.instanceMatrix.clearUpdateRanges();
    const t1 = p.add({ ordinal: 4, matrices: block(4), colors: null });
    p.flush();
    p.update(t1, block(40));
    p.flush();
    // Both flushes' slots, as one range.
    expect(p.mesh.instanceMatrix.updateRanges).toEqual([{ start: 48, count: 16 }]);
    p.setVisible(p.add({ ordinal: 0, matrices: block(0), colors: null }), true);
    p.flush();
    expect(p.mesh.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 80 }]);
  });

  it('rewrites a block in place on update and re-bounds it', () => {
    const p = pool();
    p.add({ ordinal: 1, matrices: block(1), colors: null });
    const t = p.add({ ordinal: 2, matrices: block(2, 2), colors: new Float32Array(6).fill(0.5) });
    p.update(t, block(20, 30), new Float32Array([1, 0, 0, 0, 1, 0]));
    expect(slotsX(p)).toEqual([1, 20, 30]);
    expect(Array.from(p.mesh.instanceColor!.array.slice(3, 9))).toEqual([1, 0, 0, 0, 1, 0]);
    p.flush();
    expect(p.mesh.boundingSphere!.containsPoint(new THREE.Vector3(30, 0, 0))).toBe(true);
    // A hidden block keeps the new matrices for when it is shown.
    p.setVisible(t, false);
    p.update(t, block(5, 6));
    expect(slotsX(p)).toEqual([1, 0, 0]);
    p.setVisible(t, true);
    expect(slotsX(p)).toEqual([1, 5, 6]);
  });

  it('counts a move only when instances moved: not a mount, a re-sort or the same matrices again (#669 A)', () => {
    const p = pool();
    const moves = () => p.mesh.userData[INSTANCES_MOVED];
    const logs = p.add({ ordinal: 2, matrices: block(5, 6), colors: null });
    p.add({ ordinal: 1, matrices: block(1), colors: null });
    p.update(logs, block(5, 6), null);
    expect(moves()).toBe(0);
    p.update(logs, block(5, 7), null);
    expect(moves()).toBe(1);
  });

  it('carries extra per-instance attributes beside the matrices, through removal and growth', () => {
    const p = pool({ attributes: { phase: 1 } });
    const phase = () => p.mesh.geometry.getAttribute('phase') as THREE.InstancedBufferAttribute;
    const a = p.add({ ordinal: 1, matrices: block(1, 1), colors: null, attributes: { phase: new Float32Array([0.1, 0.2]) } });
    p.add({ ordinal: 2, matrices: block(2), colors: null, attributes: { phase: new Float32Array([0.3]) } });
    p.add({ ordinal: 3, matrices: block(3), colors: null });
    expect(Array.from(phase().array.slice(0, 4))).toEqual([0.1, 0.2, 0.3, 0].map(Math.fround));
    p.remove(a);
    expect(Array.from(phase().array.slice(0, 3))).toEqual([0.3, 0, 0].map(Math.fround));
    // Growth: a new mesh with its own geometry over the same base attributes; the old one's extras are freed.
    const before = p.mesh.geometry;
    const position = before.getAttribute('position');
    const disposed = vi.fn();
    before.addEventListener('dispose', disposed);
    p.add({ ordinal: 4, matrices: block(...Array.from({ length: CAPACITY_STEP }, () => 4)), colors: null });
    expect(p.mesh.geometry).not.toBe(before);
    expect(p.mesh.geometry.getAttribute('position')).toBe(position);
    expect(disposed).toHaveBeenCalledTimes(1);
    expect(before.getAttribute('position')).toBeUndefined();
    expect(phase().count).toBe(p.capacity);
    expect(phase().array[0]).toBeCloseTo(0.3);
    // A dynamic update rewrites them too.
    const t = p.add({ ordinal: 5, matrices: block(5), colors: null, attributes: { phase: new Float32Array(1) } });
    p.update(t, block(5), null, { phase: new Float32Array([0.9]) });
    expect(phase().array[p.size - 1]).toBeCloseTo(0.9);
  });

  it('carries the render order onto every mesh it builds', () => {
    const p = pool({ renderOrder: 2 });
    expect(p.mesh.renderOrder).toBe(2);
    p.add({ ordinal: 0, matrices: block(...Array.from({ length: CAPACITY_STEP + 1 }, (_, i) => i)), colors: null });
    expect(p.mesh.renderOrder).toBe(2);
  });

  it('bounds the mesh by its visible blocks and hides an empty pool', () => {
    const p = pool();
    p.flush();
    expect(p.mesh.visible).toBe(false);
    const t = p.add({ ordinal: 1, matrices: block(10), colors: null });
    p.flush();
    expect(p.mesh.visible).toBe(true);
    expect(p.mesh.boundingSphere!.center.x).toBeCloseTo(10);
    p.setVisible(t, false);
    p.flush();
    expect(p.mesh.boundingSphere!.isEmpty()).toBe(true);
  });

  it('draws the prefix up to the last block in camera order that the camera sees', () => {
    const p = pool();
    // Ordinal = distance down −Z, as on the treadmill.
    const at = (z: number) => new THREE.Matrix4().makeTranslation(0, 0, z).toArray(new Float32Array(16)) as Float32Array;
    p.add({ ordinal: 1, matrices: at(-10), colors: null });
    p.add({ ordinal: 2, matrices: at(-20), colors: null });
    p.add({ ordinal: 3, matrices: at(-30), colors: null });
    p.flush();
    p.mesh.updateMatrixWorld(true);
    p.setFocus(1);
    expect(p.drawCountFor(camera(0))).toBe(3);
    // In segment 2 looking downstream: 2, 3 drawn; 1 (behind, last in order) is not.
    p.setFocus(2);
    expect(p.drawCountFor(camera(-15))).toBe(2);
    // Past everything.
    expect(p.drawCountFor(camera(-40))).toBe(0);
  });

  it('drops blocks past the view distance from the eye', () => {
    const p = pool();
    const at = (z: number) => new THREE.Matrix4().makeTranslation(0, 0, z).toArray(new Float32Array(16)) as Float32Array;
    p.add({ ordinal: 1, matrices: at(-10), colors: null });
    p.add({ ordinal: 2, matrices: at(-30), colors: null });
    p.flush();
    p.mesh.updateMatrixWorld(true);
    p.setFocus(1);
    p.setView(new THREE.Vector3(0, 0, 0), 20);
    expect(p.drawCountFor(camera(0))).toBe(1);
    p.setView(new THREE.Vector3(0, 0, 0), Infinity);
    expect(p.drawCountFor(camera(0))).toBe(2);
  });

  it('reports the nearest visible block’s ordinal', () => {
    const p = pool();
    const t = p.add({ ordinal: 4, matrices: block(0), colors: null });
    p.add({ ordinal: 5, matrices: block(50), colors: null });
    expect(p.nearestOrdinal(new THREE.Vector3(1, 0, 0))!.ordinal).toBe(4);
    p.setVisible(t, false);
    expect(p.nearestOrdinal(new THREE.Vector3(1, 0, 0))!.ordinal).toBe(5);
  });

  it('sets the drawn count through mesh.count on WebGL and geometry.instanceCount on the node renderer', () => {
    const p = pool();
    p.add({ ordinal: 1, matrices: new THREE.Matrix4().makeTranslation(0, 0, -10).toArray(new Float32Array(16)) as Float32Array, colors: null });
    p.flush();
    p.mesh.updateMatrixWorld(true);
    const capacity = p.capacity;
    p.cull({ isWebGPURenderer: true }, camera(0));
    expect(p.mesh.count).toBe(capacity);
    expect((p.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount).toBe(1);
    p.cull({}, camera(-40));
    expect(p.mesh.count).toBe(0);
  });

  it('runs the cull from the mesh’s render and shadow hooks', () => {
    const p = pool();
    const cull = vi.spyOn(p, 'cull');
    const cam = camera(0);
    const shadowCam = camera(5);
    p.mesh.onBeforeRender({} as never, {} as never, cam, p.mesh.geometry, p.material, null as never);
    p.mesh.onBeforeShadow({} as never, {} as never, cam, shadowCam, p.mesh.geometry, p.material, null as never);
    expect(cull.mock.calls.map((c) => c[1])).toEqual([cam, shadowCam]);
  });

  it('bounds instances by the geometry sphere moved and scaled per instance', () => {
    const local = new THREE.Sphere(new THREE.Vector3(), 1);
    const m = new Float32Array(32);
    new THREE.Matrix4().makeTranslation(-5, 0, 0).toArray(m, 0);
    new THREE.Matrix4().compose(new THREE.Vector3(5, 0, 0), new THREE.Quaternion(), new THREE.Vector3(3, 3, 3)).toArray(m, 16);
    const s = instancesBoundingSphere(local, m, 2, new THREE.Sphere());
    expect(s.containsPoint(new THREE.Vector3(-6, 0, 0))).toBe(true);
    expect(s.containsPoint(new THREE.Vector3(8, 0, 0))).toBe(true);
  });

  it('leaves a shared source geometry’s attributes alone when it does not own them', () => {
    const source = new THREE.BoxGeometry(1, 1, 1);
    const p = pool({ geometry: source, ownsGeometry: false });
    expect(p.mesh.geometry.getAttribute('position')).not.toBe(source.getAttribute('position'));
    const owned = pool({ geometry: source, ownsGeometry: true });
    expect(owned.mesh.geometry.getAttribute('position')).toBe(source.getAttribute('position'));
  });
});

describe('instancePool.swapGeometry (#597 D.1)', () => {
  it('draws every block with the new geometry: same slots, same order, a new mesh at the same capacity', () => {
    const replaced: Array<[THREE.InstancedMesh, THREE.InstancedMesh]> = [];
    const p = pool({ onReplace: (a, b) => replaced.push([a, b]) });
    p.add({ ordinal: 1, matrices: block(1, 1), colors: null });
    p.add({ ordinal: 2, matrices: block(2), colors: null });
    const before = p.mesh;
    const oldBase = p.baseGeometry;
    const disposed = vi.fn();
    oldBase.addEventListener('dispose', disposed);

    const sphere = new THREE.SphereGeometry(2, 6, 4);
    expect(p.swapGeometry(sphere, true)).toBe(true);
    expect(p.hasSwappedGeometry).toBe(true);
    expect(replaced).toEqual([[before, p.mesh]]);
    expect(p.capacity).toBe(before.instanceMatrix.count);
    expect(slotsX(p)).toEqual([1, 1, 2]);
    expect(p.baseGeometry.getAttribute('position').count).toBe(sphere.getAttribute('position').count);
    expect(p.mesh.geometry).toBe(p.baseGeometry);
    expect(disposed).toHaveBeenCalledTimes(1);
  });

  it('leaves a pool with extra per-instance attributes alone', () => {
    const p = pool({ attributes: { ringAlpha: 1 } });
    const g = new THREE.SphereGeometry(1, 4, 3);
    expect(p.swapGeometry(g, true)).toBe(false);
    expect(p.hasSwappedGeometry).toBe(false);
  });
});
