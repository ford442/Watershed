/**
 * temporalMath — the pure half of temporal anti-aliasing (#669 A): the sub-pixel
 * jitter sequence, the projection shift it means, camera cuts, and how hard the
 * chain sharpens at a render scale. No renderer, no TSL: unit-tested as numbers.
 */
import * as THREE from 'three';

/**
 * Jitter positions before the sequence repeats. A closed valve needs more of
 * them: at scale 0.5 four output pixels share one sample, so sixteen positions
 * still leave each output pixel four samples of its own.
 */
export const JITTER_LENGTH = 16;

function halton(index: number, base: number): number {
  let fraction = 1;
  let result = 0;
  for (let i = index; i > 0; i = Math.floor(i / base)) {
    fraction /= base;
    result += fraction * (i % base);
  }
  return result;
}

const OFFSETS: ReadonlyArray<readonly [number, number]> = Array.from(
  { length: JITTER_LENGTH },
  (_, i) => [halton(i + 1, 2) - 0.5, halton(i + 1, 3) - 0.5] as const,
);

/** Jitter of frame `index`, in input pixels, each axis in (−0.5, 0.5); Halton (2, 3). */
export function jitterOffset(index: number, out: THREE.Vector2): THREE.Vector2 {
  const [x, y] = OFFSETS[((index % JITTER_LENGTH) + JITTER_LENGTH) % JITTER_LENGTH] ?? [0, 0];
  return out.set(x, y);
}

/**
 * Shift the image by (`jx`, `jy`) pixels (x right, y down) of a `width` × `height`
 * viewport, in the projection matrix itself. Not `camera.setViewOffset`: that
 * calls `updateProjectionMatrix()`, which would throw away any projection the
 * camera's owner wrote by hand, and `clearViewOffset` does not restore the bits.
 *
 * The clip-space w of a perspective projection is −z, so adding −d to the z
 * column of row x moves NDC x by +d. Same for both depth conventions: the depth
 * row is not touched.
 */
export function jitterProjection(projection: THREE.Matrix4, jx: number, jy: number, width: number, height: number): void {
  const e = projection.elements;
  const perspective = e[11] !== 0;
  const dx = (2 * jx) / Math.max(1, width);
  const dy = (-2 * jy) / Math.max(1, height);
  if (perspective) {
    e[8] -= dx;
    e[9] -= dy;
  } else {
    e[12] += dx;
    e[13] += dy;
  }
}

/** Camera travel in one frame (m) past which the previous frame says nothing about this one. */
export const CUT_DISTANCE = 12;
/** Camera turn in one frame, as the cosine between the two forward axes (50°). */
export const CUT_FORWARD_COS = Math.cos((50 * Math.PI) / 180);

/** A respawn, a Director shot change: the history belongs to another view. */
export function isCameraCut(previousWorld: THREE.Matrix4, currentWorld: THREE.Matrix4): boolean {
  const a = previousWorld.elements;
  const b = currentWorld.elements;
  const travel = Math.hypot(b[12] - a[12], b[13] - a[13], b[14] - a[14]);
  if (!(travel <= CUT_DISTANCE)) return true; // NaN is a cut too
  return a[8] * b[8] + a[9] * b[9] + a[10] * b[10] < CUT_FORWARD_COS;
}

/** Sharpening at the valve's floor without history to reconstruct from: RCAS at sharpness ≈ 0.2 stops. */
export const SPATIAL_SHARPNESS_MAX = 0.85;
/** Render scale at and below which the spatial tiers sharpen fully. */
export const SPATIAL_SHARPNESS_FULL_AT = 0.7;
/** The temporal tier resamples its history every frame, so it takes a little at any scale. */
export const TEMPORAL_SHARPNESS = 0.3;
export const TEMPORAL_SHARPNESS_MAX = 0.55;

/**
 * Contrast-adaptive sharpening strength, 0 (the image untouched) to 1. The
 * spatial tiers are exactly 0 with the valve open, so an unscaled frame is the
 * one the chain drew before there was a sharpening step.
 */
export function sharpnessFor(renderScale: number, temporal: boolean): number {
  const closed = Math.min(1, Math.max(0, 1 - renderScale));
  if (temporal) return TEMPORAL_SHARPNESS + (TEMPORAL_SHARPNESS_MAX - TEMPORAL_SHARPNESS) * Math.min(1, closed * 2);
  return SPATIAL_SHARPNESS_MAX * Math.min(1, closed / (1 - SPATIAL_SHARPNESS_FULL_AT));
}
