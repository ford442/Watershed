/**
 * benchRun.ts — the benchmark's order of work: every pose at every preset (#683 A).
 *
 * Knows the game only through `BenchHost`, so the whole walk runs in a unit test.
 *
 * A cell is drawn at render scale 1, which is what makes two reports comparable. When that is too
 * slow for the game's render-scale valve, the scale then closes a step at a time until the valve
 * would rest: the same answer the game reaches in play, without its seconds-long fuses.
 */
import { RENDER_SCALE_MAX, RENDER_SCALE_MIN, RENDER_SCALE_STEP, clampRenderScale } from '../rendering/renderScale';
import type { QualityPreset } from '../systems/session/sessionStore';
import type { BenchPose, BenchTiming } from './benchPlan';
import { measureFrames, valveRests, type BenchCell, type BenchFrame } from './benchStats';

export interface BenchHost {
  /** Put the run at `pose`: its map, its segments, its weather. */
  goTo(pose: BenchPose): Promise<void>;
  setPreset(preset: QualityPreset): void;
  setRenderScale(scale: number): void;
  /** Start the pose's flight again from its first frame. */
  restartFlight(): void;
  /** Resolves after the next frame has drawn. */
  frame(): Promise<BenchFrame>;
  /** Programs the renderer holds; null where that cannot be read. */
  programs(): number | null;
  /** Counts what spoils a measurement (the tab was hidden). */
  interruptions(): number;
  picture(): { width: number; height: number; aa: string };
}

export interface BenchStep {
  pose: BenchPose;
  preset: QualityPreset;
  /** Cells finished or skipped so far, and in all. */
  done: number;
  total: number;
}

/** Draw until the preset change has landed and stopped compiling. */
async function settle(host: BenchHost, timing: BenchTiming): Promise<void> {
  let elapsed = 0;
  let quiet = 0;
  let programs = host.programs();
  for (let drawn = 1; ; drawn += 1) {
    elapsed += (await host.frame()).frameMs;
    const now = host.programs();
    quiet = now === programs ? quiet + 1 : 0;
    programs = now;
    const settled = elapsed >= timing.settleMs && drawn >= timing.settleMinFrames && quiet >= timing.settleQuietFrames;
    if (settled || elapsed >= timing.settleMaxMs) return;
  }
}

async function measure(host: BenchHost, timing: BenchTiming): Promise<BenchFrame[]> {
  host.restartFlight();
  const frames: BenchFrame[] = [];
  for (let elapsed = 0; ; ) {
    const frame = await host.frame();
    frames.push(frame);
    elapsed += frame.frameMs;
    const enough = elapsed >= timing.measureMs && frames.length >= timing.measureMinFrames;
    if (enough || elapsed >= timing.measureMaxMs) return frames;
  }
}

/** The first render scale under 1 the valve would rest at; null when it would not even at the floor. */
async function closeValve(host: BenchHost, timing: BenchTiming): Promise<number | null> {
  for (let scale = RENDER_SCALE_MAX - RENDER_SCALE_STEP; ; scale -= RENDER_SCALE_STEP) {
    const step = clampRenderScale(scale);
    host.setRenderScale(step);
    for (let i = 0; i < timing.valveSkipFrames; i += 1) await host.frame();
    const frames: BenchFrame[] = [];
    for (let i = 0; i < timing.valveFrames; i += 1) frames.push(await host.frame());
    if (valveRests(frames)) return step;
    if (step <= RENDER_SCALE_MIN) return null;
  }
}

async function runCell(host: BenchHost, pose: BenchPose, preset: QualityPreset, timing: BenchTiming): Promise<BenchCell> {
  for (;;) {
    const before = host.interruptions();
    host.setRenderScale(RENDER_SCALE_MAX);
    host.setPreset(preset);
    await settle(host, timing);
    const frames = await measure(host, timing);
    const picture = host.picture();
    const heldScale = valveRests(frames) ? RENDER_SCALE_MAX : await closeValve(host, timing);
    // A hidden tab draws no frames, and its first one back spans all the time away: again.
    if (host.interruptions() !== before) continue;
    return { pose: pose.id, preset, ...measureFrames(frames), ...picture, heldScale };
  }
}

export async function runBenchmark(
  host: BenchHost,
  poses: readonly BenchPose[],
  presets: readonly QualityPreset[],
  timing: BenchTiming,
  onStep: (step: BenchStep) => void = () => undefined,
): Promise<BenchCell[]> {
  const cells: BenchCell[] = [];
  const total = poses.length * presets.length;
  for (const [p, pose] of poses.entries()) {
    const first = p * presets.length;
    onStep({ pose, preset: presets[0] ?? 'low', done: first, total });
    // The way there is not measured: take it at the cheapest preset.
    host.setPreset(presets[0] ?? 'low');
    host.setRenderScale(RENDER_SCALE_MAX);
    await host.goTo(pose);
    for (const [q, preset] of presets.entries()) {
      onStep({ pose, preset, done: first + q, total });
      const cell = await runCell(host, pose, preset, timing);
      cells.push(cell);
      if (cell.heldScale === null && timing.skipHopeless) break;
    }
  }
  return cells;
}
