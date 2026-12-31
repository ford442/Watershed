/**
 * benchPlan.ts — what the benchmark draws, for how long, and what it measures (#683 A).
 *
 * Four heavy poses, each walked through every preset. A pose is a stretch of a bundled map's
 * centreline that the camera flies out and back at a fixed speed, so every preset, backend and
 * build meets the same view at the same moment. A change here makes old reports incomparable:
 * bump `BENCH_VERSION`.
 */
import type { MapRegistryId } from '../maps/registry';
import type { QualityPreset } from '../systems/session/sessionStore';
import { constantWeatherScript, type WeatherScript } from '../systems/weather/weatherScript';

/** In every report. Two reports compare only when it is the same. */
export const BENCH_VERSION = 1;

export type BenchPoseId = 'slot' | 'waterfall' | 'storm' | 'delta';

export interface BenchPose {
  readonly id: BenchPoseId;
  readonly map: MapRegistryId;
  /** The map's own segment number. */
  readonly segment: number;
  /** Path parameter of the segment where the flight starts, 0–1. */
  readonly fromT: number;
  /** Eye height over the centreline, m. */
  readonly eye: number;
  /** Upstream looks back at what the river came down. */
  readonly look: 'downstream' | 'upstream';
  readonly weather: 'clear' | 'storm';
}

/** In river order within a map: the treadmill only goes forward. */
export const BENCH_POSES: readonly BenchPose[] = [
  { id: 'waterfall', map: 'meander', segment: 15, fromT: 0.3, eye: 4, look: 'upstream', weather: 'clear' },
  { id: 'storm', map: 'meander', segment: 17, fromT: 0.7, eye: 4, look: 'downstream', weather: 'storm' },
  { id: 'slot', map: 'meander', segment: 20, fromT: 0.4, eye: 4, look: 'downstream', weather: 'clear' },
  { id: 'delta', map: 'delta', segment: 3, fromT: 0.75, eye: 4, look: 'downstream', weather: 'clear' },
];

export const BENCH_WEATHER: Readonly<Record<BenchPose['weather'], WeatherScript>> = {
  clear: constantWeatherScript(),
  storm: constantWeatherScript({ type: 'storm', intensity: 1 }),
};

/**
 * What each run launches with, in place of the player's own pick. The storm is past the end of the
 * map and never comes, but a script without one mounts no weather to turn on at the storm's pose.
 */
export const BENCH_LAUNCH_WEATHER: WeatherScript = [
  ...BENCH_WEATHER.clear,
  ...BENCH_WEATHER.storm.map((step) => ({ ...step, atReachFraction: 1 })),
];

/** Cheapest first, so a preset that is already too slow spares the ones above it. */
export const BENCH_PRESETS: readonly QualityPreset[] = ['low', 'medium', 'high', 'ultra'];

/** The flight's speed, m/s. */
export const BENCH_SPEED = 12;
/** Seconds flown out before turning back: a full window's worth, so a fast machine sees each metre once. */
export const BENCH_LEG_SEC = 3;

export interface BenchTiming {
  /** A pose is reached once the treadmill has been still for this many frames. */
  stillFrames: number;
  /** Then, before its first cell. */
  arriveMs: number;
  /** A cell is measured for this long, and at least `measureMinFrames` (up to `measureMaxMs`). */
  measureMs: number;
  measureMinFrames: number;
  measureMaxMs: number;
  /** Before it: at least this long and this many frames, and no new program for `settleQuietFrames`. */
  settleMs: number;
  settleMinFrames: number;
  settleQuietFrames: number;
  settleMaxMs: number;
  /** Frames averaged at each render scale tried, after `valveSkipFrames` the GPU timer needs to catch up. */
  valveFrames: number;
  valveSkipFrames: number;
  /** Skip the presets above one that is too slow even at the lowest render scale. */
  skipHopeless: boolean;
}

export const BENCH_TIMING: BenchTiming = {
  stillFrames: 30,
  arriveMs: 2000,
  measureMs: 3000,
  measureMinFrames: 60,
  measureMaxMs: 6000,
  settleMs: 700,
  settleMinFrames: 40,
  settleQuietFrames: 20,
  settleMaxMs: 8000,
  valveFrames: 14,
  valveSkipFrames: 5,
  skipHopeless: true,
};

/** `?bench=quick`: every cell in a few frames, for the smoke on a software renderer. Its numbers mean nothing. */
export const BENCH_TIMING_QUICK: BenchTiming = {
  stillFrames: 4,
  arriveMs: 0,
  measureMs: 200,
  measureMinFrames: 3,
  measureMaxMs: 20_000,
  settleMs: 0,
  settleMinFrames: 3,
  settleQuietFrames: 1,
  settleMaxMs: 20_000,
  valveFrames: 1,
  valveSkipFrames: 0,
  skipHopeless: false,
};
