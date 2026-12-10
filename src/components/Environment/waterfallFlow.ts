/**
 * waterfallFlow.ts — how many waterfall particles fly, and how faded (#595 A.3).
 *
 * Read by the GPU compute field (`WaterfallParticlesCompute.tsx`). The count
 * follows the player's speed (cruise / above 20 m/s), eased; the spray fades
 * out when the player stalls.
 */

/** GPU field size: the cap the compute path's counts stay under (every tier but the sheet). */
export const WATERFALL_GPU_CAPACITY = 4096;

/**
 * The sheet (#595 C, B.1): High / Ultra on native WebGPU, where the chute is
 * dense enough to read as falling water rather than spray.
 */
export const WATERFALL_SHEET_CAPACITY = 20_000;

/** High and Ultra (`maxParticles` above Medium's 500). */
const isHighTier = (maxParticles: number) => maxParticles > 500;

/** Does this tier on this backend draw the sheet? */
export function isWaterfallSheet(maxParticles: number, nativeWebGPU: boolean): boolean {
  return nativeWebGPU && isHighTier(maxParticles);
}

/** The field size for a tier: 20 000 for the sheet, 4096 otherwise. */
export function waterfallCapacity(maxParticles: number, nativeWebGPU: boolean): number {
  return isWaterfallSheet(maxParticles, nativeWebGPU) ? WATERFALL_SHEET_CAPACITY : WATERFALL_GPU_CAPACITY;
}

/**
 * The GPU field's density over the base counts, by LOD tier (`maxParticles`):
 * stepping costs no CPU, so only fill rate limits it. Low keeps the base count.
 * The sheet multiplies High by 24 and Ultra by 34 (a density-1 waterfall flies
 * 9 600 / 13 600 droplets cruising, 14 400 / 20 000 fast). Provisional until the
 * perf-trace gate runs on a real GPU (#592): it records render spans on
 * SwiftShader but does not gate them.
 */
export function gpuWaterfallDensity(maxParticles: number, nativeWebGPU = false): number {
  if (maxParticles <= 200) return 1;
  if (maxParticles <= 500) return 2;
  const sheet = isWaterfallSheet(maxParticles, nativeWebGPU);
  // The sheet's densities fill its capacity at the densest fall: Ultra's
  // fast count (400 · 1.5 · 34) clamps at WATERFALL_SHEET_CAPACITY, High's is 14 400.
  if (maxParticles < 2000) return sheet ? 24 : 3;
  return sheet ? 34 : 4;
}

/**
 * Droplet size scale at a density: the sheet's droplets shrink so a 24–34×
 * denser chute keeps about the same covered area per droplet layer instead
 * of turning into a white slab. 1 at the base densities (≤ 4).
 */
export function waterfallDropletScale(density: number): number {
  return density > 4 ? Math.sqrt(3 / density) : 1;
}

export interface WaterfallCounts {
  cruise: number;
  /** Above 20 m/s. */
  fast: number;
}

/** The target counts for a waterfall of `particleDensity` on an LOD tier. */
export function waterfallTargetCounts(
  particleDensity: number,
  maxParticles: number,
  nativeWebGPU = false,
): WaterfallCounts {
  const densityBase = 100 + particleDensity * 300;

  let lodMultiplier = 1.0;
  if (maxParticles <= 200) lodMultiplier = 0.25;
  else if (maxParticles <= 500) lodMultiplier = 0.6;

  let absoluteMax = 100;
  let simMultiplier = 1;
  if (maxParticles > 200) {
    absoluteMax = waterfallCapacity(maxParticles, nativeWebGPU);
    simMultiplier = gpuWaterfallDensity(maxParticles, nativeWebGPU);
  }

  const countAt = (velocityMultiplier: number) =>
    Math.min(absoluteMax, Math.floor(densityBase * velocityMultiplier * lodMultiplier * simMultiplier));
  return { cruise: countAt(1.0), fast: countAt(1.5) };
}

/** Eased count and spray fade, carried frame to frame. */
export interface WaterfallFlowState {
  count: number;
  fade: number;
}

/** Advance `state` one frame toward the count for `playerVelocity`. */
export function stepWaterfallFlow(
  state: WaterfallFlowState,
  counts: WaterfallCounts,
  playerVelocity: number,
  delta: number,
): void {
  const target = playerVelocity > 20 ? counts.fast : counts.cruise;
  const diff = target - state.count;
  if (Math.abs(diff) > 1) {
    state.count += Math.sign(diff) * Math.min(50, Math.abs(diff) * delta * 5);
  } else {
    state.count = target;
  }

  if (playerVelocity < 1.0) state.fade = Math.max(0, state.fade - delta * 0.5);
  else state.fade = Math.min(1, state.fade + delta * 2);
}
