import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { BASELINE_DIR, compareToBaseline, quantile, readJson, windowSums, withWindows } from './perfBaseline.mjs';

const tolerance = readJson(path.join(BASELINE_DIR, 'tolerance.json'));
const baseline = readJson(path.join(BASELINE_DIR, 'meander.json'));
const GATED = Object.keys(tolerance.suites.meander.gated);

/** Timings only: a count (draw calls) does not move with the box or its noise. */
const TIMED = Object.keys(baseline.metrics).filter((key) => tolerance.suites.meander.gated[key]?.unit !== 'count');

/** The baseline with each timing's p95 (or `keys`') scaled by `factor` (same calibration). */
function scaled(factor, keys = TIMED) {
  const metrics = structuredClone(baseline.metrics);
  for (const key of keys) metrics[key].p95 *= factor;
  return { calibrationMs: baseline.calibrationMs, metrics };
}

describe('perf baseline gate (#559 E)', () => {
  it('gates sim step and segment mount on the meander run; segment build is reported only (#639 B)', () => {
    expect(GATED).toEqual(expect.arrayContaining(['main/sim-step x60', 'main: segments/segment-mount']));
    expect(GATED).not.toContain('main: segments/segment-build');
    for (const key of GATED) expect(baseline.metrics[key]?.n).toBeGreaterThan(10);
  });

  it('reports a segment-build rise without failing (#639 B: its p95 is runner noise)', () => {
    const key = 'main: segments/segment-build';
    expect(compareToBaseline('meander', scaled(1.6, [key]), baseline, tolerance).failures).toEqual([]);
  });

  it('fails a 20 % p95 rise in the sim step', () => {
    for (const key of ['main/sim-step x60']) {
      const result = compareToBaseline('meander', scaled(1.2, [key]), baseline, tolerance);
      expect(result.failures.map((f) => f.key)).toEqual([key]);
    }
  });

  it('passes run-to-run noise and the same box measuring itself', () => {
    expect(compareToBaseline('meander', scaled(1), baseline, tolerance).failures).toEqual([]);
    expect(compareToBaseline('meander', scaled(1.12), baseline, tolerance).failures).toEqual([]);
  });

  it('normalises by calibration: a box twice as slow is not a regression', () => {
    const slow = scaled(2);
    slow.calibrationMs = baseline.calibrationMs * 2;
    expect(compareToBaseline('meander', slow, baseline, tolerance).failures).toEqual([]);
  });

  it('reports ungated spans without failing, and names a gated span with no samples', () => {
    const render = compareToBaseline('meander', scaled(3, ['main/render']), baseline, tolerance);
    expect(render.failures).toEqual([]);
    const current = scaled(1);
    delete current.metrics['main/sim-step x60'];
    expect(compareToBaseline('meander', current, baseline, tolerance).missing).toEqual(['main/sim-step x60']);
  });

  it('gates draw calls as a raw count, which a slower box does not excuse (#595 B.3)', () => {
    const key = 'main/renderer draw calls';
    expect(tolerance.suites.meander.gated[key]?.unit).toBe('count');
    const slow = scaled(1.2, [key]);
    slow.calibrationMs = baseline.calibrationMs * 2;
    expect(compareToBaseline('meander', slow, baseline, tolerance).failures.map((f) => f.key)).toEqual([key]);
    expect(compareToBaseline('meander', scaled(1.05, [key]), baseline, tolerance).failures).toEqual([]);
  });

  it('gates the sim step over windows of 60, on every map (#680: one step is a dozen clock ticks)', () => {
    for (const map of ['meander', 'glacial', 'lumber', 'hydro', 'delta']) {
      expect(tolerance.suites[map].gated['main/sim-step x60']).toBeDefined();
      expect(tolerance.suites[map].gated['main/sim-step']).toBeUndefined();
      expect(readJson(path.join(BASELINE_DIR, `${map}.json`)).metrics['main/sim-step x60'].n).toBe(30);
    }
  });

  it('sums full windows only, beside the single spans', () => {
    expect(windowSums([1, 2, 3, 4, 5], 2)).toEqual([3, 7]);
    const steps = Array.from({ length: 125 }, () => 0.5);
    const out = withWindows(new Map([['main/sim-step', steps]]));
    expect(out.get('main/sim-step x60')).toEqual([30, 30]);
    expect(out.get('main/sim-step')).toBe(steps);
    expect(withWindows(new Map([['main/render', [1]]])).has('main/sim-step x60')).toBe(false);
  });

  it('quantile interpolates', () => {
    expect(quantile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(quantile([0, 10], 0.95)).toBeCloseTo(9.5);
    expect(quantile([], 0.5)).toBeNull();
  });
});
