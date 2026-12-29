/**
 * motionReactive — how much a material's look changes in ways its motion vector
 * does not describe (#669 A).
 *
 * The scene pass writes a motion vector for the *geometry*. Foam scrolling over
 * a still sheet of water, a particle drifting on the GPU, a wing beating in the
 * vertex stage: none of those are in it, so reprojected history of them is
 * history of something else, and it smears. A reactive surface leans on the
 * current frame instead: 0 keeps the whole history, 1 nearly none of it.
 */
import type { Material } from 'three';
import type { Node } from 'three/webgpu';
import { float } from 'three/tsl';
import type { FloatNode } from './nodeTypes';

/**
 * A node property, not `userData`: three folds every node property into the
 * program cache key, so two materials that differ only here never share a build.
 */
interface ReactiveMaterial {
  motionReactiveNode?: Node | null;
}

/** Mark `material` reactive: a constant, or a per-fragment float node. */
export function setMotionReactive<M extends Material>(material: M, reactive: number | FloatNode): M {
  (material as ReactiveMaterial).motionReactiveNode = typeof reactive === 'number' ? float(reactive) : reactive;
  return material;
}

/** What `setMotionReactive` stored, or null. */
export function motionReactiveNodeOf(material: object): FloatNode | null {
  return ((material as ReactiveMaterial).motionReactiveNode ?? null) as FloatNode | null;
}
