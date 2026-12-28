/**
 * instancePool — one InstancedMesh for a decoration kind across the whole
 * treadmill, instead of one per kind per segment (#595 B.1).
 *
 * Before this, every TrackSegment mounted its own drei `<Instances>` per
 * decoration kind (grass, each tree species, each mushroom part, …), so the
 * draw calls of a frame were kinds × mounted segments, in every pass that saw
 * them (scene, shadow, planar reflection). A pool holds one kind's instances
 * for every segment as *blocks*, one per contributing layer, so the same frame
 * is one draw per kind per pass.
 *
 * Why instanced pools and not `THREE.BatchedMesh` (the issue's first idea):
 *   - r185's WebGPU backend draws a BatchedMesh with one `drawIndexed` per
 *     *instance* (`WebGPUBackend.js`, `isBatchedMesh` branch) — no
 *     multi-draw-indirect in WebGPU yet — so a few thousand grass blades would
 *     become a few thousand draws on the renderer #594 D makes the default;
 *   - multi-draw of one-instance items costs the GPU more than instancing for
 *     small, many-times-repeated meshes, which is what decorations are;
 *   - every flora material (the vegetation / tree / rock node materials) reads `instanceMatrix` under
 *     `USE_INSTANCING`; an instanced pool keeps all of them as they are.
 *
 * Layout: blocks are kept contiguous, in treadmill order *from the camera*:
 * the segment the camera is in (the focus, `setFocus`) first, then the
 * segments ahead of it nearest first, then the ones behind it nearest first.
 * A camera draws a *prefix*: `cull()` returns the end of the last block that
 * is both in that camera's frustum and within `setView`'s distance of the
 * player's eye (the fog's far end: past it a decoration is fog colour). Looking
 * down the river, the prefix stops at the last fog-visible segment ahead and
 * drops everything behind. That is the WebGL2 culling (B.2): per camera
 * (scene, every shadow camera, the reflection camera), at block granularity,
 * on the CPU. When the focus moves to the next segment the pool rewrites its
 * order once (a few hundred matrices). A block that is hidden (its anchor or an
 * ancestor has `visible = false` — the pond / rim-tree draw distances, a spare
 * slot) keeps its slot with zeroed matrices until it is shown again.
 *
 * Node renderer rules this file owns:
 *   - `mesh.count` stays at the capacity there, and the drawn count goes
 *     through `geometry.instanceCount` (the pool geometry is an
 *     `InstancedBufferGeometry`, whose count `RenderObject.getDrawParameters`
 *     prefers). The node builder sizes the matrix buffer from `mesh.count` at
 *     its first build and a count of 0 leaves a one-element buffer that is
 *     wrong for good (`useHideWhileEmpty.ts`), so the count it sees never
 *     moves. `THREE.WebGLRenderer` draws an InstancedMesh with `mesh.count`
 *     and has no such build-time dependency, so the count is set there.
 *   - growing past the capacity builds a new InstancedMesh (`onReplace`), so a
 *     larger buffer is a new object with its own build rather than a resized
 *     array behind an already-built node.
 *
 * Pure three: no React. `InstancePools.tsx` owns the host and the hook.
 */
import * as THREE from 'three';
import {
  BEHIND,
  CAPACITY_STEP,
  INSTANCES_MOVED,
  countInstanceMove,
  instancesBoundingSphere,
  markRange,
  poolGeometry,
  roundCapacity,
  type InstancePoolOptions,
  type PoolBlock,
  type PoolBlockInput,
  type RendererLike,
} from './instancePoolSupport';

const _frustum = new THREE.Frustum();
const _viewProjection = new THREE.Matrix4();


export class InstancePool {
  readonly key: string;
  readonly material: THREE.Material;
  readonly colors: boolean;
  private readonly ownsMaterial: boolean;
  /** The current mesh's geometry. Without extra attributes every mesh shares one; with them each mesh has its own. */
  private geometry: THREE.InstancedBufferGeometry;
  /** Extra per-instance attributes: name → itemSize. */
  private readonly attributeSizes: ReadonlyArray<readonly [string, number]>;
  /** The geometry's own bounding sphere, before any instance matrix. */
  private readonly localSphere: THREE.Sphere;
  /** True once `swapGeometry` replaced the geometry the pool was created with. */
  private swapped = false;
  private readonly castShadow: boolean;
  private readonly receiveShadow: boolean;
  private readonly renderOrder: number;
  private readonly onReplace?: ((previous: THREE.InstancedMesh, next: THREE.InstancedMesh) => void) | undefined;
  private blocks: PoolBlock[] = [];
  private nextToken = 1;
  private used = 0;
  private dirtyFrom = Infinity;
  private dirtyTo = 0;
  private boundsDirty = true;
  private disposed = false;
  /** The camera's segment ordinal; null until the host has seen a camera (oldest first then). */
  private focus: number | null = null;
  /** The player's eye in the pool's space, and how far from it a block can still be seen. */
  private readonly eye = new THREE.Vector3();
  private maxDistance = Infinity;
  mesh: THREE.InstancedMesh;

  constructor(options: InstancePoolOptions) {
    this.key = options.key;
    this.material = options.material;
    this.ownsMaterial = options.ownsMaterial;
    this.colors = options.colors;
    this.castShadow = options.castShadow;
    this.receiveShadow = options.receiveShadow;
    this.renderOrder = options.renderOrder ?? 0;
    this.onReplace = options.onReplace;
    this.geometry = poolGeometry(options.geometry, options.ownsGeometry);
    this.attributeSizes = Object.entries(options.attributes ?? {});
    this.localSphere = this.geometry.boundingSphere?.clone() ?? new THREE.Sphere();
    this.mesh = this.createMesh(roundCapacity(options.capacity ?? CAPACITY_STEP));
  }

  get capacity(): number {
    return this.mesh.instanceMatrix.count;
  }

  /** Instances held, hidden blocks included. */
  get size(): number {
    return this.used;
  }

  get blockCount(): number {
    return this.blocks.length;
  }

  /** Add a block; returns its token (for `remove` / `setVisible`). */
  add(input: PoolBlockInput, visible = true): number {
    const count = input.matrices.length / 16;
    const token = this.nextToken;
    this.nextToken += 1;
    if (count === 0) return token;
    if (this.used + count > this.capacity) this.grow(this.used + count);

    // Camera order (see the header); equal ranks keep insertion order.
    const rank = this.rank(input.ordinal);
    let at = this.blocks.length;
    for (let i = 0; i < this.blocks.length; i += 1) {
      if (this.rank(this.blocks[i]!.ordinal) > rank) {
        at = i;
        break;
      }
    }
    const start = at < this.blocks.length ? this.blocks[at]!.start : this.used;
    this.shift(start, count);

    const block: PoolBlock = {
      token,
      ordinal: input.ordinal,
      start,
      count,
      matrices: input.matrices,
      colors: input.colors,
      attributes: input.attributes ?? null,
      sphere: instancesBoundingSphere(this.localSphere, input.matrices, count, new THREE.Sphere()),
      visible,
    };
    this.blocks.splice(at, 0, block);
    this.used += count;
    this.writeBlock(block);
    this.boundsDirty = true;
    return token;
  }

  /** Remove a block; unknown tokens are ignored. */
  remove(token: number): void {
    const at = this.blocks.findIndex((b) => b.token === token);
    if (at < 0) return;
    const block = this.blocks[at]!;
    this.blocks.splice(at, 1);
    this.shift(block.start + block.count, -block.count);
    this.used -= block.count;
    this.boundsDirty = true;
  }

  /**
   * Replace a block's instances in place (same count): a layer that animates
   * its instances on the CPU (birds, fish) writes every frame. Unknown tokens
   * are ignored.
   */
  update(
    token: number,
    matrices: Float32Array,
    colors?: Float32Array | null,
    attributes?: Readonly<Record<string, Float32Array>> | null,
  ): void {
    const block = this.blocks.find((b) => b.token === token);
    if (!block) return;
    const next = matrices.subarray(0, block.count * 16);
    // Temporal AA (#669 A): only a layer that moved its instances counts, not a re-sort or a still body's commit.
    if (block.visible && next.some((value, i) => value !== block.matrices[i])) countInstanceMove(this.mesh);
    block.matrices.set(next);
    if (colors && block.colors) block.colors.set(colors.subarray(0, block.count * 3));
    if (attributes && block.attributes) {
      for (const [name, size] of this.attributeSizes) {
        const from = attributes[name];
        const to = block.attributes[name];
        if (from && to) to.set(from.subarray(0, block.count * size));
      }
    }
    instancesBoundingSphere(this.localSphere, block.matrices, block.count, block.sphere);
    if (block.visible) {
      this.writeBlock(block);
      this.boundsDirty = true;
    }
  }

  /** Show / hide a block in place (zeroed matrices while hidden). */
  setVisible(token: number, visible: boolean): void {
    const block = this.blocks.find((b) => b.token === token);
    if (!block || block.visible === visible) return;
    block.visible = visible;
    this.writeBlock(block);
    this.boundsDirty = true;
  }

  /**
   * The ordinal of the segment the camera is in. A change re-lays every block
   * out in the new camera order (once per segment crossed).
   */
  setFocus(ordinal: number): void {
    if (this.focus === ordinal) return;
    this.focus = ordinal;
    if (this.blocks.length < 2) return;
    const order = this.blocks
      .map((block, i) => ({ block, i, rank: this.rank(block.ordinal) }))
      .sort((a, b) => a.rank - b.rank || a.i - b.i)
      .map((entry) => entry.block);
    if (order.every((block, i) => block === this.blocks[i])) return;
    this.blocks = order;
    let start = 0;
    for (const block of order) {
      block.start = start;
      start += block.count;
      this.writeBlock(block);
    }
  }

  /**
   * The ordinal of the visible block nearest `eye` (distance to its sphere's
   * surface, 0 inside), or null when the pool has none.
   */
  nearestOrdinal(eye: THREE.Vector3): { ordinal: number; distance: number } | null {
    let best: { ordinal: number; distance: number } | null = null;
    for (const block of this.blocks) {
      if (!block.visible) continue;
      const distance = Math.max(0, block.sphere.distanceToPoint(eye));
      if (!best || distance < best.distance) best = { ordinal: block.ordinal, distance };
    }
    return best;
  }

  /** Distance from `eye` to the nearest visible block of `ordinal`; Infinity when it has none. */
  distanceToOrdinal(eye: THREE.Vector3, ordinal: number): number {
    let best = Infinity;
    for (const block of this.blocks) {
      if (block.visible && block.ordinal === ordinal) best = Math.min(best, Math.max(0, block.sphere.distanceToPoint(eye)));
    }
    return best;
  }

  /** The player's eye (in the pool's space) and the distance past which a block is not drawn. */
  setView(eye: THREE.Vector3, maxDistance: number): void {
    this.eye.copy(eye);
    this.maxDistance = maxDistance;
  }

  /**
   * Upload what changed since the last flush and refresh the mesh bounds.
   * Call before rendering; more than once a frame is fine (a dynamic layer
   * flushes on its own commit). The renderer clears an attribute's update
   * ranges when it uploads them, so a range still there is pending: it is
   * merged with this one, never dropped, and never accumulates while the
   * mesh is not drawn.
   */
  flush(): void {
    if (this.dirtyTo > this.dirtyFrom) {
      const from = this.dirtyFrom;
      const to = Math.min(this.dirtyTo, this.capacity);
      markRange(this.mesh.instanceMatrix, from, to, 16);
      if (this.mesh.instanceColor) markRange(this.mesh.instanceColor, from, to, 3);
      for (const [name, size] of this.attributeSizes) markRange(this.extra(name), from, to, size);
      this.dirtyFrom = Infinity;
      this.dirtyTo = 0;
    }
    if (this.boundsDirty) {
      this.boundsDirty = false;
      const bounds = this.mesh.boundingSphere ?? new THREE.Sphere();
      bounds.makeEmpty();
      for (const block of this.blocks) {
        if (!block.visible) continue;
        if (bounds.isEmpty()) bounds.copy(block.sphere);
        else bounds.union(block.sphere);
      }
      // An empty sphere (radius -1) is never intersected: nothing to draw.
      this.mesh.boundingSphere = bounds;
      this.mesh.visible = this.used > 0;
    }
  }

  /**
   * Instances to draw for `camera`: the prefix up to the last block (in camera
   * order) that is in its frustum and within `setView`'s distance of the eye;
   * 0 when none is.
   */
  drawCountFor(camera: THREE.Camera): number {
    if ((camera as THREE.ArrayCamera).isArrayCamera) return this.used;
    _viewProjection
      .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      .multiply(this.mesh.matrixWorld);
    _frustum.setFromProjectionMatrix(
      _viewProjection,
      camera.coordinateSystem,
      (camera as THREE.Camera & { reversedDepth?: boolean }).reversedDepth === true,
    );
    let end = 0;
    for (const block of this.blocks) {
      if (!block.visible) continue;
      if (block.sphere.distanceToPoint(this.eye) > this.maxDistance) continue;
      if (_frustum.intersectsSphere(block.sphere)) end = block.start + block.count;
    }
    return end;
  }

  /** The pool's base geometry (what `swapGeometry` replaces): its attribute layout is the template. */
  get baseGeometry(): THREE.BufferGeometry {
    return this.geometry;
  }

  /**
   * Draw every instance with `source` instead (#597 D.1): an authored pack mesh landing after
   * the pool was created from a primitive. The blocks, their order and the culling stay; the
   * InstancedMesh is replaced as `grow` replaces it (`onReplace`), at the same capacity. Pools
   * with extra per-instance attributes keep their geometry (returns false): their geometry is
   * per mesh, and none of them has a pack mesh. `owned`: the pool may dispose `source`'s buffers.
   */
  swapGeometry(source: THREE.BufferGeometry, owned: boolean): boolean {
    if (this.disposed || this.attributeSizes.length > 0) return false;
    this.geometry = poolGeometry(source, owned);
    this.localSphere.copy(this.geometry.boundingSphere ?? new THREE.Sphere());
    // replaceMesh retires (disposes) the old base: it is no longer `this.geometry`.
    this.replaceMesh(this.capacity);
    this.swapped = true;
    return true;
  }

  /** Whether `swapGeometry` has replaced the pool's original geometry. */
  get hasSwappedGeometry(): boolean {
    return this.swapped;
  }

  /** Apply `drawCountFor(camera)` for the pass that is about to draw. */
  cull(renderer: RendererLike, camera: THREE.Camera): void {
    const n = this.drawCountFor(camera);
    if (renderer.isWebGPURenderer === true) this.geometry.instanceCount = n;
    else this.mesh.count = n;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.mesh.dispose();
    this.geometry.dispose();
    if (this.ownsMaterial) this.material.dispose();
    this.blocks = [];
    this.used = 0;
  }

  /**
   * Position of an ordinal in camera order: the focus, the segments ahead
   * (nearest first), then the ones behind (nearest first). Before the host has
   * a focus: oldest first.
   */
  private rank(ordinal: number): number {
    const focus = this.focus;
    if (focus === null) return ordinal;
    return ordinal >= focus ? ordinal - focus : BEHIND + (focus - ordinal);
  }

  /** The current geometry's extra attribute `name`. */
  private extra(name: string): THREE.InstancedBufferAttribute {
    return this.geometry.getAttribute(name) as THREE.InstancedBufferAttribute;
  }

  /**
   * A geometry for a mesh of `capacity`: the shared one when the pool has no
   * extra attributes; otherwise a new one over the same base attributes with
   * extra instanced attributes of that capacity (zeroed).
   */
  private geometryFor(capacity: number): THREE.InstancedBufferGeometry {
    if (this.attributeSizes.length === 0) return this.geometry;
    const base = this.geometry;
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setIndex(base.getIndex());
    for (const [name, attribute] of Object.entries(base.attributes)) {
      if (!this.attributeSizes.some(([extra]) => extra === name)) geometry.setAttribute(name, attribute);
    }
    for (const group of base.groups) geometry.addGroup(group.start, group.count, group.materialIndex);
    geometry.setDrawRange(base.drawRange.start, base.drawRange.count);
    geometry.boundingSphere = base.boundingSphere ? base.boundingSphere.clone() : new THREE.Sphere();
    geometry.instanceCount = base.instanceCount;
    geometry.name = base.name;
    for (const [name, size] of this.attributeSizes) {
      geometry.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(capacity * size), size));
    }
    return geometry;
  }

  /** Free a replaced geometry's own (extra) buffers, not the base attributes the next one shares. */
  private retireGeometry(previous: THREE.InstancedBufferGeometry): void {
    if (previous === this.geometry) return;
    previous.setIndex(null);
    for (const name of Object.keys(previous.attributes)) {
      if (!this.attributeSizes.some(([extra]) => extra === name)) previous.deleteAttribute(name);
    }
    previous.dispose();
  }

  private createMesh(capacity: number): THREE.InstancedMesh {
    this.geometry = this.geometryFor(capacity);
    const mesh = new THREE.InstancedMesh(this.geometry, this.material, capacity);
    mesh.name = `pool:${this.key}`;
    mesh.userData[INSTANCES_MOVED] = 0;
    mesh.castShadow = this.castShadow;
    mesh.receiveShadow = this.receiveShadow;
    mesh.renderOrder = this.renderOrder;
    mesh.matrixAutoUpdate = false;
    // Decorations are not pickable; three's InstancedMesh raycast would walk every slot.
    mesh.raycast = () => {};
    if (this.colors) {
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3).fill(1), 3);
    }
    // Every slot past `used` stays zero: a degenerate instance draws nothing.
    mesh.instanceMatrix.array.fill(0);
    mesh.boundingSphere = new THREE.Sphere();
    mesh.visible = false;
    mesh.onBeforeRender = (renderer, _scene, camera) => this.cull(renderer as RendererLike, camera);
    mesh.onBeforeShadow = (renderer, _object, _camera, shadowCamera) =>
      this.cull(renderer as RendererLike, shadowCamera);
    return mesh;
  }

  private grow(needed: number): void {
    this.replaceMesh(roundCapacity(Math.max(needed, this.mesh.instanceMatrix.count * 2)));
  }

  /** A new InstancedMesh of `capacity` over the current base geometry, holding every slot. */
  private replaceMesh(capacity: number): void {
    const previous = this.mesh;
    const previousGeometry = previous.geometry as THREE.InstancedBufferGeometry;
    const next = this.createMesh(capacity);
    next.instanceMatrix.array.set(previous.instanceMatrix.array.subarray(0, this.used * 16));
    if (next.instanceColor && previous.instanceColor) {
      next.instanceColor.array.set(previous.instanceColor.array.subarray(0, this.used * 3));
    }
    for (const [name, size] of this.attributeSizes) {
      const from = previousGeometry.getAttribute(name) as THREE.InstancedBufferAttribute;
      this.extra(name).array.set((from.array as Float32Array).subarray(0, this.used * size));
    }
    this.retireGeometry(previousGeometry);
    next.matrix.copy(previous.matrix);
    next.matrixWorld.copy(previous.matrixWorld);
    this.mesh = next;
    this.markDirty(0, this.used);
    this.boundsDirty = true;
    this.onReplace?.(previous, next);
    previous.dispose();
  }

  /** Move slots [from, used) by `delta` and fix the moved blocks' starts. */
  private shift(from: number, delta: number): void {
    if (delta === 0) return;
    const matrices = this.mesh.instanceMatrix.array as Float32Array;
    const colors = this.mesh.instanceColor?.array as Float32Array | undefined;
    const to = from + delta;
    matrices.copyWithin(to * 16, from * 16, this.used * 16);
    colors?.copyWithin(to * 3, from * 3, this.used * 3);
    for (const [name, size] of this.attributeSizes) {
      (this.extra(name).array as Float32Array).copyWithin(to * size, from * size, this.used * size);
    }
    const end = this.used + delta;
    if (delta < 0) {
      // Clear the vacated tail so it stays degenerate.
      matrices.fill(0, end * 16, this.used * 16);
      colors?.fill(1, end * 3, this.used * 3);
      for (const [name, size] of this.attributeSizes) (this.extra(name).array as Float32Array).fill(0, end * size, this.used * size);
    }
    for (const block of this.blocks) if (block.start >= from) block.start += delta;
    this.markDirty(Math.min(from, to), Math.max(this.used, end));
  }

  private writeBlock(block: PoolBlock): void {
    const matrices = this.mesh.instanceMatrix.array as Float32Array;
    if (block.visible) matrices.set(block.matrices, block.start * 16);
    else matrices.fill(0, block.start * 16, (block.start + block.count) * 16);
    const colors = this.mesh.instanceColor?.array as Float32Array | undefined;
    if (colors) {
      if (block.colors) colors.set(block.colors, block.start * 3);
      else colors.fill(1, block.start * 3, (block.start + block.count) * 3);
    }
    for (const [name, size] of this.attributeSizes) {
      const array = this.extra(name).array as Float32Array;
      const values = block.attributes?.[name];
      if (values) array.set(values.subarray(0, block.count * size), block.start * size);
      else array.fill(0, block.start * size, (block.start + block.count) * size);
    }
    this.markDirty(block.start, block.start + block.count);
  }

  private markDirty(from: number, to: number): void {
    if (to <= from) return;
    this.dirtyFrom = Math.min(this.dirtyFrom, from);
    this.dirtyTo = Math.max(this.dirtyTo, to);
  }
}
