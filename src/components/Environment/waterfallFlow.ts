/**
 * waterfallFlow.ts — how many waterfall particles fly, and how faded (#595 A.3).
 *
 * Shared by the two waterfall hosts: the CPU / WASM integrate
 * (`WaterfallParticles.tsx`) and the GPU compute field
 * (`WaterfallParticlesCompute.tsx`). The count follows the player's speed
 * (cruise / above 20 m/s), eased; the spray fades out when the player stalls.
 */

/** How a session steps the chute. */
export type WaterfallSim = 'js' | 'native' | 'gpu';

/** JS object-pool cap when no native module is loaded (#390). */
export const WATERFALL_MAX_POOL_JS = 500;
/** InstancedMesh / native SoA cap; Ultra may simulate up to this on the native path. */
export const WATERFALL_MAX_POOL = 1000;
/** GPU field size: the cap the compute path's counts stay under. */
export const WATERFALL_GPU_CAPACITY = 4096;

/**
 * The GPU path's density over the CPU counts, by LOD tier (`maxParticles`):
 * stepping costs no CPU, so only fill rate limits it. Low keeps the CPU count.
 * Provisional until the perf-trace gate runs on a real GPU (#592): it records
 * render spans on SwiftShader but does not gate them.
 */
export function gpuWaterfallDensity(maxParticles: number): number {
  if (maxParticles <= 200) return 1;
  if (maxParticles <= 500) return 2;
  if (maxParticles < 2000) return 3;
  return 4;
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
  sim: WaterfallSim,
): WaterfallCounts {
  const densityBase = 100 + particleDensity * 300;

  let lodMultiplier = 1.0;
  if (maxParticles <= 200) lodMultiplier = 0.25;
  else if (maxParticles <= 500) lodMultiplier = 0.6;

  let absoluteMax: number;
  let simMultiplier = 1;
  if (maxParticles <= 200) absoluteMax = 100;
  else if (sim === 'gpu') {
    absoluteMax = WATERFALL_GPU_CAPACITY;
    simMultiplier = gpuWaterfallDensity(maxParticles);
  } else absoluteMax = sim === 'native' && maxParticles >= 2000 ? WATERFALL_MAX_POOL : WATERFALL_MAX_POOL_JS;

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
