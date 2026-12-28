/**
 * nodePostPipeline — the post stack (epic #434 B2): three's node `RenderPipeline`
 * (three 0.185's name for `PostProcessing`) driving one TSL graph:
 *
 *   scene → GTAO (+ denoise) → depth of field (Photo mode) → god rays (additive) → bloom (additive) → hue/saturation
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
 * target, `smaa` runs SMAA after the output transform, `none` neither. The sample
 * count belongs to the scene pass's render target, so it is fixed per pipeline;
 * the driver builds a new pipeline when the tier crosses it.
 *
 * `three/webgpu` is ~800 kB, so this module is only reached through
 * `loadNodePost()` (see nodePostLoader.ts), which the node renderer awaits.
 */
import * as THREE from 'three';
import { RenderPipeline, type Node, type WebGPURenderer } from 'three/webgpu';
import {
  Break,
  Fn,
  If,
  Loop,
  abs,
  clamp,
  convertToTexture,
  cos,
  dot,
  float,
  floor,
  fract,
  int,
  length,
  max,
  mix,
  normalize,
  pass,
  perspectiveDepthToViewZ,
  renderOutput,
  screenUV,
  sin,
  smoothstep,
  sqrt,
  step,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import { smaa } from 'three/examples/jsm/tsl/display/SMAANode.js';
import { aaSceneSamples, type PostAaTier, type PostFrameParams } from './postFrameParams';
import { aoFromDepth, asVec4, denoiseFromDepth } from './postNodes';
import type { FloatNode, Vec2Node, Vec4Node } from '../../materials/tsl/nodeTypes';
import { renderScaleViewport } from '../../rendering/renderScaleViewport';
import { photoLook, photoExposureScale } from '../../systems/photo/photoLook';

/** Which expensive passes are in the graph. Each combination is its own output graph. */
export interface NodePostStructure {
  bloom: boolean;
  ssao: boolean;
  godRays: boolean;
  chromatic: boolean;
  /** Anti-aliasing tier; `msaa4` is the scene pass's sample count, so it is fixed per pipeline. */
  aa: PostAaTier;
}

const AA_KEY: Record<PostAaTier, string> = { none: '-', smaa: 'S', msaa4: 'M' };

export function nodePostStructureKey(s: NodePostStructure): string {
  return `${+s.bloom}${+s.ssao}${+s.godRays}${+s.chromatic}${AA_KEY[s.aa]}`;
}

export interface NodePostPipeline {
  /** The active structure's pipeline. */
  readonly pipeline: RenderPipeline;
  /** Samples of the scene pass's render target (`aaSceneSamples` of the tier it was built with). */
  readonly samples: number;
  /**
   * Switch to `structure`, building its graph the first time it is asked for.
   * Returns true when the active graph changed. Throws when `structure.aa`
   * would change the scene pass's sample count: that needs another pipeline.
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
/**
 * UnrealBloomPass's composite multiplies by 3.0 "for backwards compatibility
 * with previous alpha-based intensity"; BloomNode's doesn't. `PostFrameParams`
 * strengths were tuned on UnrealBloomPass, so scale here to get the same glow
 * (the post parity gate measured a 14% luma gap without it — #466 Phase A).
 */
export const UNREAL_BLOOM_STRENGTH_SCALE = 3;
/** Upper bound of the god-ray march; `samples` breaks out earlier (uniformly). */
const GOD_RAY_MAX_SAMPLES = 64;
/** Taps of Photo mode's depth-of-field disc blur (a golden-angle spiral). */
const DOF_TAPS = 14;
/** Largest blur radius, as a fraction of the frame height. */
const DOF_MAX_RADIUS = 0.022;
const _sceneViewport = { x: 0, y: 0, width: 1, height: 1 };

/** One structure's graph: its pipeline and the passes that own targets and programs. */
interface PostVariant {
  readonly pipeline: RenderPipeline;
  readonly owned: Node[];
}

/** Side of an inactive pass's targets: small, and still non-zero after GTAO's half scale and bloom's five mips. */
export const PARKED_SIZE = 32;

/** Give an inactive pass's targets back; `BloomNode`, `GTAONode`, `SMAANode` and `RTTNode` resize in `updateBefore`. */
function parkNode(node: Node): void {
  (node as Node & { setSize?(width: number, height: number): void }).setSize?.(PARKED_SIZE, PARKED_SIZE);
}

export function createNodePostPipeline(
  renderer: WebGPURenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  initial: NodePostStructure,
): NodePostPipeline {
  const samples = aaSceneSamples(initial.aa);

  // ── Uniforms (one set, shared across structure rebuilds) ─────────────────
  const u = {
    bloomStrength: uniform(0.5),
    bloomRadius: uniform(0.5),
    bloomThreshold: uniform(0.8),
    saturation: uniform(0),
    chromaticAmount: uniform(0.001),
    chromaticCenter: uniform(new THREE.Vector2(0.5, 0.5)),
    chromaticRadius: uniform(0.8),
    vignetteOffset: uniform(0.35),
    vignetteDarkness: uniform(0.5),
    vignetteEnabled: uniform(1),
    godRaysIntensity: uniform(0),
    sunScreenPosition: uniform(new THREE.Vector2(0.5, 0.2)),
    sunColor: uniform(new THREE.Color('#fff4e0')),
    rayLength: uniform(0.4),
    samples: uniform(16, 'int'),
    decay: uniform(0.95),
    exposure: uniform(0.18),
    density: uniform(0.96),
    wallOcclusion: uniform(0.9),
    time: uniform(0),
    rainbowIntensity: uniform(0),
    aspectRatio: uniform(1),
    // The scene camera's clip planes; the pipeline quad renders with its own camera.
    cameraNear: uniform(0.1),
    cameraFar: uniform(1000),
    renderScale: uniform(1),
    depthTexel: uniform(new THREE.Vector2(1, 1)),
    depthUvMax: uniform(new THREE.Vector2(1, 1)),
    ssaoEnabled: uniform(1),
    // Photo mode (E.1): neutral at 1 / 0, so a run outside it is unchanged.
    photoExposure: uniform(1),
    dofAmount: uniform(0),
    dofFocus: uniform(12),
  };

  // The scene pass is structure-independent: build it once. Its target is
  // multisampled for the `msaa4` tier only. GTAO and the god-ray march read its
  // depth either way: the WebGL2 backend resolves the depth renderbuffer into the
  // depth texture, and native WebGPU samples the multisampled depth texture
  // through `textureLoad` (sample 0) — see `aaSceneSamples`.
  const scenePass = pass(scene, camera, { samples });
  const sceneColorTexture = scenePass.getTextureNode('output');
  const sceneDepthTexture = scenePass.getTextureNode('depth');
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
    u.depthTexel.value.set(1 / targetWidth, 1 / targetHeight);
    u.depthUvMax.value.set(
      Math.max(0.5, width - 0.5) / targetWidth,
      Math.max(0.5, height - 0.5) / targetHeight,
    );
  };
  setSceneViewport(renderScale);

  // ── God rays: radial march toward the sun, gated by depth edges and mist noise ──
  // Control flow stays uniform (loop bound + break come from uniforms; the
  // off-screen early-out is a mask, not a break) so WGSL accepts the texture
  // samples inside the loop.
  const hash = Fn(([p]: [Vec2Node]) => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453)));
  const valueNoise = Fn(([p]: [Vec2Node]) => {
    const i = floor(p);
    const f = fract(p).toVar();
    f.assign(f.mul(f).mul(float(3.0).sub(f.mul(2.0))));
    return mix(
      mix(hash(i), hash(i.add(vec2(1, 0))), f.x),
      mix(hash(i.add(vec2(0, 1))), hash(i.add(vec2(1, 1))), f.x),
      f.y,
    );
  });

  const godRays = Fn(() => {
    const result = vec3(0).toVar();
    If(u.godRaysIntensity.greaterThan(0), () => {
      const uv = screenUV;
      const delta = u.sunScreenPosition.sub(uv);
      const dist = length(delta);
      const direction = normalize(delta.add(vec2(1e-6, 0)));
      const currentDepthUv = clamp(
        uv.mul(u.renderScale),
        u.depthTexel.mul(0.5),
        u.depthUvMax,
      );
      const currentDepth = sceneDepthTexture.sample(currentDepthUv).r;
      const samplesF = max(float(u.samples), 1.0);
      const sampleDist = u.rayLength.div(samplesF);
      const samplePos = vec2(uv).toVar();
      const sampleWeight = float(1).toVar();
      const inside = float(1).toVar();
      const illumination = float(0).toVar();

      Loop({ start: int(0), end: int(GOD_RAY_MAX_SAMPLES), type: 'int', condition: '<' }, ({ i }) => {
        If(i.greaterThanEqual(u.samples), () => {
          Break();
        });
        samplePos.addAssign(direction.mul(sampleDist));
        inside.mulAssign(
          step(0.0, samplePos.x).mul(step(samplePos.x, 1.0)).mul(step(0.0, samplePos.y)).mul(step(samplePos.y, 1.0)),
        );
        const sampleUv = clamp(samplePos, 0.0, 1.0);
        const scaledSampleUv = clamp(
          sampleUv.mul(u.renderScale),
          u.depthTexel.mul(0.5),
          u.depthUvMax,
        );
        const luminance = dot(sceneColorTexture.sample(scaledSampleUv).rgb, vec3(0.299, 0.587, 0.114));
        const sampleDepth = sceneDepthTexture.sample(scaledSampleUv).r;
        const t = u.time;
        const mistNoise = valueNoise(sampleUv.mul(8.0).add(vec2(t.mul(0.02), t.mul(-0.01)))).mul(0.5).add(0.5);
        const depthDelta = abs(sampleDepth.sub(currentDepth));
        const edgeAttenuation = float(1).sub(smoothstep(0.008, 0.085, depthDelta).mul(u.wallOcclusion));
        const mistDensity = u.density.mul(mistNoise).mul(edgeAttenuation);
        illumination.addAssign(luminance.mul(sampleWeight).mul(mistDensity).mul(inside));
        sampleWeight.mulAssign(u.decay);
      });

      const lit = clamp(illumination.mul(u.exposure.div(samplesF)), 0.0, 1.0);
      const sunFade = smoothstep(1.0, 0.15, dist);
      // The rays blend additively (src + dst), so the composite
      // contribution is rayColor itself.
      result.assign(u.sunColor.mul(lit).mul(u.godRaysIntensity).mul(sunFade).mul(step(0.0005, dist)));
    });
    return result;
  });

  // ── Photo mode depth of field: a disc blur whose radius follows |depth − focus| ──
  // Inert (one uniform branch) unless Photo mode raises `dofAmount`. Samples the
  // scene colour, so AO / bloom / grading apply on top of the blur.
  const depthOfField = Fn(([base]: [Vec4Node]) => {
    const out = vec4(base).toVar();
    If(u.dofAmount.greaterThan(0), () => {
      const uv = screenUV;
      const depthUv = clamp(uv.mul(u.renderScale), u.depthTexel.mul(0.5), u.depthUvMax);
      const viewZ = perspectiveDepthToViewZ(sceneDepthTexture.sample(depthUv).r, u.cameraNear, u.cameraFar).negate();
      const coc = clamp(abs(viewZ.sub(u.dofFocus)).div(max(viewZ, 0.1)).mul(u.dofAmount), 0.0, 1.0);
      const radius = coc.mul(DOF_MAX_RADIUS);
      const acc = vec3(0).toVar();
      Loop({ start: int(0), end: int(DOF_TAPS), type: 'int', condition: '<' }, ({ i }) => {
        const f = float(i).add(0.5).div(float(DOF_TAPS));
        const angle = float(i).mul(2.39996323);
        const offset = vec2(cos(angle), sin(angle)).mul(sqrt(f)).mul(radius).mul(vec2(float(1.0).div(max(u.aspectRatio, 0.1)), 1.0));
        const tapUv = clamp(uv.add(offset).mul(u.renderScale), u.depthTexel.mul(0.5), u.depthUvMax);
        acc.addAssign(sceneColorTexture.sample(tapUv).rgb);
      });
      const blurred = acc.div(float(DOF_TAPS));
      out.assign(vec4(mix(base.rgb, blurred, smoothstep(0.02, 0.2, coc)), base.a));
    });
    return out;
  });

  // ── Per-pixel grading (always in the graph; inert at neutral uniforms) ────
  // Hue / saturation with hue = 0 (the only value the stack uses).
  const hueSaturation = Fn(([color]: [Vec4Node]) => {
    const rgb = color.rgb.toVar();
    const average = rgb.r.add(rgb.g).add(rgb.b).div(3.0);
    const sat = u.saturation;
    If(sat.greaterThan(0.0), () => {
      rgb.addAssign(average.sub(rgb).mul(float(1.0).sub(float(1.0).div(float(1.001).sub(sat)))));
    }).Else(() => {
      rgb.addAssign(average.sub(rgb).mul(sat.negate()));
    });
    return vec4(rgb, color.a);
  });

  // Chromatic aberration: radial RGB split, strongest at the centre.
  const chromatic = Fn(([tex]: [ReturnType<typeof convertToTexture>]) => {
    const uv = screenUV;
    const delta = uv.sub(u.chromaticCenter);
    const dist = length(delta);
    const direction = normalize(delta.add(vec2(1e-6, 0)));
    const factor = float(1.0).sub(dist.div(u.chromaticRadius)).mul(u.chromaticAmount).max(0.0);
    const r = tex.sample(uv.add(direction.mul(factor))).r;
    const g = tex.sample(uv).g;
    const b = tex.sample(uv.sub(direction.mul(factor))).b;
    return vec4(r, g, b, 1.0);
  });

  // Vignette.
  const vignette = Fn(([color]: [Vec4Node]) => {
    const v = screenUV.sub(0.5).mul(u.vignetteOffset);
    const graded = mix(color.rgb, vec3(float(1.0).sub(u.vignetteDarkness)), dot(v, v));
    return vec4(mix(color.rgb, graded, u.vignetteEnabled), color.a);
  });

  // Waterfall-mist prismatic arc.
  const hue2rgb = Fn(([hIn]: [FloatNode]) => {
    const h = fract(hIn);
    const r = abs(h.mul(6.0).sub(3.0)).sub(1.0);
    const g = float(2.0).sub(abs(h.mul(6.0).sub(2.0)));
    const b = float(2.0).sub(abs(h.mul(6.0).sub(4.0)));
    return clamp(vec3(r, g, b), 0.0, 1.0);
  });
  const rainbow = Fn(([color]: [Vec4Node]) => {
    const out = vec4(color).toVar();
    If(u.rainbowIntensity.greaterThanEqual(0.005), () => {
      // The arc is authored in bottom-left UV; screenUV is top-left.
      const uv = vec2(screenUV.x, float(1.0).sub(screenUV.y));
      const delta = uv.sub(vec2(0.5, 0.52)).mul(vec2(u.aspectRatio, 1.0));
      const dist = length(delta);
      const inner = float(0.2);
      const outer = float(0.37);
      const band = smoothstep(inner.sub(0.03), inner, dist).mul(smoothstep(outer.add(0.03), outer, dist));
      const arcMask = smoothstep(0.06, -0.04, delta.y.div(max(dist, 0.001)));
      const t = clamp(dist.sub(inner).div(max(outer.sub(inner), 0.001)), 0.0, 1.0);
      const spectral = hue2rgb(float(1.0).sub(t).mul(0.75));
      const shimmer = float(0.8).add(sin(u.time.mul(2.5).add(dist.mul(24.0))).mul(0.2));
      const amount = band.mul(arcMask).mul(shimmer).mul(u.rainbowIntensity).mul(0.28);
      out.assign(vec4(color.rgb.add(spectral.mul(amount)), color.a));
    });
    return out;
  });

  // ── Structure ────────────────────────────────────────────────────────────
  const variants = new Map<string, PostVariant>();
  let activeKey = '';
  let active: PostVariant;

  const build = (s: NodePostStructure): PostVariant => {
    const pipeline = new RenderPipeline(renderer);
    const owned: Node[] = [];

    let color: Vec4Node = sceneColorTexture.sample(
      clamp(screenUV.mul(u.renderScale), u.depthTexel.mul(0.5), u.depthUvMax),
    );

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
      const occlusion = mix(
        float(1),
        mix(aoDenoised.r, float(1), fade),
        u.ssaoEnabled,
      );
      color = vec4(color.rgb.mul(occlusion), color.a);
    }

    color = depthOfField(color);

    if (s.godRays) {
      color = vec4(color.rgb.add(godRays()), color.a);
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
    color = hueSaturation(color);

    if (s.chromatic) {
      const tex = convertToTexture(color);
      owned.push(tex);
      color = chromatic(tex);
    }

    color = rainbow(vignette(color));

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
    return { pipeline, owned };
  };

  const setStructure = (s: NodePostStructure) => {
    if (aaSceneSamples(s.aa) !== samples) {
      throw new Error(`[Post] AA tier ${s.aa} needs a new pipeline: the scene pass has ${samples} samples.`);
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
    setStructure,
    park() {
      active.owned.forEach(parkNode);
      // The scene target too: under msaa4 it is the largest of all.
      scenePass.setSize(PARKED_SIZE, PARKED_SIZE);
    },
    update(params) {
      u.bloomStrength.value = params.bloom.strength * UNREAL_BLOOM_STRENGTH_SCALE;
      u.bloomRadius.value = params.bloom.radius;
      u.bloomThreshold.value = params.bloom.threshold;
      u.saturation.value = params.hueSaturation.saturation;
      u.chromaticAmount.value = params.chromatic.enabled ? params.chromatic.amount : 0;
      u.vignetteOffset.value = params.vignette.offset;
      u.vignetteDarkness.value = params.vignette.darkness;
      u.vignetteEnabled.value = params.vignette.enabled ? 1 : 0;

      const g = params.godRays;
      u.godRaysIntensity.value = g.enabled ? g.intensity : 0;
      u.sunScreenPosition.value.copy(g.sunScreenPosition);
      u.sunColor.value.copy(g.sunColor);
      u.rayLength.value = g.rayLength;
      u.samples.value = Math.min(GOD_RAY_MAX_SAMPLES, Math.max(1, Math.round(g.samples)));
      u.decay.value = g.decay;
      u.exposure.value = g.exposure;
      u.density.value = g.density;
      u.wallOcclusion.value = g.wallOcclusion;
      u.time.value = g.time;

      const clip = camera as THREE.PerspectiveCamera;
      if (typeof clip.near === 'number') u.cameraNear.value = clip.near;
      if (typeof clip.far === 'number') u.cameraFar.value = clip.far;

      u.photoExposure.value = photoExposureScale(photoLook.exposureEv);
      u.dofAmount.value = photoLook.dofOn ? photoLook.dofAmount : 0;
      u.dofFocus.value = photoLook.dofFocusM;

      u.rainbowIntensity.value = params.rainbow.intensity;
      u.aspectRatio.value = params.rainbow.aspectRatio;
    },
    setRenderScale(scale) {
      renderScale = Number.isFinite(scale) ? Math.min(1, Math.max(0.5, scale)) : 1;
      u.renderScale.value = renderScale;
      u.ssaoEnabled.value = renderScale === 1 ? 1 : 0;
      setSceneViewport(renderScale);
    },
    render() {
      active.pipeline.render();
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
