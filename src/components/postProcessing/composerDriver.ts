import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import type { Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { SSAOPass } from 'three/examples/jsm/postprocessing/SSAOPass.js';
import type { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { VignetteShader } from 'three/examples/jsm/shaders/VignetteShader.js';
import { HueSaturationShader } from 'three/examples/jsm/shaders/HueSaturationShader.js';
import * as THREE from 'three';
import { createAaTierLatch, type PostFrameParams, type PostTuning } from './postFrameParams';
import { smaaPassModule, ssaoPassModule } from './composerPassModules';
import {
  CHROMATIC_ABERRATION_SHADER,
  DisplayTransformPass,
  GodRaysPass,
  RAINBOW_SHADER,
  RenderScaleUpscalePass,
  SceneRenderPass,
} from './composerPasses';
import { tracePass } from './tracePass';

/** A post driver: three's output effects on WebGLRenderer, or the node pipeline. */
export interface PostDriver {
  apply(params: PostFrameParams): void;
  setRenderScale(scale: number): void;
  render(): void;
  setSize(width: number, height: number, pixelRatio: number): void;
  dispose(): void;
}

/** The GLSL driver, with what tests, the parity page and the warm-up read. */
export interface EffectsDriver extends PostDriver {
  /** The effect list in chain order, as handed to `renderer.setEffects` (enabled or not). */
  readonly effects: readonly Pass[];
  /** Clear this driver's effects from the renderer if they are installed; the driver stays usable. */
  detach(): void;
}

/**
 * Which driver's effects a renderer holds. A renderer has one effect list and
 * applies it to *every* `render()` to the canvas, so a driver installs its
 * list when it renders and clears it when it is done — the warm-up's throwaway
 * drivers (`shaderWarmupRun.ts`) and the live one share one renderer.
 */
const installedDriver = new WeakMap<THREE.WebGLRenderer, object>();

/**
 * GLSL path: three's own HDR output (`outputBufferType: HalfFloatType`,
 * `renderer.setEffects`, r185 `WebGLOutput`). `createGameRenderer` builds the
 * renderer that way; a renderer without it logs three's error and draws plain.
 *
 * Every effect works on linear HDR in the output's half-float targets; three
 * applies the chain's one tone map (`gl.toneMapping`, exposure) and one sRGB
 * encode (`gl.outputColorSpace`) in its final blit — the same transform the
 * node RenderPipeline applies via `outputColorTransform` (#466 Phase A). With
 * SMAA the transform moves into the chain ahead of it (`DisplayTransformPass`).
 *
 * The output owns the targets and their size: CSS-size / ceiling-DPR changes
 * resize them and every effect once, so `setSize` here is a no-op.
 */
export function createComposerDriver(
  gl: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  width: number,
  height: number,
  tuning: PostTuning,
): EffectsDriver {
  const scenePass = new SceneRenderPass(scene, camera);
  const upscalePass = new RenderScaleUpscalePass();

  const resolution = new THREE.Vector2(width, height);

  // Volumetric god rays (slot canyons)
  const godRaysPass = new GodRaysPass(() => scenePass.depthTexture);
  godRaysPass.enabled = false;

  const bloomPass = new UnrealBloomPass(resolution, tuning.bloomIntensity, tuning.bloomRadius, tuning.bloomThreshold);

  // Hue / Saturation (speed-based desaturation)
  const hueSatPass = new ShaderPass(HueSaturationShader);
  hueSatPass.uniforms['hue'].value = 0;
  hueSatPass.uniforms['saturation'].value = 0;

  const chromaticPass = new ShaderPass(CHROMATIC_ABERRATION_SHADER);
  chromaticPass.uniforms['amount'].value = tuning.chromaticBaseOffset;

  const vignettePass = new ShaderPass(VignetteShader);
  vignettePass.uniforms['offset'].value = tuning.vignetteOffset;
  vignettePass.uniforms['darkness'].value = tuning.vignetteDarkness;

  // Rainbow god-ray overlay (waterfall mist prismatic arc)
  const rainbowPass = new ShaderPass(RAINBOW_SHADER);
  rainbowPass.uniforms['intensity'].value = 0;
  rainbowPass.uniforms['aspectRatio'].value = width / Math.max(1, height);

  const displayPass = new DisplayTransformPass();
  displayPass.enabled = false;

  let ssaoPass: SSAOPass | undefined;
  let smaaPass: SMAAPass | undefined;
  let disposed = false;
  const effects: Pass[] = [];
  let effectsDirty = true;
  const rebuildEffects = () => {
    effects.length = 0;
    effects.push(scenePass, upscalePass);
    if (ssaoPass) effects.push(ssaoPass);
    effects.push(godRaysPass, bloomPass, hueSatPass, chromaticPass, vignettePass, rainbowPass);
    if (smaaPass) effects.push(displayPass, smaaPass);
    effectsDirty = true;
    // One span per pass on the trace timeline (#559 D); idempotent per instance.
    tracePass(scenePass, 'scene');
    if (ssaoPass) tracePass(ssaoPass, 'ssao');
    tracePass(godRaysPass, 'god-rays');
    tracePass(bloomPass, 'bloom');
    tracePass(hueSatPass, 'hue-sat');
    tracePass(chromaticPass, 'chromatic');
    tracePass(vignettePass, 'vignette');
    tracePass(rainbowPass, 'rainbow');
    if (smaaPass) {
      tracePass(displayPass, 'display');
      tracePass(smaaPass, 'smaa');
    }
  };
  rebuildEffects();

  // Ambient occlusion — contact shadows in canyon crevices (wall/floor joins,
  // rock clusters). Sits right after the scene render so god rays/bloom/vignette
  // are applied on top of the occluded image. Gated off on low/medium via
  // effectPresence.ssao, so its code and its render targets only exist once a
  // frame asks for it (the import is kicked off from the pipeline's mount).
  const ensureSsaoPass = () => {
    if (ssaoPass || disposed) return;
    const mod = ssaoPassModule.get();
    if (!mod) {
      void ssaoPassModule.load().catch(() => {});
      return;
    }
    const { SSAOPass } = mod;
    ssaoPass = new SSAOPass(scene, camera, width, height, 24);
    ssaoPass.kernelRadius = 6;
    ssaoPass.minDistance = 0.0025;
    ssaoPass.maxDistance = 0.25;
    ssaoPass.output = SSAOPass.OUTPUT.Default;
    rebuildEffects();
  };

  // Edge AA, after the display transform: SMAA's edge detection is tuned for
  // display-referred (sRGB) input. Added on the first frame whose tier is SMAA;
  // apply() flips `enabled` from then on.
  const ensureSmaaPass = () => {
    if (smaaPass || disposed) return;
    const mod = smaaPassModule.get();
    if (!mod) {
      void smaaPassModule.load().catch(() => {});
      return;
    }
    smaaPass = new mod.SMAAPass();
    rebuildEffects();
  };

  // Hysteresis: a tier flip that only lasts a few frames (the adaptive valve
  // wobbling on the Ultra ↔ High boundary) must not reallocate the scene target.
  const aaLatch = createAaTierLatch();

  const driver: EffectsDriver = {
    effects,
    apply(p) {
      bloomPass.enabled = p.bloom.enabled;
      bloomPass.strength = p.bloom.strength;
      bloomPass.threshold = p.bloom.threshold;
      bloomPass.radius = p.bloom.radius;
      vignettePass.enabled = p.vignette.enabled;
      vignettePass.uniforms['offset'].value = p.vignette.offset;
      vignettePass.uniforms['darkness'].value = p.vignette.darkness;
      chromaticPass.enabled = p.chromatic.enabled;
      chromaticPass.uniforms['amount'].value = p.chromatic.amount;
      if (p.ssao.enabled) ensureSsaoPass();
      if (ssaoPass) ssaoPass.enabled = p.ssao.enabled;
      hueSatPass.uniforms['saturation'].value = p.hueSaturation.saturation;

      godRaysPass.enabled = p.godRays.enabled;
      if (godRaysPass.enabled) {
        const uniforms = godRaysPass.material.uniforms;
        // Params are in screen space with a top-left origin (the node path's
        // screenUV); the fullscreen quad's vUv is bottom-left, so flip y.
        uniforms['sunScreenPosition'].value.set(p.godRays.sunScreenPosition.x, 1 - p.godRays.sunScreenPosition.y);
        uniforms['sunColor'].value.copy(p.godRays.sunColor);
        uniforms['intensity'].value = p.godRays.intensity;
        uniforms['samples'].value = p.godRays.samples;
        uniforms['decay'].value = p.godRays.decay;
        uniforms['exposure'].value = p.godRays.exposure;
        uniforms['rayLength'].value = p.godRays.rayLength;
        uniforms['density'].value = p.godRays.density;
        uniforms['wallOcclusion'].value = p.godRays.wallOcclusion;
        uniforms['time'].value = p.godRays.time;
      }

      rainbowPass.uniforms['intensity'].value = p.rainbow.intensity;
      rainbowPass.uniforms['time'].value = p.rainbow.time;
      rainbowPass.uniforms['aspectRatio'].value = p.rainbow.aspectRatio;

      const aa = aaLatch.update(p.aa);
      if (aa === 'smaa') ensureSmaaPass();
      const smaa = aa === 'smaa' && smaaPass !== undefined;
      if (smaaPass) smaaPass.enabled = smaa;
      displayPass.enabled = smaa;
      scenePass.samples = aa === 'msaa4' ? 4 : 0;
    },
    setRenderScale(scale) {
      const renderScale = Number.isFinite(scale) ? Math.min(1, Math.max(0.5, scale)) : 1;
      scenePass.renderScale = renderScale;
      upscalePass.renderScale = renderScale;
      godRaysPass.renderScale = renderScale;
      upscalePass.enabled = renderScale < 1;
    },
    render() {
      if (disposed) return;
      if (effectsDirty || installedDriver.get(gl) !== driver) {
        gl.setEffects(effects);
        installedDriver.set(gl, driver);
        effectsDirty = false;
      }
      const shadowMap = gl.shadowMap;
      const shadowAutoUpdate = shadowMap.autoUpdate;
      const toneMapping = gl.toneMapping;
      const outputColorSpace = gl.outputColorSpace;
      if (displayPass.enabled) {
        // The chain grades itself (DisplayTransformPass); three's blit must not grade again.
        displayPass.grade = { toneMapping, outputColorSpace };
        gl.toneMapping = THREE.NoToneMapping;
        gl.outputColorSpace = THREE.LinearSRGBColorSpace;
      }
      try {
        gl.render(scene, camera);
      } finally {
        shadowMap.autoUpdate = shadowAutoUpdate;
        gl.toneMapping = toneMapping;
        gl.outputColorSpace = outputColorSpace;
      }
    },
    setSize() {},
    detach() {
      if (installedDriver.get(gl) !== driver) return;
      gl.setEffects([]);
      installedDriver.delete(gl);
    },
    dispose() {
      driver.detach();
      disposed = true;
      // Each pass owns its targets; nothing frees them for us.
      ssaoPass?.dispose();
      smaaPass?.dispose();
      displayPass.dispose();
      upscalePass.dispose();
      godRaysPass.dispose();
      bloomPass.dispose();
      hueSatPass.dispose();
      chromaticPass.dispose();
      vignettePass.dispose();
      rainbowPass.dispose();
    },
  };
  return driver;
}
