/**
 * instancePoolSupport.ts — the block / option types and the pure helpers
 * (capacity rounding, instance bounds, geometry copy, upload ranges) behind
 * `InstancePool`, split from instancePool.ts. Pure three: no React.
 */
import * as THREE from 'three';

/** One contributing layer's instances, packed. */
export interface PoolBlockInput {
  /** Orders blocks: the treadmill segment id (higher = further downstream). */
  ordinal: number;
  /** 16 floats per instance, column-major, in the pool's (host's) space. */
  matrices: Float32Array;
  /** 3 floats per instance (linear RGB); null = white. */
  colors: Float32Array | null;
  /** Per-instance attributes the pool declares (`attributes`), itemSize floats per instance; missing = 0. */
  attributes?: Readonly<Record<string, Float32Array>> | null | undefined;
}

export interface PoolBlock {
  readonly token: number;
  readonly ordinal: number;
  start: number;
  readonly count: number;
  readonly matrices: Float32Array;
  readonly colors: Float32Array | null;
  readonly attributes: Readonly<Record<string, Float32Array>> | null;
  readonly sphere: THREE.Sphere;
  visible: boolean;
}

export interface InstancePoolOptions {
  key: string;
  geometry: THREE.BufferGeometry;
  /** True when the pool may dispose `geometry`'s attributes (it built them). */
  ownsGeometry: boolean;
  material: THREE.Material;
  ownsMaterial: boolean;
  colors: boolean;
  castShadow: boolean;
  receiveShadow: boolean;
  /** `mesh.renderOrder`: a transparent kind that must draw after the water (sun shafts, foam). */
  renderOrder?: number | undefined;
  /**
   * Per-instance attributes beyond the matrix and colour that the material
   * reads (name → itemSize), e.g. a critter's wing-flap phase.
   */
  attributes?: Readonly<Record<string, number>> | undefined;
  /** Called when growth swaps the mesh: remove `previous` from the scene, add `next`. */
  onReplace?: (previous: THREE.InstancedMesh, next: THREE.InstancedMesh) => void;
  /** Initial capacity (rounded up to CAPACITY_STEP). */
  capacity?: number;
}

/** Rank offset that puts every segment behind the focus after every segment ahead of it. */
export const BEHIND = 1e9;

/** Capacities are multiples of this, so a pool grows in a few steps. */
export const CAPACITY_STEP = 64;

const _matrix = new THREE.Matrix4();
const _sphere = new THREE.Sphere();

/** Capacity for at least `n` instances. */
export function roundCapacity(n: number): number {
  return Math.max(CAPACITY_STEP, Math.ceil(n / CAPACITY_STEP) * CAPACITY_STEP);
}

/**
 * Bounding sphere of `count` instances of a geometry whose own bounding
 * sphere is `local`: each instance's sphere is `local` moved by its matrix and
 * scaled by its largest axis scale.
 */
export function instancesBoundingSphere(
  local: THREE.Sphere,
  matrices: Float32Array,
  count: number,
  target: THREE.Sphere,
): THREE.Sphere {
  target.makeEmpty();
  for (let i = 0; i < count; i += 1) {
    _matrix.fromArray(matrices, i * 16);
    _sphere.copy(local).applyMatrix4(_matrix);
    if (target.isEmpty()) target.copy(_sphere);
    else target.union(_sphere);
  }
  return target;
}

/**
 * Instanced copy of `source` for a pool: shares the attributes when the pool
 * owns them, clones them otherwise (disposing a geometry frees its
 * attributes' GL buffers, which must not reach a geometry someone else draws).
 */
export function poolGeometry(source: THREE.BufferGeometry, owned: boolean): THREE.InstancedBufferGeometry {
  const geometry = new THREE.InstancedBufferGeometry();
  const index = source.getIndex();
  if (index) geometry.setIndex(owned ? index : index.clone());
  for (const [name, attribute] of Object.entries(source.attributes)) {
    geometry.setAttribute(name, owned ? attribute : attribute.clone());
  }
  for (const group of source.groups) geometry.addGroup(group.start, group.count, group.materialIndex);
  geometry.setDrawRange(source.drawRange.start, source.drawRange.count);
  if (!source.boundingSphere) source.computeBoundingSphere();
  geometry.boundingSphere = source.boundingSphere ? source.boundingSphere.clone() : new THREE.Sphere();
  geometry.instanceCount = 0;
  geometry.name = `pool:${source.name || source.type}`;
  return geometry;
}

export interface RendererLike {
  isWebGPURenderer?: boolean;
}

/** Add slots [from, to) to `attribute`'s pending upload, as one range with whatever is still pending. */
export function markRange(attribute: THREE.BufferAttribute, from: number, to: number, itemSize: number): void {
  let start = from * itemSize;
  let end = to * itemSize;
  for (const range of attribute.updateRanges) {
    start = Math.min(start, range.start);
    end = Math.max(end, range.start + range.count);
  }
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(start, end - start);
  attribute.needsUpdate = true;
}

/**
 * `userData` key a mesh counts its own instance moves under, for temporal AA
 * (`postProcessing/temporal/objectMotion.ts`). A pool re-uploads its matrices when
 * it re-sorts them, with nothing moving, so the attribute's version would say
 * "moved" for a still forest.
 */
export const INSTANCES_MOVED = 'instancesMoved';

/** One more frame in which `mesh`'s instances moved in the world. */
export function countInstanceMove(mesh: THREE.InstancedMesh): void {
  mesh.userData[INSTANCES_MOVED] = ((mesh.userData[INSTANCES_MOVED] as number | undefined) ?? 0) + 1;
}
