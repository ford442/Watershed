/**
 * temporalResolve — jittered scene pass in, anti-aliased full-resolution HDR out
 * (#669 A). With the render-scale valve closed this is the upscaler: the scene
 * fills a corner of its target, and the history is always full size.
 *
 * Why not three's nodes. `TRAANode` needs equal sizes. `TAAUNode` upscales, but
 * reads depth as forward-Z (native WebGPU here is reversed) and takes the scene to
 * fill its whole target, which is exactly what the valve does not do: it moves a
 * viewport inside fixed targets so that a step allocates nothing. The shape is
 * theirs — nearest jittered sample, dilated motion, variance clip — with these
 * differences:
 *
 * - Colours are range-compressed (c / (1 + max c)) before anything is averaged,
 *   so one sun glint cannot own a pixel for a dozen frames.
 * - History is read with a Catmull-Rom filter. This game is always moving, and
 *   bilinear history blurs a little more every frame it is reprojected.
 * - The history's alpha is the farthest distance around the pixel, in metres.
 *   Disocclusion is a comparison of distances, the same for either depth
 *   convention, and no depth texture is kept or copied.
 * - The variance clip works in YCoCg: a bright object leaving a high-contrast wall
 *   finds no room for its colour there, where an RGB box would keep a tint of it.
 * - The current frame's share grows with how far between texels the history was read,
 *   and with how hard the clip had to pull it.
 * - The reactive amount shortens the history where the motion vector is not the
 *   whole story (sceneMotion.ts).
 */
import * as THREE from 'three';
import {
  NodeMaterial,
  NodeUpdateType,
  QuadMesh,
  RendererUtils,
  TempNode,
  type NodeBuilder,
  type NodeFrame,
  type PassNode,
  type Renderer,
  type TextureNode,
} from 'three/webgpu';
import {
  Fn,
  If,
  clamp,
  exp,
  float,
  floor,
  fract,
  ivec2,
  max,
  min,
  mix,
  passTexture,
  perspectiveDepthToViewZ,
  sqrt,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { FloatNode, Vec2Node, Vec3Node, Vec4Node } from '../../../materials/tsl/nodeTypes';
import { HDR_MAX, compressHdr, expandHdr, peak } from './hdrRange';
import { traceEnd, traceName, traceStart } from '../../../debug/trace/traceProbe';

/** The resolve quad and the history copy; the scene pass it reads has already run (#559 D). */
const RESOLVE_SPAN = traceName('post:temporal-resolve');

/** Share of the current frame in a still pixel, and what fast motion adds. */
const CURRENT_WEIGHT = 0.08;
const MOTION_WEIGHT = 0.1;
/** Output pixels per frame at which `MOTION_WEIGHT` is all in. */
const MOTION_WEIGHT_PX = 40;
/** Share of the current frame where the history is read halfway between texels. */
const RESAMPLED_WEIGHT = 0.25;
/** Added where the clip had to pull the history far: it was another surface's. */
const CLIPPED_WEIGHT = 0.3;
/** Share of the current frame where the surface is fully reactive. */
const REACTIVE_WEIGHT = 0.85;
/** Least trust in a sample that landed far from the output pixel's centre. */
const MIN_CONFIDENCE = 0.25;
/** Width of the variance box, in standard deviations: still, and in motion. */
const CLIP_GAMMA_STILL = 1.75;
const CLIP_GAMMA_MOVING = 1.25;
/** Disocclusion slack: a share of the distance, plus metres (a hull moves with the camera; the wall does not). */
const DEPTH_SLACK = 0.06;
const DEPTH_SLACK_M = 0.5;
/** Above this the depth buffer is not the surface on screen (water writes none), so its test means nothing. */
const DEPTH_TEST_REACTIVE_MAX = 0.2;
/** Gaussian fit of a Blackman-Harris window, in pixels². */
const KERNEL = 2.29;

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [-1, -1], [0, -1], [1, -1],
  [-1, 0], [0, 0], [1, 0],
  [-1, 1], [0, 1], [1, 1],
];

/** Luma and two chroma axes: a grey neighbourhood then has no room for a red history, whatever its contrast. */
const toYCoCg = (c: Vec3Node): Vec3Node =>
  vec3(c.dot(vec3(0.25, 0.5, 0.25)), c.x.sub(c.z).mul(0.5), c.dot(vec3(-0.25, 0.5, -0.25)));
const fromYCoCg = (c: Vec3Node): Vec3Node => {
  const base = c.x.sub(c.z);
  return vec3(base.add(c.y), c.x.add(c.z), base.sub(c.y));
};

export interface TemporalResolveInputs {
  /** Scene colour, linear HDR; texel for texel the scene pass's target. */
  color: TextureNode;
  depth: TextureNode;
  motion: TextureNode;
  scenePass: PassNode;
  /** Pixels of the target the scene filled this frame (the valve's viewport). */
  viewport: THREE.Vector2;
  near: FloatNode;
  far: FloatNode;
  /** Unjittered projection, and the previous view from this one. */
  projection: THREE.Matrix4;
  cameraDelta: THREE.Matrix4;
}

const quad = /*@__PURE__*/ new QuadMesh();
const bufferSize = /*@__PURE__*/ new THREE.Vector2();
// run-state: cache — three's save / restore scratch
let rendererState: ReturnType<typeof RendererUtils.resetRendererState>;

export class TemporalResolveNode extends TempNode<'vec4'> {
  /** This frame's jitter, input pixels. */
  readonly jitter = new THREE.Vector2();
  /** True once the resolve has drawn since `drawn` was last cleared: the frame really happened. */
  drawn = false;
  private historyValid = false;
  private readonly uJitter = uniform(this.jitter);
  private readonly uHistoryWeight = uniform(0);
  private readonly history = new THREE.RenderTarget(1, 1, { depthBuffer: false, type: THREE.HalfFloatType });
  private readonly resolved = new THREE.RenderTarget(1, 1, { depthBuffer: false, type: THREE.HalfFloatType });
  private readonly material = new NodeMaterial();
  private readonly output: TextureNode;

  constructor(private readonly inputs: TemporalResolveInputs) {
    super('vec4');
    this.updateBeforeType = NodeUpdateType.FRAME;
    this.history.texture.name = 'temporal.history';
    this.resolved.texture.name = 'temporal.resolved';
    this.material.name = 'TemporalResolve';
    this.output = passTexture(this as never, this.resolved.texture);
  }

  /** The resolved frame. Alpha is the history's distance channel, not opacity: read `.rgb`. */
  getTextureNode(): TextureNode {
    return this.output;
  }

  /** The next frame starts over: a camera cut, or a pipeline that sat parked. */
  resetHistory(): void {
    this.historyValid = false;
  }

  setSize(width: number, height: number): void {
    if (this.history.width === width && this.history.height === height) return;
    this.history.setSize(width, height);
    this.resolved.setSize(width, height);
    this.historyValid = false;
  }

  override updateBefore(frame: NodeFrame): undefined {
    const renderer = frame.renderer as unknown as Renderer;
    // The scene first, so the span below is the resolve's own.
    frame.updateBeforeNode(this.inputs.scenePass);
    const traced = traceStart();
    rendererState = RendererUtils.resetRendererState(renderer, rendererState);
    renderer.getDrawingBufferSize(bufferSize);
    this.setSize(bufferSize.width, bufferSize.height);
    this.uHistoryWeight.value = this.historyValid ? 1 : 0;

    renderer.setRenderTarget(this.resolved);
    quad.material = this.material;
    quad.name = 'TemporalResolve';
    quad.render(renderer);
    renderer.setRenderTarget(null);
    renderer.copyTextureToTexture(this.resolved.texture, this.history.texture);

    RendererUtils.restoreRendererState(renderer, rendererState);
    this.historyValid = true;
    this.drawn = true;
    traceEnd(RESOLVE_SPAN, traced);
    return undefined;
  }

  override setup(builder: NodeBuilder): TextureNode {
    const reversed = (builder.renderer as unknown as { reversedDepthBuffer: boolean }).reversedDepthBuffer === true;
    this.material.fragmentNode = this.resolve(reversed);
    this.material.needsUpdate = true;
    return this.output;
  }

  override dispose(): void {
    this.history.dispose();
    this.resolved.dispose();
    this.material.dispose();
    super.dispose();
  }

  private resolve(reversed: boolean): Vec4Node {
    const { color, depth, motion, near, far } = this.inputs;
    const uViewport = uniform(this.inputs.viewport);
    const uProjection = uniform(this.inputs.projection);
    const uCameraDelta = uniform(this.inputs.cameraDelta);
    const uHistoryValid = this.uHistoryWeight;
    const history = texture(this.history.texture);
    const distanceOf = (d: FloatNode): FloatNode => perspectiveDepthToViewZ(d, near, far).negate();

    /** Catmull-Rom over 4 × 4 texels in five bilinear taps (the corners dropped, the rest renormalised). */
    const sampleHistory = (at: Vec2Node): Vec3Node => {
      const size = vec2(history.size(0 as never) as never) as Vec2Node;
      const position = at.mul(size);
      const base = floor(position.sub(0.5)).add(0.5).toVar();
      const f = position.sub(base).toVar();
      const w0 = f.mul(f.mul(f.mul(-0.5).add(1)).sub(0.5)).toVar();
      const w1 = f.mul(f).mul(f.mul(1.5).sub(2.5)).add(1);
      const w2 = f.mul(f.mul(f.mul(-1.5).add(2)).add(0.5)).toVar();
      const w3 = f.mul(f).mul(f.mul(0.5).sub(0.5)).toVar();
      const w12 = w1.add(w2).toVar();
      const texel = vec2(1, 1).div(size);
      const p0 = base.sub(1).mul(texel).toVar();
      const p3 = base.add(2).mul(texel).toVar();
      const p12 = base.add(w2.div(w12)).mul(texel).toVar();
      const tap = (x: FloatNode, y: FloatNode, weight: FloatNode) =>
        vec4(history.sample(vec2(x, y)).level(0 as never).rgb, 1).mul(weight);
      const sum = tap(p12.x, p12.y, w12.x.mul(w12.y))
        .add(tap(p0.x, p12.y, w0.x.mul(w12.y)))
        .add(tap(p3.x, p12.y, w3.x.mul(w12.y)))
        .add(tap(p12.x, p0.y, w12.x.mul(w0.y)))
        .add(tap(p12.x, p3.y, w12.x.mul(w3.y)));
      return clamp(sum.rgb.div(sum.a), 0, HDR_MAX);
    };

    return Fn((): Vec4Node => {
      const at = uv();
      // Output pixel centre in the scene's pixels. Texel m holds the content at m + 0.5 − jitter.
      const position = at.mul(uViewport).toVar();
      const lastTexel = uViewport.sub(1);
      const nearest = clamp(floor(position.add(this.uJitter)), vec2(0, 0), lastTexel).toVar();

      // One walk of the 3 × 3: colour moments, the reconstructed colour, the closest and farthest depth.
      const sum = vec3(0).toVar();
      const weightSum = float(0).toVar();
      const mean = vec3(0).toVar();
      const square = vec3(0).toVar();
      const closest = float(reversed ? -1 : 2).toVar();
      const farthest = float(reversed ? 2 : -1).toVar();
      const closestTexel = vec2(nearest).toVar();
      for (const [x, y] of NEIGHBOURS) {
        const texel = clamp(nearest.add(vec2(x, y)), vec2(0, 0), lastTexel).toVar();
        const c = toYCoCg(compressHdr(clamp(color.load(ivec2(texel)).rgb, 0, HDR_MAX))).toVar();
        const offset = position.sub(texel.add(0.5).sub(this.uJitter)).toVar();
        const weight = exp(offset.dot(offset).mul(-KERNEL)).toVar();
        sum.addAssign(c.mul(weight));
        weightSum.addAssign(weight);
        mean.addAssign(c);
        square.addAssign(c.mul(c));
        const d = depth.load(ivec2(texel)).r.toVar();
        If(reversed ? d.greaterThan(closest) : d.lessThan(closest), () => {
          closest.assign(d);
          closestTexel.assign(texel);
        });
        farthest.assign(reversed ? min(farthest, d) : max(farthest, d));
      }
      const current = sum.div(max(weightSum, 1e-5)).toVar();
      mean.divAssign(NEIGHBOURS.length);
      const deviation = sqrt(max(square.div(NEIGHBOURS.length).sub(mean.mul(mean)), vec3(0)));

      // Motion of the closest surface around the pixel, so an edge's soft pixels travel with the edge.
      const moved = motion.load(ivec2(closestTexel)).toVar();
      const reactive = clamp(max(moved.z, motion.load(ivec2(nearest)).z), 0, 1).toVar();
      const shift = moved.xy.mul(vec2(0.5, -0.5)).toVar();
      const before = at.sub(shift).toVar();
      const outputSize = vec2(history.size(0 as never) as never) as Vec2Node;
      const travel = shift.mul(outputSize).length().toVar();

      // Where this surface would have been last frame if only the camera moved, against what was there.
      const distance = distanceOf(closest).toVar();
      const ndc = vec2(at.x.mul(2).sub(1), float(1).sub(at.y.mul(2)));
      const slope = ndc
        .add(vec2(uProjection.mul(vec4(0, 0, 1, 0)).xy))
        .div(vec2(uProjection.mul(vec4(1, 0, 0, 0)).x, uProjection.mul(vec4(0, 1, 0, 0)).y));
      const expected = uCameraDelta.mul(vec4(vec3(slope, -1).mul(distance), 1)).z.negate();
      const historyDistance = history.load(ivec2(clamp(before.mul(outputSize), vec2(0, 0), outputSize.sub(1)))).a;
      const wasHidden = historyDistance
        .lessThan(expected.mul(1 - DEPTH_SLACK).sub(DEPTH_SLACK_M))
        .and(reactive.lessThan(DEPTH_TEST_REACTIVE_MAX));
      const onScreen = before.greaterThanEqual(vec2(0, 0)).all().and(before.lessThanEqual(vec2(1, 1)).all());
      const usable = uHistoryValid.greaterThan(0.5).and(onScreen).and(wasHidden.not());

      // History, clipped towards the mean until it is a colour this neighbourhood could have.
      const old = toYCoCg(compressHdr(sampleHistory(before))).toVar();
      const gamma = mix(CLIP_GAMMA_STILL, CLIP_GAMMA_MOVING, max(clamp(travel, 0, 1), reactive));
      const extent = deviation.mul(gamma).add(1e-4);
      const away = old.sub(mean).toVar();
      const overshoot = peak(away.div(extent).abs());
      const clipped = mean.add(away.div(max(overshoot, 1)));

      // How much of this frame to take: more in motion, more where reactive, less where no sample landed close by.
      const toSample = position.sub(nearest.add(0.5).sub(this.uJitter));
      const toOutputPx = outputSize.x.div(uViewport.x);
      const landed = max(exp(toSample.dot(toSample).mul(toOutputPx).mul(toOutputPx).mul(-KERNEL)), MIN_CONFIDENCE);
      // A history read between texels loses a little detail, every frame again: take more of the
      // current one the farther between, or a line one pixel wide fades out under a slow pan.
      const between = fract(before.mul(outputSize).sub(0.5));
      const spread = between.mul(between.oneMinus()).mul(4);
      const resampled = max(spread.x, spread.y).toVar();
      const confidence = mix(landed, float(1), resampled);
      const share = mix(float(CURRENT_WEIGHT), float(RESAMPLED_WEIGHT), resampled)
        .add(clamp(travel.div(MOTION_WEIGHT_PX), 0, 1).mul(MOTION_WEIGHT))
        .mul(confidence)
        .add(clamp(overshoot.sub(1), 0, 1).mul(CLIPPED_WEIGHT));
      const weight = usable.select(mix(share, REACTIVE_WEIGHT, reactive), float(1));

      const blended = clamp(fromYCoCg(mix(clipped, current, weight)), 0, 1);
      return vec4(min(expandHdr(blended), vec3(HDR_MAX)), min(distanceOf(farthest), HDR_MAX)) as Vec4Node;
    })();
  }
}
