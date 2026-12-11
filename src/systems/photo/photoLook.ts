/**
 * photoLook.ts — what Photo mode asks of the post chain (E.1).
 *
 * One mutable record the node post pipeline reads each frame (`update`): exposure
 * in stops and a depth-of-field focus. The defaults are neutral, so a run outside
 * Photo mode renders exactly as before. Written by `photoState` only.
 */

export interface PhotoLook {
  /** Exposure compensation in stops (EV), −3…+3. */
  exposureEv: number;
  dofOn: boolean;
  /** Distance (m, view-space depth) held in focus. */
  dofFocusM: number;
  /** Blur strength 0…1 (circle of confusion gain). */
  dofAmount: number;
}

export const NEUTRAL_LOOK: Readonly<PhotoLook> = { exposureEv: 0, dofOn: false, dofFocusM: 12, dofAmount: 0.6 };

// run-state: session — a view setting of this page's photo mode, read by the post pass each frame
export const photoLook: PhotoLook = { ...NEUTRAL_LOOK };

/** Linear gain for `ev` stops. */
export function photoExposureScale(ev: number): number {
  return Number.isFinite(ev) ? 2 ** Math.min(3, Math.max(-3, ev)) : 1;
}

export function resetPhotoLook(): void {
  Object.assign(photoLook, NEUTRAL_LOOK);
}
