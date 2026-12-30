/**
 * nodePostPipeline — the post stack (epic #434 B2): three's node `RenderPipeline`
 * (three 0.185's name for `PostProcessing`) driving one TSL graph:
 *
 *   scene (→ temporal resolve) → GTAO (+ denoise) → depth of field (Photo mode) → god rays (additive) → bloom (additive) → hue/saturation
 *         → chromatic aberration → vignette → waterfall rainbow
 *         → output transform → SMAA (when the AA tier is `smaa`)
 *
 * Cheap effects are always in the graph and go inert via their uniforms. The
 * expensive ones — GTAO, bloom, the god-ray march, and the chromatic-aberration
 * render-to-texture — are *structural*: `setStructure` swaps in the graph of the
 * passes the quality preset asks for, so Low never pays for passes it has
 * switched off. Each structure is built once and kept (its own `RenderPipeline`
 * and passes) until the pipeline is disposed, so a preset change that returns to
 * one compiles nothing (#668 B); an inactive structure's render targets are
 * parked small.
 *
 * Anti-aliasing is one mapping, the same on native WebGPU and its WebGL2 backend
 * (`PostAaTier`, `aaSceneSamples`): `msaa4` renders the scene pass into a 4-sample
 * target, `smaa` runs SMAA after the output transform, `none` neither. `traa`
 * (#669 A) jitters the camera and resolves the scene against its own history, AO
 * included, before anything else reads it (temporal/). The sample count and the
 * motion output that `traa` needs belong to the scene pass's render target, so
 * they are fixed per pipeline; the driver builds a new one when the tier crosses
 * them. Whatever the tier, the scene's upscale is sharpened as the render-scale
 * valve closes (`sharpnessFor`).
 *
 * `three/webgpu` is ~800 kB, so this module is only reached through
 * `loadNodePost()` (see nodePostLoader.ts), which the node renderer awaits.
 */
import * as THREE from 'three';
import { RenderPipeline, type Node, type TextureNode, type WebGPURenderer } from 'three/webgpu';
import {
  clamp,
  convertToTexture,
  float,
  mix,
  pass,
  perspectiveDepthToViewZ,
  renderOutput,
  screenUV,
  smoothstep,
  vec2,
  vec4,
} from 'three/tsl';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import { smaa } from 'three/examples/jsm/tsl/display/SMAANode.js';
import { aaSceneSamples, type PostAaTier, type PostFrameParams } from './postFrameParams';
import { aoFromDepth, asVec4, denoiseFromDepth } from './postNodes';
import { createPostEffects, type SceneSampler } from './postEffects';
import { createPostUniforms, updatePostUniforms } from './postUniforms';
import type { TemporalResolveNode } from './temporal/temporalResolve';
import { createTemporalScene, type TemporalScene } from './temporal/temporalScene';
import { sharpenScene } from './temporal/sharpen';
import { sharpnessFor } from './temporal/temporalMath';
import type { FloatNode, Vec4Node } from '../../materials/tsl/nodeTypes';
import type { ScenePassOutputs } from '../../rendering/scenePassOutputs';
import { renderScaleViewport } from '../../rendering/renderScaleViewport';

/** Which expensive passes are in the graph. Each combination is its own output graph. */
export interface NodePostStructure {
  bloom: boolean;
  ssao: boolean;
  godRays: boolean;
  chromatic: boolean;
  /** Anti-aliasing tier; `msaa4` and `traa` change the scene pass itself, so crossing them takes another pipeline. */
  aa: PostAaTier;
}

const AA_KEY: Record<PostAaTier, string> = { none: '-', smaa: 'S', msaa4: 'M', traa: 'T' };

export function nodePostStructureKey(s: NodePostStructure): string {
  return `${+s.bloom}${+s.ssao}${+s.godRays}${+s.chromatic}${AA_KEY[s.aa]}`;
}

export interface NodePostPipeline {
  /** The active structure's pipeline. */
  readonly pipeline: RenderPipeline;
  /** Samples of the scene pass's render target (`aaSceneSamples` of the tier it was built with). */
  readonly samples: number;
  /** The scene pass writes motion, so this pipeline can run `traa` (and the two single-sample tiers). */
  readonly temporal: boolean;
  /** What the scene pass writes besides colour; null when that is all. */
  readonly sceneOutputs: ScenePassOutputs | null;
  /**
   * Switch to `structure`, building its graph the first time it is asked for.
   * Returns true when the active graph changed. Throws when `structure.aa`
   * needs another scene pass (its sample count, or motion): that is another pipeline.
   */
  setStructure(structure: NodePostStructure): boolean;
  /** Shrink every render target (`PARKED_SIZE`); the next `render` sizes the active ones again. */
  park(): void;
  /** Push one frame's parameters into the graph's uniforms. */
  update(params: PostFrameParams): void;
  render(): void;
  setRenderScale(scale: number): void;
  dispose(): void;
}

/** GTAO runs at half resolution, not full-res. */
const AO_RESOLUTION_SCALE = 0.5;
/** View distance (m) over which AO fades to none. */
const AO_FADE_START = 40;
const AO_FADE_END = 80;
const _sceneViewport = { x: 0, y: 0, width: 1, height: 1 };

/** One structure's graph: its pipeline and the passes that own targets and programs. */
interface PostVariant {
  readonly pipeline: RenderPipeline;
  readonly owned: Node[];
  /** The temporal resolve, when the structure has one. */
  readonly resolve: TemporalResolveNode | null;
}

/** Side of an inactive pass's targets: small, and still non-zero after GTAO's half scale and bloom's five mips. */
export const PARKED_SIZE = 32;

/**
 * Give an inactive pass's targets back; `BloomNode`, `GTAONode`, `SMAANode` and `RTTNode` resize in
 * `updateBefore`. A `BloomNode` three has not built yet is left alone: its `setSize` writes to blur
 * materials that only `setup` creates, so it threw, and the driver then retried it on every frame.
 * Unbuilt, its targets are still 1×1, so there is nothing to give back.
 */
function parkNode(node: Node): void {
  const pass = node as Node & { setSize?(width: number, height: number): void; _separableBlurMaterials?: unknown[] };
  if (pass._separableBlurMaterials?.length === 0) return;
  pass.setSize?.(PARKED_SIZE, PARKED_SIZE);
}

export function createNodePostPipeline(
  renderer: WebGPURenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  initial: NodePostStructure,
): NodePostPipeline {
  const samples = aaSceneSamples(initial.aa);

  // One set, shared across structures.
  const u = createPostUniforms();

  // The scene pass is structure-independent: build it once. Its target is
  // multisampled for the `msaa4` tier only. GTAO and the god-ray march read its
  // depth either way: the WebGL2 backend resolves the depth renderbuffer into the
  // depth texture, and native WebGPU samples the multisampled depth texture
  // through `textureLoad` (sample 0) — see `aaSceneSamples`.
  const scenePass = pass(scene, camera, { samples });
  const sceneColorTexture = scenePass.getTextureNode('output');
  const sceneDepthTexture = scenePass.getTextureNode('depth');
  const sceneViewport = new THREE.Vector2(1, 1);
  const temporal: TemporalScene | null =
    initial.aa === 'traa'
      ? createTemporalScene({
          renderer,
          camera,
          scenePass,
          viewport: sceneViewport,
          near: u.cameraNear,
          far: u.cameraFar,
        })
      : null;
  let renderScale = 1;
  const setSceneViewport = (scale: number) => {
    const targetWidth = Math.max(1, renderer.domElement.width);
    const targetHeight = Math.max(1, renderer.domElement.height);
    const rect = renderScaleViewport(
      targetWidth,
      targetHeight,
      scale,
      _sceneViewport,
      'render-target-pixels',
    );
    const width = rect.width;
    const height = rect.height;
    scenePass.setViewport(rect.x, rect.y, width, height);
    scenePass.setScissor(rect.x, rect.y, width, height);
    sceneViewport.set(width, height);
    u.depthTexel.value.set(1 / targetWidth, 1 / targetHeight);
    u.depthUvMax.value.set(
      Math.max(0.5, width - 0.5) / targetWidth,
      Math.max(0.5, height - 0.5) / targetHeight,
    );
  };
  setSceneViewport(renderScale);

  const effects = createPostEffects(u, sceneDepthTexture);

  // ── Structure ────────────────────────────────────────────────────────────
  const variants = new Map<string, PostVariant>();
  let activeKey = '';
  let active: PostVariant;

  const build = (s: NodePostStructure): PostVariant => {
    const pipeline = new RenderPipeline(renderer);
    const owned: Node[] = [];
    let resolve: TemporalResolveNode | null = null;

    const sceneUv = clamp(screenUV.mul(u.renderScale), u.depthTexel.mul(0.5), u.depthUvMax);
    let sceneAt: SceneSampler = (_, at) => sceneColorTexture.sample(at);
    let occlusion: FloatNode | null = null;

    if (s.ssao) {
      // Normals are reconstructed from depth (no MRT), so every scene material
      // — including the project's custom node materials — works unchanged.
      const aoPass = aoFromDepth(sceneDepthTexture, camera);
      aoPass.resolutionScale = AO_RESOLUTION_SCALE;
      owned.push(aoPass);
      // Raw GTAO carries its per-pixel noise pattern, so blur it.
      const aoDenoised = asVec4(denoiseFromDepth(aoPass.getTextureNode(), sceneDepthTexture, camera));
      owned.push(aoDenoised);
      // Depth-reconstructed normals fall apart at range — the sky dome and
      // far walls band into stripes, and GTAO leaves far-plane pixels
      // unwritten — so AO fades out with view distance. It is for contact
      // shadows in crevices, which are all near the player.
      const viewDistance = perspectiveDepthToViewZ(sceneDepthTexture.r, u.cameraNear, u.cameraFar).negate();
      const fade = smoothstep(AO_FADE_START, AO_FADE_END, viewDistance);
      occlusion = mix(
        float(1),
        mix(aoDenoised.r, float(1), fade),
        u.ssaoEnabled,
      );
    }

    if (s.aa === 'traa' && temporal) {
      // AO before the resolve: it is computed from this frame's jittered depth, so
      // it has to be averaged with it or its edges would swim by half a pixel.
      // (The valve turns AO off, so the full-target copy never meets a small viewport.)
      let input: TextureNode = sceneColorTexture;
      if (occlusion) {
        const lit = convertToTexture(vec4(sceneColorTexture.sample(screenUV).rgb.mul(occlusion), 1));
        owned.push(lit);
        input = lit;
        occlusion = null;
      }
      resolve = temporal.createResolve(input);
      owned.push(resolve);
      const resolved = resolve.getTextureNode();
      // The resolve's alpha is its history's depth channel, not opacity.
      sceneAt = (uv) => vec4(resolved.sample(uv).rgb, 1);
    }

    const upscaled = sceneAt(screenUV, sceneUv);
    const sharpened = sharpenScene(
      upscaled.rgb,
      (dx, dy) => {
        const at = screenUV.add(u.depthTexel.mul(vec2(dx, dy)));
        return sceneAt(at, clamp(at.mul(u.renderScale), u.depthTexel.mul(0.5), u.depthUvMax)).rgb;
      },
      u.sharpness,
    );
    let color: Vec4Node = vec4(occlusion ? sharpened.mul(occlusion) : sharpened, upscaled.a);

    color = effects.depthOfField(color, sceneAt);

    if (s.godRays) {
      color = vec4(color.rgb.add(effects.godRays(sceneAt)), color.a);
    }

    if (s.bloom) {
      // BloomNode adopts node arguments as-is, so the long-lived uniforms keep
      // their per-frame writes across structures.
      const bloomPass = bloom(color, u.bloomStrength, u.bloomRadius, u.bloomThreshold);
      owned.push(bloomPass);
      color = vec4(color.rgb.add(bloomPass.rgb), color.a);
    }

    // Photo mode's exposure: a linear gain ahead of the output transform (1 outside it).
    color = vec4(color.rgb.mul(u.photoExposure), color.a);
    color = effects.hueSaturation(color);

    if (s.chromatic) {
      const tex = convertToTexture(color);
      owned.push(tex);
      color = effects.chromatic(tex);
    }

    color = effects.rainbow(effects.vignette(color));

    if (s.aa === 'smaa') {
      // SMAA wants display-referred input, so the output transform moves
      // inside the graph (renderOutput reads the renderer's tone mapping and
      // colour space) and the pipeline's own one is switched off — still
      // exactly one tone-map and one sRGB encode per frame.
      const aaPass = asVec4(smaa(renderOutput(color)));
      owned.push(aaPass);
      color = aaPass;
      pipeline.outputColorTransform = false;
    }

    pipeline.outputNode = color;
    return { pipeline, owned, resolve };
  };

  const setStructure = (s: NodePostStructure) => {
    if (aaSceneSamples(s.aa) !== samples) {
      throw new Error(`[Post] AA tier ${s.aa} needs a new pipeline: the scene pass has ${samples} samples.`);
    }
    if (s.aa === 'traa' && !temporal) {
      throw new Error('[Post] AA tier traa needs a new pipeline: this scene pass writes no motion.');
    }
    const key = nodePostStructureKey(s);
    if (key === activeKey) return false;
    if (activeKey) active.owned.forEach(parkNode);
    activeKey = key;
    let variant = variants.get(key);
    if (!variant) {
      variant = build(s);
      variants.set(key, variant);
    }
    active = variant;
    return true;
  };

  setStructure(initial);

  return {
    get pipeline() {
      return active.pipeline;
    },
    samples,
    temporal: temporal !== null,
    sceneOutputs: temporal?.outputs ?? null,
    setStructure,
    park() {
      active.owned.forEach(parkNode);
      // The scene target too: under msaa4 it is the largest of all.
      scenePass.setSize(PARKED_SIZE, PARKED_SIZE);
    },
    update(params) {
      updatePostUniforms(u, params, camera);
    },
    setRenderScale(scale) {
      renderScale = Number.isFinite(scale) ? Math.min(1, Math.max(0.5, scale)) : 1;
      u.renderScale.value = renderScale;
      u.ssaoEnabled.value = renderScale === 1 ? 1 : 0;
      setSceneViewport(renderScale);
    },
    render() {
      const { pipeline, resolve } = active;
      u.sharpness.value = sharpnessFor(renderScale, resolve !== null);
      if (temporal) temporal.render(resolve, () => pipeline.render());
      else pipeline.render();
    },
    dispose() {
      for (const variant of variants.values()) {
        for (const node of variant.owned) node.dispose();
        variant.pipeline.dispose();
      }
      variants.clear();
      scenePass.dispose();
    },
  };
}
