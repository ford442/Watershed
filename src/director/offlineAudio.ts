/**
 * offlineAudio.ts — an export's soundtrack, rendered in an OfflineAudioContext.
 *
 * A Director export steps the run faster or slower than real time, so the live
 * Web Audio graph cannot be recorded. Instead each frame records what
 * ReactiveAudio mixes from (the player's speed, the water's flow and
 * turbulence, the biome, the wetness muffle), and after the last frame the same
 * mix (systems/audio/reactiveMix.ts) is stepped over those frames and rendered
 * as gain automation on the same loops, with the splash one-shots at the frames
 * the mix fires them and the speed-wind bed (SpeedWindAudio's buffer path) under
 * it. The result is sample-accurate to the video's frame clock.
 *
 * Not rendered: the positional transition roar (Reach maps only), positional
 * one-shot SFX (footsteps, impacts), the biome ambient bed and canyon reverb.
 */
import { AUDIO_CONFIG } from '../constants/audioConfig';
import { createReactiveMixFrame, createReactiveMixState, stepReactiveMix } from '../systems/audio/reactiveMix';
import { resolveSoundFile } from '../systems/audio/soundDefs';
import { seamLoopBuffer } from '../systems/audio/loopBuffer';
import { fillSpeedWindChannel, speedWindLoopLength } from '../systems/audio/speedWindBuffer';
import { mapSpeedToWind } from '../systems/audio/speedWind';
import { wetnessMuffleParams } from '../systems/audio/wetnessMuffle';

/** One frame of what the mix reads. */
export interface AudioFrameSample {
  playerSpeed: number;
  flowSpeed: number;
  turbulence: number;
  glacial: boolean;
  wetnessMuffle: number;
}

/** The export's frames, as columns. */
export class AudioFrameRecorder {
  readonly playerSpeed: number[] = [];
  readonly flowSpeed: number[] = [];
  readonly turbulence: number[] = [];
  readonly glacial: boolean[] = [];
  readonly wetnessMuffle: number[] = [];

  get length(): number {
    return this.playerSpeed.length;
  }

  record(sample: AudioFrameSample): void {
    this.playerSpeed.push(sample.playerSpeed);
    this.flowSpeed.push(sample.flowSpeed);
    this.turbulence.push(sample.turbulence);
    this.glacial.push(sample.glacial);
    this.wetnessMuffle.push(sample.wetnessMuffle);
  }
}

export interface MixOptions {
  fps: number;
  lowQuality: boolean;
  /** Settings channel volumes (0–1). */
  musicVolume: number;
  sfxVolume: number;
}

type LoopLayer = 'low' | 'mid' | 'high' | 'rapids' | 'whoosh' | 'coldWind' | 'iceCrack';

const LOOP_SOUNDS: Record<LoopLayer, { name: string; rate: number }> = {
  low: { name: AUDIO_CONFIG.defaultAmbientTracks.low, rate: 1 },
  mid: { name: AUDIO_CONFIG.defaultAmbientTracks.mid, rate: 1 },
  high: { name: AUDIO_CONFIG.defaultAmbientTracks.high, rate: 1 },
  rapids: { name: AUDIO_CONFIG.defaultSfxTracks.rapids, rate: 1 },
  whoosh: { name: AUDIO_CONFIG.defaultSfxTracks.whoosh, rate: 1 },
  coldWind: { name: AUDIO_CONFIG.defaultSfxTracks.coldWind, rate: 1 },
  iceCrack: { name: AUDIO_CONFIG.defaultSfxTracks.iceCrack, rate: 0.85 },
};
const LOOP_LAYERS = Object.keys(LOOP_SOUNDS) as LoopLayer[];

/** The mix's automation: one gain per frame per loop, the wind's gain and cutoff, and the splashes. */
export interface MixAutomation {
  frames: number;
  gains: Record<LoopLayer, Float32Array>;
  windGain: Float32Array;
  windCutoff: Float32Array;
  splashes: { frame: number; volume: number; pitch: number }[];
}

/** Step the live mix over the recorded frames (pure; the render below plays it). */
export function automateMix(frames: AudioFrameRecorder, options: MixOptions): MixAutomation {
  const n = frames.length;
  const delta = 1 / options.fps;
  const gains = Object.fromEntries(LOOP_LAYERS.map((layer) => [layer, new Float32Array(n)])) as Record<
    LoopLayer,
    Float32Array
  >;
  const windGain = new Float32Array(n);
  const windCutoff = new Float32Array(n);
  const splashes: MixAutomation['splashes'] = [];
  const state = createReactiveMixState();
  const out = createReactiveMixFrame();
  const music = AUDIO_CONFIG.masterVolume * options.musicVolume;
  const sfx = AUDIO_CONFIG.masterVolume * options.sfxVolume;
  const wind = AUDIO_CONFIG.wind;
  let windFollow = 0;
  let cutoff: number = wind.cutoffAtRest;
  for (let f = 0; f < n; f += 1) {
    const muffle = frames.wetnessMuffle[f];
    stepReactiveMix(
      state,
      {
        delta,
        playerSpeed: frames.playerSpeed[f],
        flowSpeed: frames.flowSpeed[f],
        turbulence: frames.turbulence[f],
        lowQuality: options.lowQuality,
        glacial: frames.glacial[f],
        music,
        sfx,
        wetnessMuffle: muffle,
      },
      out,
    );
    for (const layer of LOOP_LAYERS) gains[layer][f] = out.gains[layer];
    if (out.splash) splashes.push({ frame: f, volume: out.splash.volume * sfx, pitch: out.splash.pitch });

    // SpeedWindAudio's buffer path (speedWindVoice.ts): follow, muffle, brighten with speed.
    const mapped = mapSpeedToWind(frames.playerSpeed[f], wind);
    windFollow += (mapped.gain - windFollow) * Math.min(1, wind.crossfadeSpeed * delta);
    const wet = wetnessMuffleParams(muffle);
    windGain[f] = Number.isFinite(windFollow) ? windFollow * wind.maxVolume * sfx * wet.gain : 0;
    const target = Math.min(mapped.cutoffHz, wet.cutoffHz);
    cutoff += (target - cutoff) * Math.min(1, wind.crossfadeSpeed * delta);
    windCutoff[f] = Number.isFinite(cutoff) ? cutoff : wind.cutoffAtRest;
  }
  return { frames: n, gains, windGain, windCutoff, splashes };
}

const BASE_SOUND_URL = import.meta.env.BASE_URL || '/';

/** Fetch and decode one sound for `ctx` (null when missing: the layer is left out). */
async function loadSound(ctx: BaseAudioContext, name: string, signal: AbortSignal): Promise<AudioBuffer | null> {
  const def = resolveSoundFile(name);
  if (!def) return null;
  try {
    const res = await fetch(`${BASE_SOUND_URL}sounds/${def.file}`, { signal });
    if (!res.ok) return null;
    const decoded = await ctx.decodeAudioData(await res.arrayBuffer());
    return def.loop ? seamLoopBuffer(decoded, (c, l, r) => ctx.createBuffer(c, l, r)) : decoded;
  } catch (error) {
    if (signal.aborted) throw error;
    console.warn(`[director] sound ${name} unavailable for the export`, error);
    return null;
  }
}

/** A frame-rate gain track as an AudioParam curve over the whole render. */
function automate(param: AudioParam, values: Float32Array, durationSec: number): void {
  param.value = values[0] ?? 0;
  if (values.length >= 2) param.setValueCurveAtTime(values, 0, durationSec);
}

export interface RenderedAudio {
  buffer: AudioBuffer;
  /** Sound names that could not be loaded (their layers are silent). */
  missing: string[];
}

/** Render the mix to a stereo buffer exactly `frames / fps` seconds long. */
export async function renderOfflineAudio(
  automation: MixAutomation,
  fps: number,
  sampleRate: number,
  signal: AbortSignal,
): Promise<RenderedAudio> {
  const durationSec = automation.frames / fps;
  const length = Math.max(1, Math.round(durationSec * sampleRate));
  const ctx = new OfflineAudioContext({ numberOfChannels: 2, length, sampleRate });
  // Glue and a ceiling: a waterfall's roar plus splashes should not clip the file.
  const master = ctx.createDynamicsCompressor();
  master.threshold.value = -10;
  master.ratio.value = 4;
  master.connect(ctx.destination);

  const names = [...new Set([...LOOP_LAYERS.map((l) => LOOP_SOUNDS[l].name), AUDIO_CONFIG.defaultSfxTracks.splash])];
  const buffers = new Map<string, AudioBuffer | null>();
  await Promise.all(names.map(async (name) => buffers.set(name, await loadSound(ctx, name, signal))));
  const missing = names.filter((name) => !buffers.get(name));

  for (const layer of LOOP_LAYERS) {
    const { name, rate } = LOOP_SOUNDS[layer];
    const buffer = buffers.get(name);
    if (!buffer || durationSec <= 0) continue;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.playbackRate.value = rate;
    const gain = ctx.createGain();
    automate(gain.gain, automation.gains[layer], durationSec);
    source.connect(gain).connect(master);
    source.start(0);
  }

  // The speed-wind bed: the synthesized gusting loop through its lowpass.
  if (durationSec > 0) {
    const loop = ctx.createBuffer(1, speedWindLoopLength(sampleRate), sampleRate);
    fillSpeedWindChannel(loop.getChannelData(0));
    const source = ctx.createBufferSource();
    source.buffer = loop;
    source.loop = true;
    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.Q.value = 0.7;
    automate(lowpass.frequency, automation.windCutoff, durationSec);
    const gain = ctx.createGain();
    automate(gain.gain, automation.windGain, durationSec);
    source.connect(lowpass).connect(gain).connect(master);
    source.start(0);
  }

  const splash = buffers.get(AUDIO_CONFIG.defaultSfxTracks.splash);
  const splashDef = resolveSoundFile(AUDIO_CONFIG.defaultSfxTracks.splash);
  if (splash) {
    for (const s of automation.splashes) {
      const source = ctx.createBufferSource();
      source.buffer = splash;
      source.playbackRate.value = s.pitch;
      const gain = ctx.createGain();
      gain.gain.value = s.volume * (splashDef?.baseVolume ?? 1);
      source.connect(gain).connect(master);
      source.start(s.frame / fps);
    }
  }

  signal.throwIfAborted();
  return { buffer: await ctx.startRendering(), missing };
}
