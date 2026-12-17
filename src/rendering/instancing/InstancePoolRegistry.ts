/**
 * InstancePoolRegistry.ts — every pool under one host and the blocks registered
 * with them (#595 B.1), split from InstancePools.tsx (the React side).
 */
import * as THREE from 'three';
import type { RootState } from '@react-three/fiber';
import { InstancePool } from './instancePool';
import type { DynamicBlock, PackedItems, PoolAsset, PoolGeometryUpgrade, PoolSpec } from './instancePoolTypes';
import { traceEnd, traceName, traceStart } from '../../debug/trace/traceProbe';

/**
 * #620 B.1: a static block's registration (host-space copy + pool insert, in
 * the mounting segment's layout effects) on the segments row, inside its
 * `segment-mount`; the per-frame flush (visibility, focus, uploads) on main.
 */
const REGISTER_SPAN = traceName('pool-register', 'segments');
const FRAME_SPAN = traceName('instance-pools');
/** #597 D.1: a pool's primitive swapped for its pack mesh (on the frame the pack is ready). */
const SWAP_SPAN = traceName('pool-geometry-swap');

/** Frames a pool may stay empty before it is disposed (a segment remount refills it sooner). */
export const EMPTY_POOL_GRACE_FRAMES = 600;

interface PoolEntry {
  pool: InstancePool;
  spec: PoolSpec;
  emptyFrames: number;
  /** Asked every frame until it answers, then cleared (#597 D.1). */
  upgrade: PoolGeometryUpgrade | null;
}


interface BlockEntry {
  pool: InstancePool;
  token: number;
  anchor: THREE.Object3D;
  visible: boolean;
}

function resolveAsset<T>(asset: PoolAsset<T>): { value: T; owned: boolean } {
  return typeof asset === 'function'
    ? { value: (asset as () => T)(), owned: true }
    : { value: asset, owned: false };
}

function chainVisible(object: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = object; o; o = o.parent) if (!o.visible) return false;
  return true;
}

/** Metres a new segment must be nearer than the current one before the focus moves to it. */
const FOCUS_HYSTERESIS = 2;

/**
 * Distance past which the scene fog leaves nothing but fog colour: `Fog.far`,
 * or where `FogExp2` reaches 99.9 % (`1 − e^{−(ρd)²} = 0.999`). Infinity without fog.
 */
export function fogFarDistance(fog: THREE.Scene['fog']): number {
  if (!fog) return Infinity;
  if ((fog as THREE.Fog).isFog) return (fog as THREE.Fog).far;
  const density = (fog as THREE.FogExp2).density;
  return density > 0 ? Math.sqrt(-Math.log(0.001)) / density : Infinity;
}

const _hostInverse = new THREE.Matrix4();
const _relative = new THREE.Matrix4();
const _instance = new THREE.Matrix4();

/** Every pool under one host, and the blocks registered with them. */
export class InstancePoolRegistry {
  readonly group = new THREE.Group();
  private readonly pools = new Map<string, PoolEntry>();
  private readonly blocks = new Set<BlockEntry>();
  private readonly eye = new THREE.Vector3();
  private focus: number | null = null;

  constructor() {
    this.group.name = 'instance-pools';
  }

  /** Pools alive (diagnostics / tests). */
  get poolCount(): number {
    return this.pools.size;
  }

  getPool(key: string): InstancePool | undefined {
    return this.pools.get(key)?.pool;
  }

  /**
   * Add a block of `packed` instances (in `anchor`'s space) to the pool `key`,
   * creating the pool from the assets if it does not exist. Returns the release.
   */
  register(options: {
    key: string;
    spec: PoolSpec;
    geometry: PoolAsset<THREE.BufferGeometry>;
    material: PoolAsset<THREE.Material>;
    ordinal: number;
    packed: PackedItems;
    anchor: THREE.Object3D;
    /** Used only when this call creates the pool. */
    upgrade?: PoolGeometryUpgrade | null;
  }): () => void {
    const traced = traceStart();
    const entry = this.poolFor(options.key, options.spec, options.geometry, options.material, options.upgrade ?? null);
    const matrices = this.toHostSpace(options.anchor, options.packed.matrices);
    const visible = chainVisible(options.anchor);
    const token = entry.pool.add(
      { ordinal: options.ordinal, matrices, colors: options.packed.colors, attributes: options.packed.attributes },
      visible,
    );
    entry.emptyFrames = 0;
    const block: BlockEntry = { pool: entry.pool, token, anchor: options.anchor, visible };
    this.blocks.add(block);
    traceEnd(REGISTER_SPAN, traced);
    return () => {
      if (!this.blocks.delete(block)) return;
      block.pool.remove(block.token);
    };
  }

  /**
   * A block of `count` instances that its layer rewrites (animated on the
   * CPU). Starts degenerate; `commit` takes `matrices` (and `colors`) from
   * `anchor`'s space into the pool and flushes it.
   */
  registerDynamic(options: {
    key: string;
    spec: PoolSpec;
    geometry: PoolAsset<THREE.BufferGeometry>;
    material: PoolAsset<THREE.Material>;
    ordinal: number;
    count: number;
    anchor: THREE.Object3D;
  }): DynamicBlock {
    const entry = this.poolFor(options.key, options.spec, options.geometry, options.material);
    const withColors = options.spec.colors === true;
    // Scale 0 at the layer's origin until the first commit: draws nothing, and
    // (unlike an all-zero matrix, whose w is 0) bounds to a point.
    const matrices = new Float32Array(options.count * 16);
    for (let i = 15; i < matrices.length; i += 16) matrices[i] = 1;
    const colors = withColors ? new Float32Array(options.count * 3).fill(1) : null;
    const attributes: Record<string, Float32Array> = {};
    for (const [name, size] of Object.entries(options.spec.attributes ?? {})) {
      attributes[name] = new Float32Array(options.count * size);
    }
    const copyAttributes = () => {
      const copy: Record<string, Float32Array> = {};
      for (const [name, array] of Object.entries(attributes)) copy[name] = array.slice();
      return copy;
    };
    const host = new Float32Array(matrices.length);
    const toHost = (anchor: THREE.Object3D) => {
      this.relativeTransform(anchor);
      if (_relative.equals(IDENTITY)) host.set(matrices);
      else for (let i = 0; i < matrices.length; i += 16) _instance.fromArray(matrices, i).premultiply(_relative).toArray(host, i);
      return host;
    };
    const visible = chainVisible(options.anchor);
    const token = entry.pool.add(
      {
        ordinal: options.ordinal,
        matrices: toHost(options.anchor).slice(),
        colors: colors ? colors.slice() : null,
        attributes: copyAttributes(),
      },
      visible,
    );
    entry.emptyFrames = 0;
    const block: BlockEntry = { pool: entry.pool, token, anchor: options.anchor, visible };
    this.blocks.add(block);
    return {
      matrices,
      colors,
      attributes,
      commit: () => {
        if (!this.blocks.has(block)) return;
        block.pool.update(block.token, toHost(block.anchor), colors, attributes);
        block.pool.flush();
      },
      release: () => {
        if (!this.blocks.delete(block)) return;
        block.pool.remove(block.token);
      },
    };
  }

  /**
   * Per frame: block visibility, the camera's segment and view distance, material
   * updates, uploads, empty-pool disposal.
   */
  frame(state: RootState): void {
    const traced = traceStart();
    for (const block of this.blocks) {
      const visible = chainVisible(block.anchor);
      if (visible !== block.visible) {
        block.visible = visible;
        block.pool.setVisible(block.token, visible);
      }
    }
    const eye = this.eyeInHostSpace(state.camera);
    const maxDistance = fogFarDistance(state.scene.fog);
    const focus = this.updateFocus(eye);
    for (const [key, entry] of this.pools) {
      if (entry.upgrade) this.tryUpgrade(entry);
      entry.pool.setView(eye, maxDistance);
      if (focus !== null) entry.pool.setFocus(focus);
      if (entry.pool.size === 0) {
        entry.emptyFrames += 1;
        if (entry.emptyFrames > EMPTY_POOL_GRACE_FRAMES) {
          this.disposePool(key, entry);
          continue;
        }
      } else {
        entry.emptyFrames = 0;
        entry.spec.frame?.(entry.pool.material, state);
      }
      entry.pool.flush();
    }
    traceEnd(FRAME_SPAN, traced);
  }

  dispose(): void {
    for (const [key, entry] of this.pools) this.disposePool(key, entry);
    this.blocks.clear();
  }

  /** The camera's segment: the nearest block's ordinal, kept until another is clearly nearer. */
  private updateFocus(eye: THREE.Vector3): number | null {
    let best: { ordinal: number; distance: number } | null = null;
    let current = Infinity;
    for (const { pool } of this.pools.values()) {
      const near = pool.nearestOrdinal(eye);
      if (!near) continue;
      if (!best || near.distance < best.distance) best = near;
    }
    if (!best) return this.focus;
    if (this.focus !== null && best.ordinal !== this.focus) {
      for (const { pool } of this.pools.values()) {
        const d = pool.distanceToOrdinal(eye, this.focus);
        if (d < current) current = d;
      }
      if (best.distance > current - FOCUS_HYSTERESIS) return this.focus;
    }
    this.focus = best.ordinal;
    return this.focus;
  }

  private eyeInHostSpace(camera: THREE.Camera): THREE.Vector3 {
    camera.updateWorldMatrix(true, false);
    this.group.updateWorldMatrix(true, false);
    _hostInverse.copy(this.group.matrixWorld).invert();
    return this.eye.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(_hostInverse);
  }

  private poolFor(
    key: string,
    spec: PoolSpec,
    geometryAsset: PoolAsset<THREE.BufferGeometry>,
    materialAsset: PoolAsset<THREE.Material>,
    upgrade: PoolGeometryUpgrade | null = null,
  ): PoolEntry {
    const existing = this.pools.get(key);
    if (existing) return existing;
    const geometry = resolveAsset(geometryAsset);
    const material = resolveAsset(materialAsset);
    const pool = new InstancePool({
      key,
      geometry: geometry.value,
      ownsGeometry: geometry.owned,
      material: material.value,
      ownsMaterial: material.owned,
      colors: spec.colors === true,
      castShadow: spec.castShadow === true,
      receiveShadow: spec.receiveShadow === true,
      renderOrder: spec.renderOrder,
      attributes: spec.attributes,
      onReplace: (previous, next) => {
        this.group.remove(previous);
        this.group.add(next);
      },
    });
    this.group.add(pool.mesh);
    const entry: PoolEntry = { pool, spec, emptyFrames: 0, upgrade };
    this.pools.set(key, entry);
    // A pack already loaded swaps before the first draw: the primitive never shows.
    this.tryUpgrade(entry);
    return entry;
  }

  /** Swap in the pool's pack mesh when its upgrade is ready (#597 D.1). */
  private tryUpgrade(entry: PoolEntry): void {
    const upgrade = entry.upgrade;
    if (!upgrade) return;
    const geometry = upgrade.resolve(entry.pool.baseGeometry);
    if (!geometry) return;
    entry.upgrade = null;
    const traced = traceStart();
    if (!entry.pool.swapGeometry(geometry, true)) geometry.dispose();
    traceEnd(SWAP_SPAN, traced);
  }

  private disposePool(key: string, entry: PoolEntry): void {
    this.group.remove(entry.pool.mesh);
    entry.pool.dispose();
    this.pools.delete(key);
    for (const block of this.blocks) if (block.pool === entry.pool) this.blocks.delete(block);
  }

  /** `_relative` = `anchor`'s space → the host group's. */
  private relativeTransform(anchor: THREE.Object3D): void {
    anchor.updateWorldMatrix(true, false);
    this.group.updateWorldMatrix(true, false);
    _relative.copy(_hostInverse.copy(this.group.matrixWorld).invert()).multiply(anchor.matrixWorld);
  }

  /** `matrices` from `anchor`'s space into the host group's (identity is returned as is). */
  private toHostSpace(anchor: THREE.Object3D, matrices: Float32Array): Float32Array {
    this.relativeTransform(anchor);
    if (_relative.equals(IDENTITY)) return matrices;
    const out = new Float32Array(matrices.length);
    for (let i = 0; i < matrices.length; i += 16) {
      _instance.fromArray(matrices, i).premultiply(_relative).toArray(out, i);
    }
    return out;
  }
}

const IDENTITY = new THREE.Matrix4();
