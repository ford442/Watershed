/**
 * postNodes — typed views over the display nodes the post graph uses.
 *
 * three ships `GTAONode`, `DenoiseNode` and `SMAANode` as examples with loose
 * declarations; the wrappers here say what they take and return, so the graph
 * builder needs no casts.
 *
 * GTAO and its denoise are fed depth only:
 *
 * `GTAONode` / `DenoiseNode` reconstruct view-space normals from the depth
 * texture when their normal node is `null` (`normalNode !== null ? sample : getNormalFromDepth`),
 * so a scene pass needs no normal MRT and every material, the project's custom
 * node materials included, works unchanged. Their declarations type the
 * parameter as `Node`; this view says what the constructors accept, and the
 * wrappers below are the only place that passes `null`.
 *
 * Method signatures are compared bivariantly, which is what lets the real
 * functions satisfy the wider parameter type without a cast.
 */
import type { Camera, Node } from 'three/webgpu';
import type { Vec4Node } from '../../materials/tsl/nodeTypes';
import { ao } from 'three/examples/jsm/tsl/display/GTAONode.js';
import type GTAONode from 'three/examples/jsm/tsl/display/GTAONode.js';
import { denoise } from 'three/examples/jsm/tsl/display/DenoiseNode.js';
import type DenoiseNode from 'three/examples/jsm/tsl/display/DenoiseNode.js';

interface DepthReconstructing {
  ao(depth: Node, normal: Node | null, camera: Camera): GTAONode;
  denoise(input: Node, depth: Node, normal: Node | null, camera: Camera): DenoiseNode;
}

const reconstructing: DepthReconstructing = { ao, denoise };

/** Ambient occlusion from the scene depth alone. */
export function aoFromDepth(depth: Node, camera: Camera): GTAONode {
  return reconstructing.ao(depth, null, camera);
}

/** Depth-aware blur of `input` (a GTAO texture), normals reconstructed from `depth`. */
export function denoiseFromDepth(input: Node, depth: Node, camera: Camera): DenoiseNode {
  return reconstructing.denoise(input, depth, null, camera);
}

/**
 * `node` as a `vec4` node. `DenoiseNode` and `SMAANode` are declared as untyped
 * `TempNode`s but construct themselves as `vec4` (`super('vec4')`); the check
 * makes that the runtime fact the type claims, so a node three changes to
 * another type fails here instead of in the shader.
 */
export function asVec4<T extends Node>(node: T): T & Vec4Node {
  if (!isVec4(node)) throw new Error(`[Post] expected a vec4 node, got ${String(node.nodeType)}.`);
  return node;
}

function isVec4(node: Node): node is Vec4Node {
  return node.nodeType === 'vec4';
}
