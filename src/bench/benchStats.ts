/**
 * benchStats.ts — the benchmark's arithmetic: frames → a cell's numbers, cells → a preset (#683 A).
 */
import { RENDER_SCALE_MIN, SLOW_FRAME_RATIO, frameTimeBudgetMs } from '../rendering/renderScale';
import { frameWorkMs, summarizeFrameWindow } from '../rendering/frameWork';
import type { GpuTimerSource } from '../rendering/gpuTimer';
import type { QualityPreset } from '../systems/session/sessionStore';
import type { SettingsQuality } from '../systems/settings/settingsDerive';
import { BENCH_POSES, type BenchPoseId } from './benchPlan';

export interface BenchFrame {
  /** Since the frame before: what the player sees. Never under the display's own interval. */
  frameMs: number;
  /** The main thread's work in it. */
  cpuMs: number;
  /** The GPU's last resolved frame, or null without a GPU timer. */
  gpuMs: number | null;
}

export interface Spread {
  p50: number;
  p95: number;
}

export interface BenchCell {
  pose: BenchPoseId;
  preset: QualityPreset;
  frames: number;
  frame: Spread;
  /** Frames per second over the slowest 1 % of frames. */
  low1Fps: number;
  cpu: Spread;
  gpu: Spread | null;
  /** Drawing buffer, px: render scale 1. */
  width: number;
  height: number;
  /** Anti-aliasing tier the post chain had committed to. */
  aa: string;
  /** Where the render-scale valve comes to rest here; null: over budget even at its floor. */
  heldScale: number | null;
}

/** The render scale the game may hold and still be called right for this machine. */
export const RECOMMEND_MIN_SCALE = 0.8;

const TARGET_FPS = 60;
/** The valve's own slow line (LODManager): past it, it closes. */
const SLOW_MS = frameTimeBudgetMs(TARGET_FPS) * SLOW_FRAME_RATIO;

/** Linear-interpolated quantile of `values` (any order); 0 for none. */
export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const a = sorted[lo] ?? 0;
  const b = sorted[Math.min(sorted.length - 1, lo + 1)] ?? a;
  return a + (b - a) * (at - lo);
}

export function spread(values: readonly number[]): Spread {
  return { p50: quantile(values, 0.5), p95: quantile(values, 0.95) };
}

/** 1 % low: the mean of the slowest hundredth of the frames (one at least), as a frame rate. */
export function onePercentLowFps(frameMs: readonly number[]): number {
  if (frameMs.length === 0) return 0;
  const slowest = [...frameMs].sort((a, b) => b - a).slice(0, Math.max(1, Math.round(frameMs.length / 100)));
  const mean = slowest.reduce((sum, ms) => sum + ms, 0) / slowest.length;
  return mean > 0 ? 1000 / mean : 0;
}

/** The numbers of one measured window. */
export function measureFrames(frames: readonly BenchFrame[]): Pick<BenchCell, 'frames' | 'frame' | 'low1Fps' | 'cpu' | 'gpu'> {
  const frameMs = frames.map((f) => f.frameMs);
  const gpuMs = frames.flatMap((f) => (f.gpuMs === null ? [] : [f.gpuMs]));
  return {
    frames: frames.length,
    frame: spread(frameMs),
    low1Fps: onePercentLowFps(frameMs),
    cpu: spread(frames.map((f) => f.cpuMs)),
    gpu: gpuMs.length > 0 ? spread(gpuMs) : null,
  };
}

/** Would the render-scale valve leave these frames alone? The game's own reading of a window. */
export function valveRests(frames: readonly BenchFrame[]): boolean {
  const gpuTimed = frames.some((f) => f.gpuMs !== null);
  const source: GpuTimerSource = gpuTimed ? 'gpu-timestamp' : 'cpu-fallback';
  const work = frames.map((f) => frameWorkMs({ cpuWorkMs: f.cpuMs, gpuMs: f.gpuMs, source }));
  const window = summarizeFrameWindow(frames.map((f) => f.frameMs), work, { gpuTimed, missedFrameMs: SLOW_MS });
  return window.meanWorkMs <= SLOW_MS;
}

export interface Recommendation {
  preset: SettingsQuality;
  /**
   * holds    every pose rests at `RECOMMEND_MIN_SCALE` or above
   * strained nothing does: the lowest preset, which every pose holds at a lower resolution
   * slow     not even that
   */
  verdict: 'holds' | 'strained' | 'slow';
}

/** What a player can pick, best first. Ultra is the adaptive ladder's, not theirs. */
const PICKABLE: readonly (readonly [SettingsQuality, QualityPreset])[] = [
  ['high', 'high'],
  ['med', 'medium'],
  ['low', 'low'],
];

/** The lowest render scale `preset` came to rest at over the poses; null when one never did, or was not drawn. */
export function worstScale(cells: readonly BenchCell[], preset: QualityPreset): number | null {
  let worst = 1;
  for (const { id } of BENCH_POSES) {
    const cell = cells.find((c) => c.pose === id && c.preset === preset);
    if (!cell || cell.heldScale === null) return null;
    worst = Math.min(worst, cell.heldScale);
  }
  return worst;
}

/** The best preset this machine holds in every pose. */
export function recommendPreset(cells: readonly BenchCell[]): Recommendation {
  for (const [preset, level] of PICKABLE) {
    if ((worstScale(cells, level) ?? 0) >= RECOMMEND_MIN_SCALE) return { preset, verdict: 'holds' };
  }
  return { preset: 'low', verdict: (worstScale(cells, 'low') ?? 0) >= RENDER_SCALE_MIN ? 'strained' : 'slow' };
}
