/**
 * photoBounds.ts — where Photo mode's free camera may go (E.1).
 *
 * The camera flies, but stays in the canyon: within `PHOTO_HALF_WIDTH` metres
 * (horizontally) of the nearest live centreline sample, between just above the
 * water and a ceiling over the segment's rim. Heights are segment-relative —
 * the river descends hundreds of metres, so no absolute world Y appears here —
 * and the mounted segments' frames are the only source (`segmentFrames.ts`).
 * With no frames (boot, a test) it clamps around where it started.
 */
import type { SegmentFrame } from '../map/segmentFrames';

/** Horizontal reach from the centreline (m): the canyon's walls close in well before this. */
export const PHOTO_HALF_WIDTH = 24;
/** Lowest the camera goes above the centreline sample (m): over the water, never under it. */
export const PHOTO_MIN_ABOVE = 0.8;
/** Highest above the centreline sample (m): past the rim (~15 m), not over the plateau. */
export const PHOTO_MAX_ABOVE = 26;
/** Stand-in radius around the start when no frame is live. */
export const PHOTO_FALLBACK_RADIUS = 40;

export interface Pos {
  x: number;
  y: number;
  z: number;
}

/** The centreline sample nearest `p` in the horizontal plane, or null with no frames. */
export function nearestCentreline(frames: ReadonlyArray<SegmentFrame>, p: Pos): readonly [number, number, number] | null {
  let best: readonly [number, number, number] | null = null;
  let bestD = Infinity;
  for (const frame of frames) {
    for (const s of frame.samples) {
      const dx = s[0] - p.x;
      const dz = s[2] - p.z;
      const d = dx * dx + dz * dz;
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
  }
  return best;
}

/** Clamp `p` into the canyon, in place; returns whether it moved. */
export function clampToCanyon(p: Pos, frames: ReadonlyArray<SegmentFrame>, origin: Pos): boolean {
  const centre = nearestCentreline(frames, p);
  const cx = centre ? centre[0] : origin.x;
  const cy = centre ? centre[1] : origin.y;
  const cz = centre ? centre[2] : origin.z;
  const radius = centre ? PHOTO_HALF_WIDTH : PHOTO_FALLBACK_RADIUS;
  const yMin = centre ? cy + PHOTO_MIN_ABOVE : origin.y - 4;
  const yMax = centre ? cy + PHOTO_MAX_ABOVE : origin.y + PHOTO_MAX_ABOVE;
  let moved = false;
  const dx = p.x - cx;
  const dz = p.z - cz;
  const d = Math.hypot(dx, dz);
  if (d > radius) {
    p.x = cx + (dx / d) * radius;
    p.z = cz + (dz / d) * radius;
    moved = true;
  }
  if (p.y < yMin) {
    p.y = yMin;
    moved = true;
  } else if (p.y > yMax) {
    p.y = yMax;
    moved = true;
  }
  return moved;
}
