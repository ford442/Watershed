/**
 * instancePoolTypes.ts — the pool vocabulary shared by InstancePools.tsx (the
 * React side) and InstancePoolRegistry.ts: a pool kind, an instance, and the
 * packed block layout. Split from InstancePools.tsx.
 */
import * as THREE from 'three';
import type { RootState } from '@react-three/fiber';

/** What a pool kind is, independent of the segment that contributes to it. */
export interface PoolSpec {
  /** Stable id of the kind; the layer's `variant` is appended to make the pool key. */
  readonly id: string;
  readonly castShadow?: boolean;
  readonly receiveShadow?: boolean;
  /** Per-instance colour (`instanceColor`). */
  readonly colors?: boolean;
  /** `mesh.renderOrder` (a transparent kind that must draw after the water). */
  readonly renderOrder?: number;
  /** Per-instance attributes the material reads besides matrix and colour (name → itemSize). */
  readonly attributes?: Readonly<Record<string, number>>;
  /** Once per frame per pool, before the upload: uniforms such as wind time. */
  readonly frame?: (material: THREE.Material, state: RootState) => void;
}

/**
 * A better mesh for a pool, arriving after the pool exists (#597 D.1): an authored pack mesh
 * that replaces the primitive the pool was created with. The registry asks once per frame until
 * `resolve` answers, then swaps the pool's geometry in place — same blocks, same order, no
 * React remount. `resolve` must return a geometry with the template's attribute layout (names,
 * item sizes, float storage), so the swap reuses every program the primitive compiled.
 */
export interface PoolGeometryUpgrade {
  /** Joins the pool key: a pool with an upgrade never shares with one without. */
  readonly id: string;
  /** The replacement for `template` (the pool's current base geometry) once ready, else null. Owned by the pool. */
  resolve(template: THREE.BufferGeometry): THREE.BufferGeometry | null;
}

/** One instance, in the layer's local space (the same props drei's `<Instance>` took). */
export interface PooledItem {
  position: THREE.Vector3;
  rotation?: THREE.Euler | null;
  quaternion?: THREE.Quaternion | null;
  scale?: THREE.Vector3 | number | null;
  color?: THREE.Color | null;
  /** Values for the spec's `attributes` (a number for itemSize 1); missing = 0. */
  attributes?: Readonly<Record<string, number | readonly number[]>>;
}

/** A shared object (not disposed by the pool) or a factory (the pool owns the result). */
export type PoolAsset<T> = T | (() => T);

export interface PackedItems {
  matrices: Float32Array;
  colors: Float32Array | null;
  attributes?: Record<string, Float32Array> | null;
}

const _position = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _matrix = new THREE.Matrix4();

/** Pack items into the pool's block layout (16 floats per matrix, 3 per colour, itemSize per attribute). */
export function packPooledItems(
  items: readonly PooledItem[],
  withColors: boolean,
  attributeSizes?: Readonly<Record<string, number>>,
): PackedItems {
  const matrices = new Float32Array(items.length * 16);
  const colors = withColors ? new Float32Array(items.length * 3) : null;
  let attributes: Record<string, Float32Array> | null = null;
  if (attributeSizes) {
    attributes = {};
    for (const [name, size] of Object.entries(attributeSizes)) {
      const array = new Float32Array(items.length * size);
      items.forEach((item, i) => {
        const value = item.attributes?.[name];
        if (typeof value === 'number') array[i * size] = value;
        else if (value) array.set(value.slice(0, size), i * size);
      });
      attributes[name] = array;
    }
  }
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    _position.copy(item.position);
    if (item.quaternion) _quaternion.copy(item.quaternion);
    else if (item.rotation) _quaternion.setFromEuler(item.rotation);
    else _quaternion.identity();
    const s = item.scale;
    if (typeof s === 'number') _scale.setScalar(s);
    else if (s) _scale.copy(s);
    else _scale.set(1, 1, 1);
    _matrix.compose(_position, _quaternion, _scale).toArray(matrices, i * 16);
    if (colors) {
      const c = item.color;
      colors[i * 3] = c ? c.r : 1;
      colors[i * 3 + 1] = c ? c.g : 1;
      colors[i * 3 + 2] = c ? c.b : 1;
    }
  }
  return { matrices, colors, attributes };
}

/** A block its layer rewrites: write `matrices` / `colors` (layer space), then `commit`. */
export interface DynamicBlock {
  /** 16 floats per instance, column-major, in the layer's (anchor's) space. */
  readonly matrices: Float32Array;
  /** 3 floats per instance, or null when the spec has no colours. */
  readonly colors: Float32Array | null;
  /** The spec's `attributes`, itemSize floats per instance. */
  readonly attributes: Readonly<Record<string, Float32Array>>;
  commit(): void;
  release(): void;
}
