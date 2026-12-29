/**
 * postFrameParams — per-frame post-processing targets, pure and renderer-free.
 *
 * The node `RenderPipeline` driver reads this. Keeping the speed / biome /
 * weather / waterfall mood math in one pure function makes it checkable in a
 * unit test instead of by eye.
 */
import * as THREE from 'three';
import type { EffectPresence } from '../../systems/settings/settingsDerive';
import { getGodRaySunColor } from '../../systems/volumetric/VolumetricGodRays';

export type PostQualityLevel = 'low' | 'medium' | 'high' | 'ultra';

/**
 * Anti-aliasing inside the post chain (#466 Phase C). The canvas's own
 * `antialias` is fixed at context creation (`nodeRendererAntialias`, off for the
 * game) and would only multisample the final fullscreen quad — the scene renders
 * into the pass's own target — so edge AA lives here, where it can switch live
 * with no Canvas remount.
 *   none   Low.
 *   smaa   Medium: SMAA after the output transform (display-referred).
 *   traa   High / Ultra: the camera is jittered and the frame resolved against
 *          its history (temporal/), which is also the upscaler when the
 *          render-scale valve closes.
 *   smaa / msaa4  High / Ultra where history is not allowed (`temporalAaAllowed`:
 *          capture runs, reduced motion). `msaa4`: the scene pass's render target
 *          has 4 samples. Every tier means the same on native WebGPU and its
 *          WebGL2 backend.
 *
 * `aaTierFor` is the one mapping from quality to tier; `aaSceneSamples` the one
 * from tier to the scene target's sample count.
 */
export type PostAaTier = 'none' | 'smaa' | 'msaa4' | 'traa';

/** `temporal`: the preset has temporal AA and the page allows it. */
export function aaTierFor(quality: PostQualityLevel, temporal: boolean): PostAaTier {
  if (temporal) return 'traa';
  if (quality === 'low') return 'none';
  if (quality === 'ultra') return 'msaa4';
  return 'smaa';
}

/** Sample count of the `msaa4` tier's scene target. */
export const MSAA_SCENE_SAMPLES = 4;

/**
 * Samples of the scene pass's render target for a tier. Only `msaa4` multisamples.
 *
 * GTAO and the god-ray march sample the scene depth, and a multisampled target
 * still serves them (three 0.185): the WebGL2 backend blits the depth renderbuffer
 * into the depth texture on resolve (`WebGLBackend._resolveRenderTarget`), and on
 * native WebGPU the depth texture stays multisampled and reads through
 * `textureLoad(texture_depth_multisampled_2d, …, 0)` (`WGSLNodeBuilder.generateTextureLod`
 * — `isUnfilterable` is true for `primarySamples > 1`), i.e. sample 0.
 */
export function aaSceneSamples(aa: PostAaTier): number {
  return aa === 'msaa4' ? MSAA_SCENE_SAMPLES : 0;
}

/**
 * Frames a changed AA tier must be asked for, consecutively, before the node
 * driver commits to it (~1.5 s at 60 fps).
 *
 * A flip across `traa` or `msaa4` can build a new pipeline (a new scene target and
 * its programs), and the adaptive valve can wobble across a preset boundary
 * exactly when frame time is already bad. Holding the committed tier through a
 * short wobble turns N rebuilds into zero.
 */
export const AA_TIER_HOLD_FRAMES = 90;

// run-state: session — a harness's override, for the page's life
let holdOverride: number | null = null;

/** Harness only: how many frames every latch holds (null restores its own), so a preset walk can change tiers. */
export function setAaTierHold(frames: number | null): void {
  holdOverride = frames;
}

/** Debounces the requested AA tier into the one the driver actually uses. */
export interface AaTierLatch {
  /** Feed this frame's requested tier; returns the committed one. */
  update(requested: PostAaTier): PostAaTier;
  readonly committed: PostAaTier | null;
}

/**
 * Hysteresis on the AA tier: the first request commits at once (nothing is
 * allocated yet); after that a different tier commits only once it has been
 * requested `holdFrames` frames in a row. Any frame back on the committed tier
 * resets the count.
 */
export function createAaTierLatch(holdFrames: number = AA_TIER_HOLD_FRAMES): AaTierLatch {
  let committed: PostAaTier | null = null;
  let pending: PostAaTier | null = null;
  let streak = 0;
  return {
    get committed() {
      return committed;
    },
    update(requested) {
      if (committed === null || requested === committed) {
        committed = requested;
        pending = null;
        streak = 0;
        return committed;
      }
      if (requested !== pending) {
        pending = requested;
        streak = 0;
      }
      streak += 1;
      if (streak >= (holdOverride ?? holdFrames)) {
        committed = requested;
        pending = null;
        streak = 0;
      }
      return committed;
    },
  };
}

/** Tunables that arrive as `PostProcessingPipeline` props. */
export interface PostTuning {
  bloomIntensity: number;
  bloomThreshold: number;
  bloomRadius: number;
  vignetteOffset: number;
  vignetteDarkness: number;
  chromaticBaseOffset: number;
  chromaticMaxOffset: number;
}

export const DEFAULT_POST_TUNING: PostTuning = {
  bloomIntensity: 0.5,
  bloomThreshold: 0.8,
  bloomRadius: 0.5,
  vignetteOffset: 0.35,
  vignetteDarkness: 0.5,
  chromaticBaseOffset: 0.001,
  chromaticMaxOffset: 0.002,
};

/**
 * The comfort settings (#486 D) the post stack honours. `speedEffects` off
 * (the player's toggle, or reduced motion) drops the speed-driven chromatic
 * aberration; `vignette` scales the darkness, 0 removing the pass.
 */
export interface PostComfort {
  speedEffects: boolean;
  /** 0..1 of the authored vignette darkness. */
  vignette: number;
}

/** Exponentially smoothed values carried between frames. */
export interface PostSmoothedState {
  chromaticOffset: number;
  saturation: number;
  vignetteBoost: number;
  rainbowIntensity: number;
}

export function createPostSmoothedState(tuning: PostTuning = DEFAULT_POST_TUNING): PostSmoothedState {
  return {
    chromaticOffset: tuning.chromaticBaseOffset,
    saturation: 1.0,
    vignetteBoost: 0,
    rainbowIntensity: 0,
  };
}

export interface GodRaysGateInput {
  effectPresence: EffectPresence;
  quality: PostQualityLevel;
  enableGodRays: boolean;
}

/**
 * Whether god rays may run at all for this quality / LOD combination. This
 * decides whether the ray-march node is in the graph; per-frame visibility
 * (tight canyon, waterfall, sun on screen) is `godRays.enabled`.
 */
export function godRaysAllowed({ effectPresence, quality, enableGodRays }: GodRaysGateInput): boolean {
  return (
    effectPresence.godRays &&
    (quality === 'medium' || quality === 'high' || quality === 'ultra') &&
    (enableGodRays || quality === 'medium')
  );
}

export interface PostFrameInput {
  delta: number;
  elapsed: number;
  /** Horizontal vehicle speed (m/s); non-finite velocities are the caller's to reject. */
  velocity: number;
  waterfallIntensity: number;
  isTightCanyon: boolean;
  biomeId: string | undefined;
  weatherType: string;
  timeOfDay: number;
  /** A point toward the sun near the camera (SunPositionSystem); elevation and god rays aim from the camera. */
  sunWorldPosition: THREE.Vector3;
  camera: THREE.Camera;
  quality: PostQualityLevel;
  enableGodRays: boolean;
  volumetricSamples: number;
  effectPresence: EffectPresence;
  /** `temporalAaAllowed()`: this page may accumulate frames. */
  temporal: boolean;
  isRunner: boolean;
  sprintStamina: number;
  /** Remaining boost seconds (already decayed by the caller) and its intensity. */
  boostActive: number;
  boostIntensity: number;
  aspectRatio: number;
}

export interface PostFrameParams {
  bloom: { enabled: boolean; strength: number; threshold: number; radius: number };
  ssao: { enabled: boolean };
  hueSaturation: { saturation: number };
  chromatic: { enabled: boolean; amount: number };
  vignette: { enabled: boolean; offset: number; darkness: number };
  godRays: {
    allowed: boolean;
    enabled: boolean;
    sunScreenPosition: THREE.Vector2;
    sunColor: THREE.Color;
    intensity: number;
    samples: number;
    decay: number;
    exposure: number;
    rayLength: number;
    density: number;
    wallOcclusion: number;
    time: number;
  };
  rainbow: { intensity: number; time: number; aspectRatio: number };
  aa: PostAaTier;
}

/**
 * Vignette darkness, re-expressed for a linear chain. Eskil's vignette mixes
 * toward `1 - darkness` — a grey the tuning picked by eye while the chain
 * still presented raw linear values. The chain now grades in linear and
 * encodes once at the end (#466 Phase A), so decode that grey to linear to
 * keep the corners where they were tuned. Sign-preserving: a boosted darkness
 * > 1 asks for a below-black target, which the mix then clamps visually.
 */
export function linearVignetteDarkness(darkness: number): number {
  const grey = 1 - darkness;
  const g = Math.abs(grey);
  // sRGB EOTF (three's ColorManagement SRGBToLinear, which `three` doesn't export).
  const linear = g < 0.04045 ? g * 0.0773993808 : Math.pow(g * 0.9478672986 + 0.0521327014, 2.4);
  return 1 - Math.sign(grey) * linear;
}

const _sunClip = new THREE.Vector3();
const _cameraForward = new THREE.Vector3();
const _sunDir = new THREE.Vector3();

/**
 * Advance `smoothed` by one frame and return every pass's parameters.
 * Pure apart from mutating `smoothed` (and the returned objects' scratch).
 */
export function computePostFrameParams(
  input: PostFrameInput,
  tuning: PostTuning,
  smoothed: PostSmoothedState,
  comfort?: PostComfort,
): PostFrameParams {
  const { delta, velocity, effectPresence, quality } = input;
  const boostScale = input.boostActive > 0 ? input.boostIntensity : 0;
  const speedFactor = Math.min(1, velocity / 25);
  const waterfallBoost = THREE.MathUtils.clamp(input.waterfallIntensity, 0, 1);

  // Biome/weather mood — slot canyons get a more artistic, claustrophobic
  // vignette; overcast/storm desaturate and soften the whole frame.
  const isSlotCanyon = input.biomeId === 'slotCanyon';
  const isDelta = input.biomeId === 'delta';
  const overcastBlend = input.weatherType === 'storm' ? 1
    : input.weatherType === 'overcast' ? 0.6
    : input.weatherType === 'fog' ? 0.35
    : 0;
  // Height of the sun point above the camera (it rides SUN_DISTANCE from the camera, not the origin).
  const sunElevation = THREE.MathUtils.clamp((input.sunWorldPosition.y - input.camera.position.y) / 40, 0, 1);
  const nightFactor = 1 - sunElevation;

  const targetChromatic =
    tuning.chromaticBaseOffset +
    (tuning.chromaticMaxOffset - tuning.chromaticBaseOffset) * speedFactor +
    boostScale * 0.0025 +
    waterfallBoost * 0.0009;

  // Saturation target — delta keeps warmer saturation at low speed.
  let targetSaturation = isDelta ? 1.08 : 1.0;
  if (velocity > 5) {
    if (velocity <= 15) {
      targetSaturation = 1.0 - ((velocity - 5) / 10) * 0.3;
    } else if (velocity <= 25) {
      targetSaturation = 0.7 - ((velocity - 15) / 10) * 0.2;
    } else {
      targetSaturation = 0.5;
    }
    if (isDelta) targetSaturation = Math.min(1.1, targetSaturation + 0.12);
  }
  targetSaturation = Math.min(1, targetSaturation + boostScale * 0.15);
  targetSaturation *= 1 - overcastBlend * 0.4;

  // "Speed rush": vignette tightens modestly while sprinting at speed on foot.
  const isSprintingAtSpeed = input.isRunner && velocity > 12 && input.sprintStamina < 0.999;
  const sprintVignetteBoost = isSprintingAtSpeed ? 0.18 : 0;
  const biomeVignetteBoost = (isSlotCanyon ? 0.12 : 0) + (isDelta ? 0.06 : 0) + overcastBlend * 0.08;
  const targetVignetteBoost =
    (velocity > 25 * 0.9 ? 0.3 : 0) + waterfallBoost * 0.08 + sprintVignetteBoost + biomeVignetteBoost;

  const t = 1 - Math.exp(-delta * 10);
  smoothed.chromaticOffset += (targetChromatic - smoothed.chromaticOffset) * t;
  smoothed.saturation += (targetSaturation - smoothed.saturation) * t;
  smoothed.vignetteBoost += (targetVignetteBoost - smoothed.vignetteBoost) * t;

  const targetRainbow = Math.max(0, (waterfallBoost - 0.35) / 0.65);
  smoothed.rainbowIntensity += (targetRainbow - smoothed.rainbowIntensity) * (1 - Math.exp(-delta * 3));

  // God rays
  const allowed = godRaysAllowed(input);
  const { camera, sunWorldPosition } = input;
  _sunClip.copy(sunWorldPosition).project(camera);
  const sunVisible = _sunClip.z > -1.0 && _sunClip.z < 1.0;
  camera.getWorldDirection(_cameraForward);
  _sunDir.copy(sunWorldPosition).sub(camera.position).normalize();
  const alignment = Math.max(0, _cameraForward.dot(_sunDir));
  const godRaysEnabled = allowed && (input.isTightCanyon || waterfallBoost > 0.2) && sunVisible;

  return {
    bloom: {
      enabled: effectPresence.bloom,
      // At night, drop the threshold so fireflies, moonlit water glints and wet
      // specular highlights glow; trim strength under heavy overcast/storm.
      strength: (tuning.bloomIntensity + boostScale * 0.4 + waterfallBoost * 0.55) * (1 - overcastBlend * 0.3),
      threshold: Math.max(
        0.15,
        tuning.bloomThreshold - boostScale * 0.15 - waterfallBoost * 0.1 - nightFactor * 0.25,
      ),
      radius: tuning.bloomRadius + boostScale * 0.2 + waterfallBoost * 0.12 + nightFactor * 0.08,
    },
    ssao: { enabled: effectPresence.ssao },
    // HueSaturationShader convention: 0 = unchanged, negative = desaturate.
    hueSaturation: { saturation: smoothed.saturation - 1.0 },
    chromatic: {
      enabled: effectPresence.chromaticAberration && (comfort?.speedEffects ?? true),
      amount: smoothed.chromaticOffset,
    },
    vignette: {
      enabled: effectPresence.vignette && (comfort?.vignette ?? 1) > 0,
      offset: tuning.vignetteOffset,
      darkness: linearVignetteDarkness((tuning.vignetteDarkness + smoothed.vignetteBoost) * (comfort?.vignette ?? 1)),
    },
    godRays: {
      allowed,
      enabled: godRaysEnabled,
      sunScreenPosition: new THREE.Vector2((_sunClip.x + 1) * 0.5, (1 - _sunClip.y) * 0.5),
      sunColor: getGodRaySunColor(input.timeOfDay),
      intensity:
        (quality === 'medium' ? 0.45 : 0.6) * Math.max(0.35, alignment) * (1 + waterfallBoost * 0.55),
      samples: quality === 'medium' ? 16 : Math.max(48, input.volumetricSamples || 48),
      decay: 0.95,
      exposure: quality === 'medium' ? 0.14 : 0.18,
      rayLength: 0.4,
      density: 0.96,
      wallOcclusion: 0.92,
      time: input.elapsed,
    },
    rainbow: {
      intensity: smoothed.rainbowIntensity,
      time: input.elapsed,
      aspectRatio: input.aspectRatio,
    },
    aa: aaTierFor(quality, effectPresence.temporalAA && input.temporal),
  };
}
