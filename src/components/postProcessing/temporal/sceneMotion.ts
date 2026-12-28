/**
 * sceneMotion — the scene pass's second output (#669 A): a motion vector and a
 * reactive amount for every pixel, from every material, with no material edited.
 *
 *   r, g  how far the surface moved in NDC since the last drawn frame (unjittered)
 *   b     reactive amount, 0–1 (`motionReactive`, `ObjectMotion`)
 *   a     the fragment's coverage, only there for the blend
 *
 * The target blends as the material does, so what a transparent layer writes
 * depends on how it blends: an alpha-blended sheet mixes its motion in by its
 * opacity, and a mist sprite at 5 % leaves the wall behind it its own motion; an
 * additive glow has no motion worth mixing in, so it only adds to the reactive
 * amount. One rule for both attachments is also the only one the WebGL2 backend
 * has without `OES_draw_buffers_indexed`.
 *
 * The output is called `motion`, not `velocity`: three treats that name as a
 * request for last frame's instance buffers (see objectMotion.ts). It also uses
 * the name to refresh every object's uniforms every frame, which this output
 * needs too — the camera moves under a still object — so the pass gets that
 * through its context instead (`refreshContext`).
 */
import * as THREE from 'three';
import { MRTNode, type ContextNode, type NodeBuilder } from 'three/webgpu';
import { Fn, context, float, max, mediumpModelViewMatrix, mrt, output, positionView, uniform, vec2, vec4 } from 'three/tsl';
import { motionReactiveNodeOf } from '../../../materials/tsl/motionReactive';
import type { FloatNode, Vec4Node } from '../../../materials/tsl/nodeTypes';
import { ObjectMotion } from './objectMotion';
import { isCameraCut } from './temporalMath';

/** The scene pass output that carries motion. */
export const MOTION_OUTPUT = 'motion';

/** Particles and animated sheets, when their material does not say. */
const ANIMATED_REACTIVE = 0.6;

/** How a material's fragment meets the target: `solid` replaces, `mix` is alpha blending, `add` only adds. */
type MotionBlend = 'solid' | 'mix' | 'add' | 'keep';

type BlendFields = Pick<THREE.Material, 'blending' | 'transparent'>;

export function motionBlendOf(material: BlendFields): MotionBlend {
  switch (material.blending) {
    case THREE.NoBlending:
      return 'solid';
    case THREE.NormalBlending:
      return material.transparent ? 'mix' : 'solid';
    case THREE.AdditiveBlending:
      return 'add';
    default:
      // Multiply / subtractive / custom: writing zeros leaves the target as it was, or near it.
      return 'keep';
  }
}

interface AnimatedFields {
  transparent: boolean;
  positionNode?: unknown;
  colorNode?: unknown;
  opacityNode?: unknown;
  isPointsNodeMaterial?: boolean;
  isSpriteNodeMaterial?: boolean;
}

/**
 * The reactive amount of a material that did not set one. A blended sheet with a
 * graph of its own scrolls, billows or drifts here (mist, falls, foam, embers), so
 * it is animated until its material says otherwise; it only counts by its opacity.
 */
export function defaultReactive(material: AnimatedFields): number {
  const sprite = material.isPointsNodeMaterial === true || material.isSpriteNodeMaterial === true;
  const authored = !!(material.positionNode || material.colorNode || material.opacityNode);
  return sprite || (material.transparent && authored) ? ANIMATED_REACTIVE : 0;
}

export interface SceneMotion {
  /** For `scenePass.setMRT`. */
  readonly mrt: MRTNode;
  /** For `scenePass.contextNode`. */
  readonly refreshContext: ContextNode<unknown>;
  readonly objects: ObjectMotion;
  /** Unjittered projection of this frame, and of the last drawn one. */
  readonly projection: THREE.Matrix4;
  /** Take the camera as it is now, before any jitter. Returns true when no history fits this view. */
  begin(): boolean;
  /** `drawn`: the scene pass ran, so this frame is the next one's "previous". */
  end(drawn: boolean): void;
}

export function createSceneMotion(camera: THREE.Camera): SceneMotion {
  const objects = new ObjectMotion();
  const projection = new THREE.Matrix4();
  const previousProjection = new THREE.Matrix4();
  const cameraWorld = new THREE.Matrix4();
  const view = new THREE.Matrix4();
  const previousWorld = new THREE.Matrix4();
  const previousView = new THREE.Matrix4();
  let frame = 0;
  let hasPrevious = false;
  /** Inside this pass's own draw: the planar mirror writes the same outputs earlier in the frame, and must not advance an object. */
  let drawing = false;

  const uProjection = uniform(projection);
  const uPreviousProjection = uniform(previousProjection);
  const uObject = uniform(new THREE.Matrix4()).onObjectUpdate(({ object }) =>
    drawing && object ? objects.matrixFor(object) : objects.cameraDelta,
  );

  const motion = Fn((builder: NodeBuilder): Vec4Node => {
    const material = builder.material as THREE.Material & AnimatedFields & { premultipliedAlpha: boolean };
    const blend = motionBlendOf(material);
    if (blend === 'keep') return vec4(0) as Vec4Node;

    const here = vec4(positionView, 1);
    const before = vec4(uObject.mul(here).xyz, 1);
    const clip = uProjection.mul(here);
    const previousClip = uPreviousProjection.mul(before);
    // Behind the previous camera there is no previous pixel: a huge vector, which the resolve rejects.
    const ndc = clip.xy.div(max(clip.w, 1e-4));
    const previousNdc = previousClip.xy.div(max(previousClip.w, 1e-4));

    const own: FloatNode = motionReactiveNodeOf(material) ?? float(defaultReactive(material));
    // The free element of the object matrix (REACTIVE_ELEMENT): row 3 of column 0.
    const objectReactive = uObject.mul(vec4(1, 0, 0, 0)).w;
    const reactive = max(own, objectReactive);
    if (blend === 'solid') return vec4(ndc.sub(previousNdc), reactive, 1) as Vec4Node;

    const coverage = output.a;
    const value = blend === 'add' ? vec4(vec2(0, 0), reactive, coverage) : vec4(ndc.sub(previousNdc), reactive, coverage);
    // Premultiplied blending has no source-alpha factor, so apply it here.
    return (material.premultipliedAlpha ? vec4(value.xyz.mul(coverage), coverage) : value) as Vec4Node;
  });

  const outputs = mrt({ output, [MOTION_OUTPUT]: motion() });
  outputs.setBlendMode(MOTION_OUTPUT, outputs.getBlendMode('output'));

  return {
    mrt: outputs,
    // The value three would use anyway; its presence is what makes every object refresh (NodeMaterialObserver.containsNode).
    refreshContext: context({ modelViewMatrix: mediumpModelViewMatrix }) as unknown as ContextNode<unknown>,
    objects,
    projection,
    begin() {
      camera.updateMatrixWorld();
      cameraWorld.copy(camera.matrixWorld);
      view.copy(camera.matrixWorldInverse);
      projection.copy(camera.projectionMatrix);
      const cut = !hasPrevious || isCameraCut(previousWorld, cameraWorld);
      if (cut) {
        previousProjection.copy(projection);
        previousView.copy(view);
      }
      objects.begin(frame, cameraWorld, previousView);
      drawing = true;
      return cut;
    },
    end(drawn) {
      drawing = false;
      if (!drawn) return;
      frame += 1;
      hasPrevious = true;
      previousWorld.copy(cameraWorld);
      previousView.copy(view);
      previousProjection.copy(projection);
    },
  };
}
