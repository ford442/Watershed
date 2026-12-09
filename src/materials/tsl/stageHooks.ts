/**
 * stageHooks — the two places an `onBeforeCompile` host edits a built-in
 * program that a NodeMaterial has no slot for (#555 A.2 parity residue).
 *
 * 1. PRE-INSTANCE POSITION. A GLSL host that edits `transformed` after
 *    `#include <begin_vertex>` works in the mesh's own space, BEFORE
 *    `instanceMatrix` (project_vertex applies it later), and may read the
 *    instance origin off `instanceMatrix[3]`. r185's `NodeMaterial.setupPosition`
 *    runs `instancedMesh()` first and `positionNode` after it, so a
 *    `positionNode` only ever sees instanced positions: an offset added there
 *    skips the instance's rotation and scale, `positionLocal.z` is no longer the
 *    mesh's own axis, and the origin is gone. `setPreInstancePosition` gives the
 *    material a `preInstancePositionNode`, evaluated on the mesh-space position
 *    with `instanceOrigin` set, and then instances the result itself.
 *
 *    Instancing is done here, not by `instancedMesh()`: the origin is a column
 *    of the instance matrix node that `instancedMesh()` builds and keeps to
 *    itself, and building a second one would bind the matrices twice (four
 *    more vertex attributes on the shared-program path, `sharedInstancePrograms.ts`).
 *    `instanceWith` below is r185's `instance()` (nodes/accessors/Instance.js)
 *    term for term — the same storage / uniform-buffer / interleaved-attribute
 *    switch, the same per-frame interleave sync, normal transform, instance
 *    colour (three's own `instanceColor` varying, which `setupDiffuseColor`
 *    reads) and previous-matrix copy for velocity — with the matrix node in hand.
 *
 * 2. POST-DIFFUSE COLOUR. A host that edits `diffuseColor` after
 *    `#include <color_fragment>` sees colour × map × vertex colour × instance
 *    colour. A `colorNode` is multiplied by vertex and instance colour AFTER it
 *    (`setupDiffuseColor`), so a mix towards moss there is then tinted by the
 *    instance colour — and a seed hashed off the colour misses it.
 *    `setDiffuseColorPost` assigns a node built on the `diffuseColor` property
 *    once `setupDiffuseColor` has resolved it, before `setupVariants` derives
 *    the specular / diffuse split from it — where `color_fragment` ends.
 *
 * Both hook nodes are own `…Node` properties, so they take part in
 * `NodeMaterial.customProgramCacheKey` like any other slot.
 */
import * as THREE from 'three';
import { TSL } from 'three/webgpu';
import type { Node, NodeBuilder, NodeMaterial } from 'three/webgpu';
import {
  buffer,
  diffuseColor,
  instanceIndex,
  instancedBufferAttribute,
  instancedDynamicBufferAttribute,
  mat4,
  normalLocal,
  positionLocal,
  positionPrevious,
  property,
  storage,
  subBuild,
  transformNormal,
  vec3,
  vec4,
} from 'three/tsl';
import type { Vec3Node } from './nodeTypes';

/** What `instanceWith` does with the instance matrix node (the r185 types leave `element` off a mat4). */
interface Mat4Node extends Node<'mat4'> {
  element(index: number): Node<'vec4'>;
}

/** NodeBuilder members r185 has and its type declarations do not. */
interface BuilderInternals {
  getUniformBufferLimit(): number;
  needsPreviousData(): boolean;
  hasGeometryAttribute(name: string): boolean;
}
const internals = (builder: NodeBuilder) => builder as unknown as BuilderInternals;

type ElementOf = { element(index: Node): Node };

/**
 * The instance's origin in the mesh's space — GLSL `instanceMatrix[3].xyz` —
 * valid inside a `preInstancePositionNode` (vertex stage). `vec3(0)` on a mesh
 * that is not instanced, as the GLSL hosts' `#else` branches have it.
 */
export const instanceOrigin = property('vec3', 'wsInstanceOrigin') as unknown as Vec3Node;

interface HookedMaterial extends NodeMaterial {
  displacementMap?: THREE.Texture | null;
  preInstancePositionNode?: Node | null;
  diffuseColorPostNode?: Node | null;
}

// --- r185 Instance.js, with the matrix node returned -------------------------

const matrixBuffers = new WeakMap<THREE.BufferAttribute, THREE.InstancedInterleavedBuffer>();
const colorBuffers = new WeakMap<THREE.BufferAttribute, THREE.InstancedBufferAttribute>();
interface PreviousMatrices {
  previousInstanceMatrix: InstanceAttribute;
  node: Mat4Node;
}
const previousMatrices = new WeakMap<THREE.Object3D, PreviousMatrices>();

type InstanceAttribute = THREE.InstancedBufferAttribute & { isStorageInstancedBufferAttribute?: boolean };

function usesUniformBuffer(builder: NodeBuilder, count: number): boolean {
  return count * 16 * 4 <= internals(builder).getUniformBufferLimit();
}

function instanceMatrixNode(builder: NodeBuilder, matrices: InstanceAttribute, count: number): Mat4Node {
  if (matrices.isStorageInstancedBufferAttribute === true) {
    return (storage(matrices as never, 'mat4', Math.max(count, 1)) as unknown as ElementOf).element(instanceIndex) as unknown as Mat4Node;
  }
  if (usesUniformBuffer(builder, count)) {
    return (buffer(matrices.array as Float32Array, 'mat4', Math.max(count, 1)) as unknown as ElementOf).element(instanceIndex) as unknown as Mat4Node;
  }
  let interleaved = matrixBuffers.get(matrices);
  if (!interleaved) {
    interleaved = new THREE.InstancedInterleavedBuffer(matrices.array as Float32Array, 16, 1);
    matrixBuffers.set(matrices, interleaved);
  }
  const bufferFn = matrices.usage === THREE.DynamicDrawUsage ? instancedDynamicBufferAttribute : instancedBufferAttribute;
  return mat4(
    bufferFn(interleaved, 'vec4', 16, 0),
    bufferFn(interleaved, 'vec4', 16, 4),
    bufferFn(interleaved, 'vec4', 16, 8),
    bufferFn(interleaved, 'vec4', 16, 12),
  ) as unknown as Mat4Node;
}

/** `instance(count, matrices, colors)` from r185, given the matrix node; the local edit runs between. */
function instanceWith(builder: NodeBuilder, mesh: THREE.InstancedMesh, local: Node): void {
  const count = mesh.count;
  const matrices = mesh.instanceMatrix as InstanceAttribute;
  const colors = mesh.instanceColor as InstanceAttribute | null;
  const matrixNode = instanceMatrixNode(builder, matrices, count);

  const interleavedMatrix =
    matrices.isStorageInstancedBufferAttribute !== true && !usesUniformBuffer(builder, count)
      ? (matrixBuffers.get(matrices) ?? null)
      : null;

  let colorNode: Vec3Node | null = null;
  let interleavedColor: THREE.InstancedBufferAttribute | null = null;
  if (colors) {
    if (colors.isStorageInstancedBufferAttribute === true) {
      colorNode = (storage(colors as never, 'vec3', Math.max(colors.count, 1)) as unknown as ElementOf).element(instanceIndex) as unknown as Vec3Node;
    } else {
      let attribute = colorBuffers.get(colors);
      if (!attribute) {
        attribute = new THREE.InstancedBufferAttribute(colors.array, 3);
        colorBuffers.set(colors, attribute);
      }
      interleavedColor = attribute;
      const bufferFn = colors.usage === THREE.DynamicDrawUsage ? instancedDynamicBufferAttribute : instancedBufferAttribute;
      colorNode = vec3(bufferFn(attribute as never, 'vec3', 3, 0) as unknown as Vec3Node) as unknown as Vec3Node;
    }
  }

  if (interleavedMatrix !== null || interleavedColor !== null) {
    TSL.OnFrameUpdate(() => {
      if (interleavedMatrix !== null) {
        interleavedMatrix.clearUpdateRanges();
        interleavedMatrix.updateRanges.push(...matrices.updateRanges);
        if (matrices.version !== interleavedMatrix.version) interleavedMatrix.version = matrices.version;
      }
      if (colors && interleavedColor !== null) {
        interleavedColor.clearUpdateRanges();
        interleavedColor.updateRanges.push(...colors.updateRanges);
        if (colors.version !== interleavedColor.version) interleavedColor.version = colors.version;
      }
    });
  }

  // The host's edit, in the mesh's space (GLSL `transformed` after begin_vertex).
  instanceOrigin.assign(matrixNode.element(3).xyz);
  positionLocal.assign(local);

  positionLocal.assign(matrixNode.mul(positionLocal).xyz);

  if (internals(builder).needsPreviousData()) {
    TSL.OnObjectUpdate(({ object }) => {
      previousMatrices.get(object as THREE.Object3D)?.previousInstanceMatrix.array.set(matrices.array);
    });
    let previous = previousMatrices.get(mesh);
    if (!previous) {
      const previousInstanceMatrix = matrices.clone() as InstanceAttribute;
      previous = { previousInstanceMatrix, node: instanceMatrixNode(builder, previousInstanceMatrix, count) };
      previousMatrices.set(mesh, previous);
    }
    // three moves the previous position through the previous matrices only; the
    // pre-instance edit is a function of time, so (as for a positionNode) it is not replayed.
    positionPrevious.assign(previous.node.mul(positionPrevious).xyz);
  }

  if (internals(builder).hasGeometryAttribute('normal')) normalLocal.assign(transformNormal(normalLocal, matrixNode));
  if (colorNode !== null) TSL.instanceColor.assign(colorNode);
}

function preInstanceSetupPosition(this: HookedMaterial, builder: NodeBuilder, base: NodeMaterial['setupPosition']): Node {
  const local = this.preInstancePositionNode;
  if (!local) return base.call(this, builder);
  const object = builder.object as THREE.InstancedMesh & { isBatchedMesh?: boolean; isSkinnedMesh?: boolean };
  const geometry = builder.geometry as THREE.BufferGeometry;
  const morphed = Boolean(geometry.morphAttributes.position || geometry.morphAttributes.normal || geometry.morphAttributes.color);
  const instanced = object.isInstancedMesh === true && object.instanceMatrix?.isInstancedBufferAttribute === true;
  if (!instanced || morphed || object.isSkinnedMesh === true || object.isBatchedMesh === true || this.displacementMap) {
    // Not one instanced draw (or a deformer three orders before instancing):
    // the edit goes first, with no instance, then three's own sequence.
    instanceOrigin.assign(vec3(0));
    positionLocal.assign(local);
    return base.call(this, builder);
  }
  instanceWith(builder, object, local);
  if (this.positionNode !== null) positionLocal.assign(subBuild(this.positionNode, 'POSITION', 'vec3'));
  return positionLocal;
}

/**
 * Evaluate `node` on the mesh-space position before instancing — GLSL
 * `transformed = …` after `#include <begin_vertex>`. Read `positionLocal` for
 * `transformed` and `instanceOrigin` for `instanceMatrix[3].xyz`.
 */
export function setPreInstancePosition<M extends NodeMaterial>(material: M, node: Node): M {
  const hooked = material as unknown as HookedMaterial;
  const base = Object.getPrototypeOf(material).setupPosition as NodeMaterial['setupPosition'];
  hooked.preInstancePositionNode = node;
  hooked.setupPosition = function setupPosition(this: HookedMaterial, builder: NodeBuilder) {
    return preInstanceSetupPosition.call(this, builder, base);
  };
  return material;
}

/**
 * Replace the resolved diffuse colour with `rgb` — GLSL `diffuseColor.rgb = …`
 * after `#include <color_fragment>`. Build `rgb` on `diffuseColor.rgb`, which by
 * then carries colour × map × vertex colour × instance colour.
 */
export function setDiffuseColorPost<M extends NodeMaterial>(material: M, rgb: Node): M {
  const hooked = material as unknown as HookedMaterial;
  const base = Object.getPrototypeOf(material).setupVariants as NodeMaterial['setupVariants'];
  hooked.diffuseColorPostNode = rgb;
  hooked.setupVariants = function setupVariants(this: HookedMaterial, builder: NodeBuilder) {
    const post = this.diffuseColorPostNode;
    if (post) diffuseColor.assign(vec4(post as never, diffuseColor.a));
    base.call(this, builder);
  };
  return material;
}
