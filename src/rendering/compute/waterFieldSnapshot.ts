/**
 * waterFieldSnapshot.ts — the visual water field as the water material sees it (#595 C).
 *
 * The host (`components/VisualWaterField.tsx`) publishes the texture it last
 * wrote and the window it covers; `components/waterUniforms.ts` reads them
 * every frame, as it reads the SWE snapshot. Rain hits (and anything else
 * that dents the surface) queue impulses here for the next step.
 *
 * Render state only: no sim, force or ghost reads it (the dependency guard
 * keeps systems/, physics/, sim/ and vehicles/ from importing the field).
 * Three-free apart from the texture's type, so hosts import it statically.
 */
import type { Texture } from 'three';
import { WaterFieldImpulseQueue } from './waterFieldCore';

export interface WaterFieldSnapshot {
  /** The texture the last step wrote: (h, h_prev, foam, spray) per cell. */
  texture: Texture | null;
  /** World XZ of texel (0, 0)'s centre. */
  originX: number;
  originZ: number;
  cellSize: number;
  /** Cells per side. */
  size: number;
  enabled: boolean;
}

const DISABLED: WaterFieldSnapshot = Object.freeze({
  texture: null,
  originX: 0,
  originZ: 0,
  cellSize: 0.125,
  size: 256,
  enabled: false,
});

let snapshot: WaterFieldSnapshot = DISABLED;
const impulses = new WaterFieldImpulseQueue();

export function getWaterFieldSnapshot(): WaterFieldSnapshot {
  return snapshot;
}

export function publishWaterFieldSnapshot(next: WaterFieldSnapshot | null): void {
  snapshot = next ?? DISABLED;
  if (!snapshot.enabled) impulses.clear();
}

/**
 * Dent the field at world (x, z): a bump of `amplitude` m (negative = a dent,
 * which rings outward) over `radius` m, applied at the next step. Dropped while
 * no field runs.
 */
export function queueWaterFieldImpulse(x: number, z: number, radius: number, amplitude: number): void {
  if (!snapshot.enabled) return;
  impulses.push(x, z, radius, amplitude);
}

/** The queue the host drains each step. */
export function waterFieldImpulseQueue(): WaterFieldImpulseQueue {
  return impulses;
}
