/**
 * InstancePools — the React side of `instancePool.ts` (#595 B.1).
 *
 * `<InstancePoolHost>` sits once around the treadmill (TrackManager) and owns
 * one `InstancePool` per pool key. A decoration layer renders
 * `<PooledInstances spec variant geometry material items />` where it used to
 * render a drei `<Instances>`: it mounts nothing visible, only an anchor group
 * at that place in the segment's tree, and registers its instances as one
 * block of the pool. The block leaves the pool when the layer unmounts or its
 * items change.
 *
 * What moved to the host, once per pool instead of once per segment:
 *   - geometry and material: built by the first layer's factories and shared
 *     by every segment with the same key (`spec.id` + `variant`);
 *   - the material's per-frame update (`spec.frame`: wind time, the player's
 *     position for the tree rustle);
 *   - visibility: each block follows its anchor's `visible` chain (the pond /
 *     rim-tree draw distances in TrackSegmentMeshes set it on a parent group),
 *     checked once per frame;
 *   - the upload: one ranged `needsUpdate` per pool per frame at most. drei's
 *     `<Instances>` re-copied every instance's matrix every frame.
 *
 * `PoolOrdinalContext` gives a block its place in the pool (TrackSegment
 * provides the segment id): `instancePool.ts` lays blocks out in camera order
 * from the segment the camera is in, so each pass draws a prefix and the
 * segments behind it or past the fog fall off the end.
 *
 * A layer that animates its instances on the CPU (birds, fish, dragonflies)
 * uses `usePooledLayer` instead: a block of fixed size whose matrices it
 * rewrites (`setMatrixAt`, then `commit`) in its own `useFrame`. A commit
 * flushes the pool at once, so it lands in the frame that wrote it whatever
 * order the frame callbacks run in.
 *
 * A layer with no host above it (a test, a tool canvas) gets a private host, so
 * it still draws.
 */
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react';
import * as THREE from 'three';
import { useFrame, type RootState } from '@react-three/fiber';
import { InstancePool } from './instancePool';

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

interface PackedItems {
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

/** Frames a pool may stay empty before it is disposed (a segment remount refills it sooner). */
export const EMPTY_POOL_GRACE_FRAMES = 600;

interface PoolEntry {
  pool: InstancePool;
  spec: PoolSpec;
  emptyFrames: number;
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
  }): () => void {
    const entry = this.poolFor(options.key, options.spec, options.geometry, options.material);
    const matrices = this.toHostSpace(options.anchor, options.packed.matrices);
    const visible = chainVisible(options.anchor);
    const token = entry.pool.add(
      { ordinal: options.ordinal, matrices, colors: options.packed.colors, attributes: options.packed.attributes },
      visible,
    );
    entry.emptyFrames = 0;
    const block: BlockEntry = { pool: entry.pool, token, anchor: options.anchor, visible };
    this.blocks.add(block);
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
    const entry: PoolEntry = { pool, spec, emptyFrames: 0 };
    this.pools.set(key, entry);
    return entry;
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

const RegistryContext = createContext<InstancePoolRegistry | null>(null);

/** The order of the blocks a subtree contributes: TrackSegment provides its segment id. */
export const PoolOrdinalContext = createContext(0);

/** Owns the pools for everything under it. Mount inside the R3F scene. */
export function InstancePoolHost({ children }: { children?: ReactNode }) {
  const registry = useMemo(() => new InstancePoolRegistry(), []);
  useEffect(() => () => registry.dispose(), [registry]);
  useFrame((state) => registry.frame(state));
  return (
    <RegistryContext.Provider value={registry}>
      <primitive object={registry.group} />
      {children}
    </RegistryContext.Provider>
  );
}

export interface PooledInstancesProps {
  spec: PoolSpec;
  /** Appended to `spec.id`: everything the geometry / material depend on (biome palette, …). */
  variant?: string;
  /** Used only when this layer creates the pool. */
  geometry: PoolAsset<THREE.BufferGeometry>;
  /** Used only when this layer creates the pool. */
  material: PoolAsset<THREE.Material>;
  items: readonly PooledItem[] | null | undefined;
}

function PooledLayer({ registry, spec, variant, geometry, material, items }: PooledInstancesProps & {
  registry: InstancePoolRegistry;
}) {
  const anchorRef = useRef<THREE.Group>(null);
  const ordinal = useContext(PoolOrdinalContext);
  const key = variant ? `${spec.id}:${variant}` : spec.id;
  const assets = useRef({ geometry, material });
  assets.current = { geometry, material };
  const withColors = spec.colors === true;
  const packed = useMemo(
    () => (items && items.length > 0 ? packPooledItems(items, withColors, spec.attributes) : null),
    [items, withColors, spec.attributes],
  );

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!packed || !anchor) return undefined;
    return registry.register({
      key,
      spec,
      geometry: assets.current.geometry,
      material: assets.current.material,
      ordinal,
      packed,
      anchor,
    });
  }, [registry, key, spec, ordinal, packed]);

  return <group ref={anchorRef} />;
}

/**
 * One decoration layer's instances, drawn by the treadmill-wide pool for
 * `spec.id` + `variant` instead of a mesh of its own.
 */
export function PooledInstances(props: PooledInstancesProps) {
  const registry = useContext(RegistryContext);
  if (registry) return <PooledLayer {...props} registry={registry} />;
  return (
    <InstancePoolHost>
      <PooledInstances {...props} />
    </InstancePoolHost>
  );
}

/** What `usePooledLayer` hands its layer: the InstancedMesh calls it used to make, on a pool block. */
export interface PooledLayerHandle {
  /** Mount `<group ref={anchorRef} />` where the layer's mesh was: its space and visibility. */
  readonly anchorRef: RefObject<THREE.Group | null>;
  setMatrixAt(index: number, matrix: THREE.Matrix4): void;
  setColorAt(index: number, color: THREE.Color): void;
  /** One instance's value(s) for a spec attribute (a number for itemSize 1). */
  setAttributeAt(name: string, index: number, value: number | readonly number[]): void;
  /** Push this frame's matrices (and colours) to the pool: what `instanceMatrix.needsUpdate = true` was. */
  commit(): void;
}

/**
 * A layer of `count` instances that the caller animates on the CPU, drawn by
 * the treadmill-wide pool for `spec.id` + `variant`. Before the block exists
 * (first render) or after it is released, the calls are no-ops.
 */
export function usePooledLayer(options: {
  spec: PoolSpec;
  variant?: string;
  geometry: PoolAsset<THREE.BufferGeometry>;
  material: PoolAsset<THREE.Material>;
  count: number;
}): PooledLayerHandle {
  const { spec, variant, count } = options;
  const contextRegistry = useContext(RegistryContext);
  const ownRegistry = useMemo(() => (contextRegistry ? null : new InstancePoolRegistry()), [contextRegistry]);
  const registry = contextRegistry ?? ownRegistry!;
  const ordinal = useContext(PoolOrdinalContext);
  const key = variant ? `${spec.id}:${variant}` : spec.id;
  const anchorRef = useRef<THREE.Group | null>(null);
  const blockRef = useRef<DynamicBlock | null>(null);
  const assets = useRef({ geometry: options.geometry, material: options.material });
  assets.current = { geometry: options.geometry, material: options.material };

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor || count <= 0) return undefined;
    const block = registry.registerDynamic({
      key,
      spec,
      geometry: assets.current.geometry,
      material: assets.current.material,
      ordinal,
      count,
      anchor,
    });
    blockRef.current = block;
    return () => {
      block.release();
      if (blockRef.current === block) blockRef.current = null;
    };
  }, [registry, key, spec, ordinal, count]);

  // A private registry (no host above) mounts its own group and frame loop.
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!ownRegistry || !anchor) return undefined;
    anchor.add(ownRegistry.group);
    return () => {
      anchor.remove(ownRegistry.group);
      ownRegistry.dispose();
    };
  }, [ownRegistry]);
  useFrame((state) => ownRegistry?.frame(state));

  return useMemo<PooledLayerHandle>(
    () => ({
      anchorRef,
      setMatrixAt: (index, matrix) => {
        const block = blockRef.current;
        if (block && index * 16 < block.matrices.length) matrix.toArray(block.matrices, index * 16);
      },
      setColorAt: (index, color) => {
        const colors = blockRef.current?.colors;
        if (colors && index * 3 < colors.length) color.toArray(colors, index * 3);
      },
      setAttributeAt: (name, index, value) => {
        const array = blockRef.current?.attributes[name];
        const size = spec.attributes?.[name];
        if (!array || !size || index * size >= array.length) return;
        if (typeof value === 'number') array[index * size] = value;
        else array.set(value.slice(0, size), index * size);
      },
      commit: () => blockRef.current?.commit(),
    }),
    [spec],
  );
}
