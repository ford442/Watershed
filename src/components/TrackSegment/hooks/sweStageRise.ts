/**
 * sweStageRise.ts — how far the SWE window's water stands above its mean depth,
 * as one render-side scalar the wall and floor surfaces lift their wet band by.
 *
 * Read from the uploaded height texture (half floats, depth per cell): the mean
 * depth of the wet cells minus `SWE_MEAN_DEPTH`, sub-sampled to at most
 * MAX_SAMPLES cells and recomputed only when a new SWE frame lands. The band
 * rises fast and dries slowly, so a dam release visibly wets the walls and
 * leaves them dark for a while after the water drops.
 *
 * Render only: nothing in the sim reads it, and with SWE off it is 0.
 */
import { DataUtils } from 'three';
import { getSWEHeightFieldSnapshot, SWE_MEAN_DEPTH } from '../../../systems/water/SWEHeightField';
import { ROCK_SHADER } from '../../../constants/game';

const MAX_SAMPLES = 1024;
/** A cell shallower than this is bank, not river. */
const WET_DEPTH = 0.05;
/** Per-second approach rates of the smoothed rise: wetting, then drying. */
const RISE_RATE = 1.5;
const DRY_RATE = 0.08;

/** The wet-cell mean depth above `meanDepth` in a half-float depth grid (0 when nothing is wet). */
export function stageAboveMean(halfDepths: ArrayLike<number>, meanDepth: number, maxSamples = MAX_SAMPLES): number {
  const n = halfDepths.length;
  if (n === 0) return 0;
  const stride = Math.max(1, Math.floor(n / maxSamples));
  let sum = 0;
  let wet = 0;
  for (let i = 0; i < n; i += stride) {
    const depth = DataUtils.fromHalfFloat(halfDepths[i]!);
    if (!(depth > WET_DEPTH)) continue;
    sum += depth;
    wet += 1;
  }
  return wet === 0 ? 0 : Math.max(0, sum / wet - meanDepth);
}

/** One smoothing step: fast toward a higher target, slow toward a lower one. */
export function smoothStageRise(current: number, target: number, dt: number): number {
  const rate = target > current ? RISE_RATE : DRY_RATE;
  const k = 1 - Math.exp(-rate * Math.max(0, dt));
  return current + (target - current) * k;
}

// run-state: session — render-side smoothing of the window stage; one value per page
const stage = { lastVersion: -1, target: 0, smoothed: 0, lastElapsed: Number.NaN };

/**
 * The smoothed stage rise (metres, clamped to STAGE_RISE_MAX) at R3F clock
 * `elapsed`. Every surface calls it per frame; the work runs once per frame.
 */
export function sweStageRise(elapsed: number): number {
  if (elapsed === stage.lastElapsed) return stage.smoothed;
  const dt = Number.isFinite(stage.lastElapsed) ? elapsed - stage.lastElapsed : 0;
  stage.lastElapsed = elapsed;

  const swe = getSWEHeightFieldSnapshot();
  if (!swe.enabled || !swe.texture) {
    stage.target = 0;
  } else if (swe.version !== stage.lastVersion) {
    stage.lastVersion = swe.version;
    const data = swe.texture.image.data as ArrayLike<number> | null;
    stage.target = data ? Math.min(ROCK_SHADER.STAGE_RISE_MAX, stageAboveMean(data, SWE_MEAN_DEPTH)) : 0;
  }
  stage.smoothed = smoothStageRise(stage.smoothed, stage.target, dt);
  return stage.smoothed;
}
