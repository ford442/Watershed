/** The benchmark's plan, order of work, arithmetic, report and words (#683 A). */
import { describe, expect, it } from 'vitest';
import type { QualityPreset } from '../systems/session/sessionStore';
import type { SegmentFrame } from '../systems/map/segmentFrames';
import { weatherScriptHasWeather } from '../systems/weather/weatherScript';
import { createFlight, flownMetres } from './benchFlight';
import {
  BENCH_LAUNCH_WEATHER,
  BENCH_POSES,
  BENCH_PRESETS,
  BENCH_SPEED,
  BENCH_TIMING,
  BENCH_WEATHER,
  type BenchPose,
} from './benchPlan';
import { reportText, type BenchReport } from './benchReport';
import { runBenchmark, type BenchHost, type BenchStep } from './benchRun';
import {
  measureFrames,
  onePercentLowFps,
  quantile,
  recommendPreset,
  valveRests,
  type BenchCell,
  type BenchFrame,
} from './benchStats';
import { BENCH_TEXT, benchText, type BenchTextKey } from './benchText';

const VSYNC = 1000 / 60;
const frameOf = (gpuMs: number | null, cpuMs = 4): BenchFrame => ({
  frameMs: Math.max(VSYNC, gpuMs ?? 0, cpuMs),
  cpuMs,
  gpuMs,
});

function cell(pose: BenchCell['pose'], preset: QualityPreset, heldScale: number | null): BenchCell {
  const spread = { p50: 10, p95: 12 };
  return { pose, preset, frames: 180, frame: { p50: 16.7, p95: 17 }, low1Fps: 52, cpu: spread, gpu: spread, width: 1920, height: 1080, aa: 'traa', heldScale };
}
const everyPose = (preset: QualityPreset, held: number | null) => BENCH_POSES.map((p) => cell(p.id, preset, held));

/** A machine whose GPU takes `cost(preset) × scale²` ms a frame, reported two frames late. */
function fakeHost(cost: Record<QualityPreset, number>, over: Partial<BenchHost> = {}) {
  let preset: QualityPreset = 'low';
  let scale = 1;
  let compiling = 0;
  let programs = 100;
  const log: string[] = [];
  const pipeline = [0, 0];
  const host: BenchHost = {
    goTo: async (pose) => void log.push(`go ${pose.id}`),
    setPreset: (next) => {
      if (next !== preset) compiling = 30;
      preset = next;
    },
    setRenderScale: (next) => void (scale = next),
    restartFlight: () => void log.push(`measure ${preset} @${scale} programs ${programs}`),
    frame: async () => {
      if (compiling > 0) {
        compiling -= 1;
        programs += 1;
      }
      pipeline.push(cost[preset] * scale * scale);
      return frameOf(pipeline.shift() ?? 0);
    },
    programs: () => programs,
    interruptions: () => 0,
    picture: () => ({ width: 1920, height: 1080, aa: 'traa' }),
    ...over,
  };
  return { host, log };
}

describe('the plan', () => {
  it('launches a run that can rain, and starts it dry', () => {
    // InnerExperience mounts the weather only for a script that has some.
    expect(weatherScriptHasWeather(BENCH_LAUNCH_WEATHER)).toBe(true);
    expect(BENCH_LAUNCH_WEATHER[0]).toMatchObject({ atReachFraction: 0, weather: 'clear' });
    expect(BENCH_WEATHER.storm[0]).toMatchObject({ weather: 'storm', intensity: 1 });
  });

  it('visits each map once, downstream: the treadmill does not go back', () => {
    const maps = BENCH_POSES.map((p) => p.map);
    expect(maps.filter((m, i) => m !== maps[i - 1])).toEqual([...new Set(maps)]);
    BENCH_POSES.forEach((p, i) => {
      const before = BENCH_POSES[i - 1];
      if (before?.map === p.map) expect(p.segment).toBeGreaterThan(before.segment);
    });
  });
});

describe('numbers', () => {
  it('interpolates quantiles and takes the 1% low from the slowest frames', () => {
    expect(quantile([4, 1, 3, 2], 0.5)).toBe(2.5);
    expect(quantile([], 0.95)).toBe(0);
    // 198 frames at 10 ms and two at 50: the mean of the slowest two is 20 FPS.
    expect(onePercentLowFps([...Array<number>(198).fill(10), 50, 50])).toBeCloseTo(20);
    expect(onePercentLowFps([20, 10, 10])).toBeCloseTo(50);
    expect(onePercentLowFps([])).toBe(0);
  });

  it('reports no GPU time where no frame had one', () => {
    expect(measureFrames([frameOf(null), frameOf(null)]).gpu).toBeNull();
    expect(measureFrames([frameOf(null), frameOf(8)]).gpu).toEqual({ p50: 8, p95: 8 });
  });

  it('reads the valve as the game does: GPU time, or missed frames without it', () => {
    expect(valveRests([frameOf(19)])).toBe(true);
    expect(valveRests([frameOf(21)])).toBe(false);
    expect(valveRests([{ frameMs: 33, cpuMs: 4, gpuMs: null }])).toBe(false);
    expect(valveRests([{ frameMs: VSYNC, cpuMs: 4, gpuMs: null }])).toBe(true);
  });
});

describe('recommendPreset', () => {
  it('is the best preset every pose holds near full resolution', () => {
    expect(recommendPreset([...everyPose('low', 1), ...everyPose('medium', 1), ...everyPose('high', 0.8)])).toEqual({ preset: 'high', verdict: 'holds' });
    expect(recommendPreset([...everyPose('low', 1), ...everyPose('medium', 0.9), ...everyPose('high', 0.7)])).toEqual({ preset: 'med', verdict: 'holds' });
  });

  it('is decided by the worst pose, and never by one that was skipped', () => {
    const high = everyPose('high', 1).filter((c) => c.pose !== 'waterfall');
    expect(recommendPreset([...everyPose('low', 1), ...everyPose('medium', 1), ...high]).preset).toBe('med');
  });

  it('never recommends Ultra, which a player cannot pick', () => {
    const all = BENCH_PRESETS.flatMap((p) => everyPose(p, 1));
    expect(recommendPreset(all).preset).toBe('high');
  });

  it('falls to Low, and says when even that is slow', () => {
    expect(recommendPreset(everyPose('low', 0.6))).toEqual({ preset: 'low', verdict: 'strained' });
    expect(recommendPreset(everyPose('low', null))).toEqual({ preset: 'low', verdict: 'slow' });
  });
});

describe('runBenchmark', () => {
  it('measures every pose at every preset, at full resolution, once nothing compiles', async () => {
    const { host, log } = fakeHost({ low: 3, medium: 6, high: 10, ultra: 14 });
    const steps: BenchStep[] = [];
    const cells = await runBenchmark(host, BENCH_POSES, BENCH_PRESETS, BENCH_TIMING, (s) => steps.push(s));
    expect(cells.map((c) => `${c.pose} ${c.preset}`)).toEqual(
      BENCH_POSES.flatMap((p) => BENCH_PRESETS.map((q) => `${p.id} ${q}`)),
    );
    expect(cells.every((c) => c.heldScale === 1)).toBe(true);
    expect(cells[2]?.gpu?.p50).toBe(10);
    // The first walk compiles 30 programs a preset, all before its frames are taken.
    expect(log.slice(0, 4)).toEqual(['go waterfall', 'measure low @1 programs 100', 'measure medium @1 programs 130', 'measure high @1 programs 160']);
    expect(steps.at(-1)).toMatchObject({ preset: 'ultra', done: 15, total: 16 });
  });

  it('closes the render scale until the valve would rest', async () => {
    const { host } = fakeHost({ low: 3, medium: 24, high: 30, ultra: 200 });
    const cells = await runBenchmark(host, BENCH_POSES.slice(0, 1), BENCH_PRESETS, BENCH_TIMING);
    // 24·0.9² = 19.4 and 30·0.8² = 19.2 are under the 20 ms line; 200·0.5² = 50 is not.
    expect(cells.map((c) => c.heldScale)).toEqual([1, 0.9, 0.8, null]);
    // The table's times stay the full-resolution ones.
    expect(cells[1]?.gpu?.p50).toBe(24);
  });

  it('skips the presets above one that is hopeless, at that pose only', async () => {
    const { host } = fakeHost({ low: 3, medium: 200, high: 300, ultra: 400 });
    const cells = await runBenchmark(host, BENCH_POSES, BENCH_PRESETS, BENCH_TIMING);
    expect(cells.map((c) => c.preset)).toEqual(BENCH_POSES.flatMap(() => ['low', 'medium']));
  });

  it('takes a cell again when the tab was hidden during it', async () => {
    let calls = 0;
    // The second read (the end of the first try) sees one interruption.
    const { host, log } = fakeHost({ low: 3, medium: 3, high: 3, ultra: 3 }, { interruptions: () => ((calls += 1) >= 2 ? 1 : 0) });
    const cells = await runBenchmark(host, BENCH_POSES.slice(0, 1), ['low'], BENCH_TIMING);
    expect(cells).toHaveLength(1);
    expect(log.filter((l) => l.startsWith('measure'))).toHaveLength(2);
  });

  it('takes 60 to 90 s on a machine that holds every preset', async () => {
    let ms = 0;
    const { host } = fakeHost({ low: 3, medium: 6, high: 10, ultra: 14 });
    const { frame } = host;
    host.frame = async () => {
      const f = await frame();
      ms += f.frameMs;
      return f;
    };
    await runBenchmark(host, BENCH_POSES, BENCH_PRESETS, BENCH_TIMING);
    const total = ms + BENCH_POSES.length * BENCH_TIMING.arriveMs;
    expect(total).toBeGreaterThan(60_000);
    expect(total).toBeLessThan(90_000);
  });
});

describe('the flight', () => {
  /** Three straight 40 m segments going down 4 m each. */
  const frames = [4, 5, 6].map((index, n): SegmentFrame => ({
    index,
    zStart: -40 * n,
    zEnd: -40 * (n + 1),
    pathYMin: -4 * (n + 1),
    pathYMax: -4 * n,
    samples: Array.from({ length: 33 }, (_, i) => [0, -4 * (n + i / 32), -40 * (n + i / 32)] as const),
  }));
  const pose: Pick<BenchPose, 'fromT' | 'eye' | 'look'> = { fromT: 0.25, eye: 2, look: 'downstream' };

  it('starts in the pose’s segment and flies out and back', () => {
    const flight = createFlight(pose, 5, frames, 3);
    const start = flight?.(0);
    expect(start?.body[2]).toBeCloseTo(-50);
    expect(start?.eye[1]).toBeCloseTo((start?.body[1] ?? 0) + 2);
    expect(start?.target[2]).toBeLessThan(-70);
    expect(flight?.(6)?.body[2]).toBeCloseTo(-50);
    expect(Math.hypot(...(flight?.(1)?.velocity ?? [0, 0, 0]))).toBeCloseTo(BENCH_SPEED);
    expect(flownMetres(4, 3)).toEqual({ metres: 2 * BENCH_SPEED, direction: -1 });
  });

  it('looks back up the river for an upstream pose', () => {
    expect(createFlight({ ...pose, look: 'upstream' }, 5, frames, 3)?.(0).target[2]).toBeGreaterThan(-30);
  });

  it('waits for the segment', () => {
    expect(createFlight(pose, 9, frames, 3)).toBeNull();
  });
});

describe('the report', () => {
  const report: BenchReport = {
    version: 1,
    build: 'abc1234',
    backend: 'WebGPU',
    adapter: 'Example GPU',
    gpuTimed: true,
    quick: false,
    cells: [cell('waterfall', 'high', 0.8), { ...cell('delta', 'low', null), gpu: null }],
    recommendation: { preset: 'med', verdict: 'holds' },
  };

  it('is the adapter, the numbers and nothing else about the machine', () => {
    expect(reportText(report)).toMatchInlineSnapshot(`
      "Watershed benchmark v1
      Build:       abc1234
      Backend:     WebGPU
      Adapter:     Example GPU
      GPU timer:   yes
      Recommended: Medium

      Pose         Preset  FPS  1% low  Frame ms     GPU ms       CPU ms       Scale held  AA    Size
      Waterfall    High    60   52      16.7 / 17.0  10.0 / 12.0  10.0 / 12.0  0.8         traa  1920x1080
      Delta water  Low     60   52      16.7 / 17.0  n/a          10.0 / 12.0  <0.5        traa  1920x1080

      Times are p50 / p95 at render scale 1.0. Frame ms is never under the display interval; compare GPU ms.
      Scale held: where the render-scale valve comes to rest. A preset with no row was skipped as too slow."
    `);
    expect(reportText(report)).not.toContain(navigator.userAgent);
  });
});

describe('benchText', () => {
  it('has every key in every locale, with the same placeholders', () => {
    const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    const keys = Object.keys(BENCH_TEXT.en) as BenchTextKey[];
    for (const locale of ['es', 'fr'] as const) {
      for (const key of keys) expect(holes(benchText(locale, key)), `${locale} ${key}`).toEqual(holes(benchText('en', key)));
    }
    expect(benchText('en', 'use', { preset: 'High' })).toBe('Use High');
  });
});
