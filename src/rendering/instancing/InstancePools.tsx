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
import { useFrame } from '@react-three/fiber';
import { InstancePoolRegistry } from './InstancePoolRegistry';
import {
  packPooledItems,
  type DynamicBlock,
  type PoolAsset,
  type PoolGeometryUpgrade,
  type PoolSpec,
  type PooledItem,
} from './instancePoolTypes';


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
  /**
   * An authored mesh that replaces `geometry` once its pack lands (#597 D.1); its id joins the
   * pool key. Null / absent: the primitive for good.
   */
  upgrade?: PoolGeometryUpgrade | null;
}

function PooledLayer({ registry, spec, variant, geometry, material, items, upgrade }: PooledInstancesProps & {
  registry: InstancePoolRegistry;
}) {
  const anchorRef = useRef<THREE.Group>(null);
  const ordinal = useContext(PoolOrdinalContext);
  const base = variant ? `${spec.id}:${variant}` : spec.id;
  const key = upgrade ? `${base}@${upgrade.id}` : base;
  const assets = useRef({ geometry, material, upgrade });
  assets.current = { geometry, material, upgrade };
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
      upgrade: assets.current.upgrade ?? null,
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
