/**
 * scenePassOutputs — what the frame's scene pass writes besides colour, for the
 * other passes that draw the same scene (#669 A).
 *
 * A material's program includes every output of the pass it is drawn in. When the
 * scene pass writes motion, a pass that draws the scene without it (the planar
 * mirror) needs a second program for nearly every material in the run: about 40
 * more links in the first three seconds on the WebGL2 backend. So such a pass takes
 * the same outputs and ignores the ones it has no use for.
 */
import type * as THREE from 'three';
import type { MRTNode, WebGPURenderer } from 'three/webgpu';

export interface ScenePassOutputs {
  readonly mrt: MRTNode;
  /** Attachment names, in order: `MRTNode` finds a target's texture by its name. */
  readonly names: readonly string[];
}

// run-state: session — keyed by renderer: which outputs its post chain draws the scene with.
const outputsOf = new WeakMap<object, ScenePassOutputs>();

type AnyRenderer = THREE.WebGLRenderer | WebGPURenderer;

/** `null`: the scene pass writes colour alone. */
export function setScenePassOutputs(renderer: AnyRenderer, outputs: ScenePassOutputs | null): void {
  if (outputs) outputsOf.set(renderer, outputs);
  else outputsOf.delete(renderer);
}

export function getScenePassOutputs(renderer: AnyRenderer): ScenePassOutputs | null {
  return outputsOf.get(renderer) ?? null;
}

/** Name the textures of `target` so that `outputs` can be drawn into it (it needs `names.length` of them). */
export function nameSceneAttachments(target: THREE.RenderTarget, outputs: ScenePassOutputs | null): void {
  outputs?.names.forEach((name, i) => {
    const texture = target.textures[i];
    if (texture) texture.name = name;
  });
}

/** Run `draw` with the renderer writing `outputs`; its own setting is back afterwards. */
export function withSceneOutputs(renderer: AnyRenderer, outputs: ScenePassOutputs | null, draw: () => void): void {
  if (!outputs) {
    draw();
    return;
  }
  const node = renderer as WebGPURenderer;
  const previous = node.getMRT();
  node.setMRT(outputs.mrt);
  try {
    draw();
  } finally {
    node.setMRT(previous as MRTNode);
  }
}
