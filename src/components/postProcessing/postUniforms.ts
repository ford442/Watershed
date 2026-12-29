/**
 * postUniforms — the uniforms every post structure shares, and the one place a
 * frame's `PostFrameParams` reach them. One set per scene pass: a structure
 * change keeps them, so nothing is re-seeded.
 */
import * as THREE from 'three';
import { uniform } from 'three/tsl';
import type { PostFrameParams } from './postFrameParams';
import { photoExposureScale, photoLook } from '../../systems/photo/photoLook';

/**
 * UnrealBloomPass's composite multiplies by 3.0 "for backwards compatibility
 * with previous alpha-based intensity"; BloomNode's doesn't. `PostFrameParams`
 * strengths were tuned on UnrealBloomPass, so scale here to get the same glow
 * (the post parity gate measured a 14% luma gap without it — #466 Phase A).
 */
const UNREAL_BLOOM_STRENGTH_SCALE = 3;
/** Upper bound of the god-ray march; `samples` breaks out earlier (uniformly). */
export const GOD_RAY_MAX_SAMPLES = 64;

export function createPostUniforms() {
  return {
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
    /** Contrast-adaptive sharpening of the scene's upscale (`sharpnessFor`); 0 leaves it as sampled. */
    sharpness: uniform(0),
    // Photo mode (E.1): neutral at 1 / 0, so a run outside it is unchanged.
    photoExposure: uniform(1),
    dofAmount: uniform(0),
    dofFocus: uniform(12),
  };
}

export type PostUniforms = ReturnType<typeof createPostUniforms>;

/** Push one frame's parameters, and the scene camera's clip planes, into the graph. */
export function updatePostUniforms(u: PostUniforms, params: PostFrameParams, camera: THREE.Camera): void {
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
}
