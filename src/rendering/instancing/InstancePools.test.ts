import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { RootState } from '@react-three/fiber';
import { packPooledItems, type PoolSpec } from './instancePoolTypes';
import { EMPTY_POOL_GRACE_FRAMES, InstancePoolRegistry, fogFarDistance } from './InstancePoolRegistry';

const STATE = { camera: new THREE.PerspectiveCamera(), scene: new THREE.Scene() } as unknown as RootState;

function anchorIn(parent: THREE.Object3D): THREE.Group {
  const anchor = new THREE.Group();
  parent.add(anchor);
  return anchor;
}

function setup(spec: Partial<PoolSpec> = {}) {
  const scene = new THREE.Scene();
  const registry = new InstancePoolRegistry();
  scene.add(registry.group);
  const geometry = vi.fn(() => new THREE.BoxGeometry());
  const material = vi.fn(() => new THREE.MeshBasicMaterial());
  const fullSpec: PoolSpec = { id: 'kind', colors: true, ...spec };
  const register = (anchor: THREE.Object3D, ordinal: number, xs: number[], key = 'kind:a') =>
    registry.register({
      key,
      spec: fullSpec,
      geometry,
      material,
      ordinal,
      anchor,
      packed: packPooledItems(xs.map((x) => ({ position: new THREE.Vector3(x, 0, 0) })), true),
    });
  return { scene, registry, register, geometry, material };
}

describe('InstancePoolRegistry (#595 B.1)', () => {
  it('builds a pool once per key from the first layer’s factories', () => {
    const { scene, registry, register, geometry, material } = setup();
    register(anchorIn(scene), 1, [1]);
    register(anchorIn(scene), 2, [2, 2]);
    register(anchorIn(scene), 2, [3], 'kind:b');
    expect(registry.poolCount).toBe(2);
    expect(geometry).toHaveBeenCalledTimes(2);
    expect(material).toHaveBeenCalledTimes(2);
    expect(registry.getPool('kind:a')!.size).toBe(3);
    expect(registry.group.children).toHaveLength(2);
  });

  it('follows each anchor’s visible chain once per frame', () => {
    const { scene, registry, register } = setup();
    const parent = new THREE.Group();
    scene.add(parent);
    register(anchorIn(parent), 1, [7]);
    const pool = registry.getPool('kind:a')!;
    parent.visible = false;
    registry.frame(STATE);
    expect(pool.mesh.instanceMatrix.array[12]).toBe(0);
    parent.visible = true;
    registry.frame(STATE);
    expect(pool.mesh.instanceMatrix.array[12]).toBe(7);
  });

  it('releases a block once, and disposes a pool only after it stays empty', () => {
    const { scene, registry, register } = setup();
    const release = register(anchorIn(scene), 1, [1]);
    const pool = registry.getPool('kind:a')!;
    const dispose = vi.spyOn(pool, 'dispose');
    release();
    release();
    expect(pool.size).toBe(0);
    for (let i = 0; i < EMPTY_POOL_GRACE_FRAMES; i += 1) registry.frame(STATE);
    expect(dispose).not.toHaveBeenCalled();
    registry.frame(STATE);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(registry.poolCount).toBe(0);
    expect(registry.group.children).toHaveLength(0);
  });

  it('runs the spec’s frame hook once per non-empty pool', () => {
    const frame = vi.fn();
    const { scene, registry, register } = setup({ frame });
    register(anchorIn(scene), 1, [1]);
    register(anchorIn(scene), 2, [2]);
    registry.frame(STATE);
    expect(frame).toHaveBeenCalledTimes(1);
    expect(frame.mock.calls[0]![0]).toBe(registry.getPool('kind:a')!.material);
  });

  it('moves a layer’s instances from its anchor’s space into the host’s', () => {
    const { scene, registry, register } = setup();
    const parent = new THREE.Group();
    parent.position.set(100, 0, 0);
    scene.add(parent);
    registry.group.position.set(10, 0, 0);
    register(anchorIn(parent), 1, [1]);
    // World x = 100 + 1; in the host group (at x = 10) that is 91.
    expect(registry.getPool('kind:a')!.mesh.instanceMatrix.array[12]).toBeCloseTo(91);
  });

  it('moves the focus to the segment the camera is in, with hysteresis', () => {
    const { scene, registry, register } = setup();
    register(anchorIn(scene), 1, [0]);
    register(anchorIn(scene), 2, [10]);
    const pool = registry.getPool('kind:a')!;
    const camera = new THREE.PerspectiveCamera();
    const state = { camera, scene: new THREE.Scene() } as unknown as RootState;
    camera.position.set(0, 0, 0);
    registry.frame(state);
    expect(pool.mesh.instanceMatrix.array[12]).toBe(0);
    // Only just nearer to segment 2: the focus stays.
    camera.position.set(5.5, 0, 0);
    registry.frame(state);
    expect(pool.mesh.instanceMatrix.array[12]).toBe(0);
    camera.position.set(10, 0, 0);
    registry.frame(state);
    expect(pool.mesh.instanceMatrix.array[12]).toBe(10);
  });

  it('gives a dynamic layer a block it rewrites, moved into host space and flushed on commit', () => {
    const { scene, registry } = setup();
    const parent = new THREE.Group();
    parent.position.set(100, 0, 0);
    scene.add(parent);
    const anchor = anchorIn(parent);
    const spec: PoolSpec = { id: 'bird', colors: true };
    const block = registry.registerDynamic({
      key: 'bird',
      spec,
      geometry: () => new THREE.BoxGeometry(),
      material: () => new THREE.MeshBasicMaterial(),
      ordinal: 1,
      count: 2,
      anchor,
    });
    const pool = registry.getPool('bird')!;
    // Scale 0 at the layer's origin until the first commit: nothing drawn, finite bounds.
    expect(pool.mesh.instanceMatrix.array[0]).toBe(0);
    expect(pool.mesh.instanceMatrix.array[12]).toBeCloseTo(100);
    expect(Number.isFinite(pool.nearestOrdinal(new THREE.Vector3())!.distance)).toBe(true);
    new THREE.Matrix4().makeTranslation(3, 0, 0).toArray(block.matrices, 16);
    block.colors![3] = 0.25;
    block.commit();
    expect(pool.mesh.instanceMatrix.array[16 + 12]).toBeCloseTo(103);
    expect(pool.mesh.instanceColor!.array[3]).toBe(0.25);
    expect(pool.mesh.instanceMatrix.updateRanges).toHaveLength(1);
    block.release();
    block.commit();
    expect(pool.size).toBe(0);
  });

  it('packs and commits a spec’s extra attributes', () => {
    const packed = packPooledItems(
      [{ position: new THREE.Vector3(), attributes: { phase: 0.5, dir: [1, 2] } }, { position: new THREE.Vector3() }],
      false,
      { phase: 1, dir: 2 },
    );
    expect(Array.from(packed.attributes!['phase']!)).toEqual([0.5, 0]);
    expect(Array.from(packed.attributes!['dir']!)).toEqual([1, 2, 0, 0]);
    const { scene, registry } = setup();
    const block = registry.registerDynamic({
      key: 'fly',
      spec: { id: 'fly', attributes: { phase: 1 } },
      geometry: () => new THREE.BoxGeometry(),
      material: () => new THREE.MeshBasicMaterial(),
      ordinal: 1,
      count: 2,
      anchor: anchorIn(scene),
    });
    block.attributes['phase']![1] = 0.75;
    block.commit();
    const phase = registry.getPool('fly')!.mesh.geometry.getAttribute('phase') as THREE.InstancedBufferAttribute;
    expect(phase.array[1]).toBe(0.75);
    expect(phase.updateRanges).toHaveLength(1);
  });

  it('passes the spec’s render order to the pool mesh', () => {
    const { scene, registry, register } = setup({ renderOrder: 1 });
    register(anchorIn(scene), 1, [1]);
    expect(registry.getPool('kind:a')!.mesh.renderOrder).toBe(1);
  });

  it('reads the view distance off the scene fog', () => {
    expect(fogFarDistance(null)).toBe(Infinity);
    expect(fogFarDistance(new THREE.Fog(0, 10, 220))).toBe(220);
    expect(fogFarDistance(new THREE.FogExp2(0, 0.01))).toBeCloseTo(262.8, 0);
  });

  it('packs scale as a number or a vector, rotation as Euler or quaternion, and white for no colour', () => {
    const packed = packPooledItems(
      [
        { position: new THREE.Vector3(1, 2, 3), scale: 2, rotation: new THREE.Euler(0, Math.PI / 2, 0) },
        {
          position: new THREE.Vector3(),
          scale: new THREE.Vector3(1, 3, 1),
          quaternion: new THREE.Quaternion(),
          color: new THREE.Color(0.5, 0, 0),
        },
      ],
      true,
    );
    const m = new THREE.Matrix4().fromArray(packed.matrices, 0);
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    m.decompose(p, q, s);
    expect(p.toArray()).toEqual([1, 2, 3]);
    expect(s.x).toBeCloseTo(2);
    expect(new THREE.Euler().setFromQuaternion(q).y).toBeCloseTo(Math.PI / 2);
    expect(packed.matrices[16 + 5]).toBeCloseTo(3);
    expect(Array.from(packed.colors!)).toEqual([1, 1, 1, 0.5, 0, 0]);
  });
});
