/**
 * reactiveMix.ts — ReactiveAudio's per-frame mix as a pure step.
 *
 * Flow speed, turbulence and the player's speed set an intensity; the ambient
 * stems (low / mid / high) crossfade on it, the rapids and whoosh loops rise
 * with it, the glacial layers follow the biome, and splash one-shots fire on a
 * speed-dependent cooldown. ReactiveAudio applies the result to its live
 * voices each frame; Director mode (src/director/offlineAudio.ts) steps the
 * same function over an export's recorded frames and renders it in an
 * OfflineAudioContext, so the exported soundtrack is the mix the game plays.
 *
 * No Web Audio, no Three.js: a function of its arguments and the state it is given.
 */
import { AUDIO_CONFIG } from '../../constants/audioConfig';

/** The smoothed layer levels (0–1, before channel volumes) and the splash cooldown. */
export interface ReactiveMixState {
  low: number;
  mid: number;
  high: number;
  rapids: number;
  whoosh: number;
  coldWind: number;
  iceCrack: number;
  /** The positional transition layer's level; stepped by its owner (it needs a position). */
  transition: number;
  splashCooldown: number;
}

export interface ReactiveMixInputs {
  /** Frame time, seconds. */
  delta: number;
  /** Horizontal speed of the player, m/s. */
  playerSpeed: number;
  flowSpeed: number;
  turbulence: number;
  /** The low preset drops the high stem and the whoosh. */
  lowQuality: boolean;
  /** In a glacial biome: the cold wind and ice layers come in. */
  glacial: boolean;
  /** Channel multipliers (AUDIO_CONFIG.masterVolume × the settings' music / sfx). */
  music: number;
  sfx: number;
  /** Survival wetness muffles the water-contact channels. */
  wetnessMuffle: number;
}

/** Each loop's output gain this frame, and a splash to fire (or null). */
export interface ReactiveMixFrame {
  gains: {
    low: number;
    mid: number;
    high: number;
    rapids: number;
    whoosh: number;
    coldWind: number;
    iceCrack: number;
  };
  intensity: number;
  /** The crossfade fraction this frame (the transition layer smooths with it). */
  lerp: number;
  /** A splash one-shot: its volume (before the sound's own base volume) and playback rate. */
  splash: { volume: number; pitch: number } | null;
}

export function createReactiveMixState(): ReactiveMixState {
  return { low: 0, mid: 0, high: 0, rapids: 0, whoosh: 0, coldWind: 0, iceCrack: 0, transition: 0, splashCooldown: 0 };
}

export function createReactiveMixFrame(): ReactiveMixFrame {
  return {
    gains: { low: 0, mid: 0, high: 0, rapids: 0, whoosh: 0, coldWind: 0, iceCrack: 0 },
    intensity: 0,
    lerp: 0,
    splash: null,
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const finiteOr = (v: number, fallback: number) => (Number.isFinite(v) ? v : fallback);

/**
 * Advance the mix one frame into `out` (gains are 0 for a non-finite result).
 * Returns false, changing nothing, for a frame with no usable time step.
 */
export function stepReactiveMix(state: ReactiveMixState, inputs: ReactiveMixInputs, out: ReactiveMixFrame): boolean {
  const { delta } = inputs;
  if (!Number.isFinite(delta) || delta <= 0) return false;
  const playerSpeed = finiteOr(inputs.playerSpeed, 0);
  const flowSpeed = finiteOr(inputs.flowSpeed, 1);
  const turbulence = finiteOr(inputs.turbulence, 0);

  const intensity = Math.min(
    AUDIO_CONFIG.intensity.maxIntensity,
    flowSpeed * AUDIO_CONFIG.intensity.flowSpeedWeight + playerSpeed * AUDIO_CONFIG.intensity.playerSpeedWeight,
  );

  // Crossfade targets: low dominates at rest, mid peaks around 0.35, high comes in above ~0.25.
  const targetLow = Math.max(0, 1 - intensity * 2.8);
  const targetMid = Math.max(0, 1 - Math.abs(intensity - 0.35) * 3.5);
  const targetHigh = inputs.lowQuality ? 0 : clamp((intensity - 0.25) * 1.6, 0, 1);
  const targetRapids = Math.min(1, intensity * intensity * 1.6);
  const whooshSpan = Math.max(1, AUDIO_CONFIG.sfx.whooshFullSpeed - AUDIO_CONFIG.sfx.whooshStartSpeed);
  const targetWhoosh = inputs.lowQuality ? 0 : clamp((playerSpeed - AUDIO_CONFIG.sfx.whooshStartSpeed) / whooshSpan, 0, 1);
  const targetColdWind = inputs.glacial ? AUDIO_CONFIG.glacial.coldWindVolume : 0;
  const targetIceCrack = inputs.glacial ? AUDIO_CONFIG.glacial.iceCrackVolume * (0.35 + turbulence * 0.65) : 0;

  const lerp = AUDIO_CONFIG.ambient.crossfadeSpeed * delta;
  if (!Number.isFinite(lerp) || lerp < 0) return false;
  const glacialLerp = AUDIO_CONFIG.glacial.crossfadeSpeed * delta;

  const v = state;
  v.low = finiteOr(v.low + (targetLow - v.low) * lerp, 0);
  v.mid = finiteOr(v.mid + (targetMid - v.mid) * lerp, 0);
  v.high = finiteOr(v.high + (targetHigh - v.high) * lerp, 0);
  v.rapids = finiteOr(v.rapids + (targetRapids - v.rapids) * lerp, 0);
  v.whoosh = finiteOr(v.whoosh + (targetWhoosh - v.whoosh) * lerp, 0);
  v.coldWind = finiteOr(v.coldWind + (targetColdWind - v.coldWind) * glacialLerp, 0);
  v.iceCrack = finiteOr(v.iceCrack + (targetIceCrack - v.iceCrack) * glacialLerp, 0);

  const { music, sfx, wetnessMuffle } = inputs;
  const rapidsLevel =
    AUDIO_CONFIG.sfx.rapidsBaseVolume + (AUDIO_CONFIG.sfx.rapidsMaxVolume - AUDIO_CONFIG.sfx.rapidsBaseVolume) * intensity;
  const g = out.gains;
  g.low = finiteOr(v.low * AUDIO_CONFIG.ambient.lowVolume * music, 0);
  g.mid = finiteOr(v.mid * AUDIO_CONFIG.ambient.midVolume * music, 0);
  g.high = finiteOr(v.high * AUDIO_CONFIG.ambient.highVolume * music, 0);
  g.rapids = finiteOr(v.rapids * rapidsLevel * sfx * wetnessMuffle, 0);
  g.whoosh = finiteOr(v.whoosh * AUDIO_CONFIG.sfx.whooshMaxVolume * sfx * wetnessMuffle, 0);
  g.coldWind = finiteOr(v.coldWind * sfx, 0);
  g.iceCrack = finiteOr(v.iceCrack * sfx, 0);
  out.intensity = intensity;
  out.lerp = lerp;

  // Splash one-shots: faster riding, shorter cooldown.
  out.splash = null;
  if (v.splashCooldown > 0) v.splashCooldown -= delta;
  if (
    v.splashCooldown <= 0 &&
    playerSpeed > AUDIO_CONFIG.sfx.splashThresholdSpeed &&
    turbulence > AUDIO_CONFIG.sfx.splashThresholdTurbulence
  ) {
    const dynamicCooldown = Math.max(0.08, 0.4 - playerSpeed * 0.015);
    v.splashCooldown = Math.min(AUDIO_CONFIG.sfx.splashCooldown, dynamicCooldown);
    out.splash = {
      volume: AUDIO_CONFIG.sfx.splashVolume * clamp(playerSpeed * 0.04, 0.15, 1.0) * wetnessMuffle,
      pitch: clamp(0.8 + playerSpeed * 0.02, 0.8, 1.8),
    };
  }
  return true;
}
