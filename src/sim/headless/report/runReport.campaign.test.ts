/**
 * runReport.campaign.test.ts — the balance lab's contract (#577 C/D).
 *
 *   - a report is a pure function of its spec (wall time aside), and the committed baseline for
 *     the hydro dam / cautious reads it exactly (`pnpm campaign --baselines` checks all fifteen);
 *   - a wipeout is a death, recorded where and why, followed by the page's respawn: the glacial
 *     cautious run dies once in segment 9 and still finishes;
 *   - the racer is faster than the cautious pilot; novices differ by seed and repeat per seed;
 *   - a pilot run exports a `.wsghost` that the ghost pilot replays to the same finish;
 *   - a `--set` override is the run's alone, and a gameplay change shows up as a readable diff.
 */
import { breathe } from '../../../testing/breathe';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PHYSICS } from '../../../constants/game';
import { importGhostFromJson } from '../../../systems/ghost/ghostExport';
import { createHeadlessRun } from '../createHeadlessRun';
import { ghostPilot } from '../pilots/ghost';
import { runUntil } from '../pilots/runUntil';
import { baselineName, compareToBaseline, type Baseline } from './baseline';
import { runReport, type RunReport, type RunSpec } from './runReport';

const baselinePath = (spec: Pick<RunSpec, 'map' | 'pilot'>): string =>
  fileURLToPath(new URL(`../../../../verification/campaign-baselines/${baselineName(spec)}`, import.meta.url));
const readBaseline = (spec: Pick<RunSpec, 'map' | 'pilot'>): Baseline =>
  JSON.parse(readFileSync(baselinePath(spec), 'utf8')) as Baseline;

/** Everything but the wall clock. */
const pure = ({ wallMs: _w, simPerWall: _s, ghost: _g, ...rest }: RunReport) => rest;

describe('run reports', () => {
  it('are a function of the spec, and the hydro/cautious baseline reads them exactly', async () => {
    const baseline = readBaseline({ map: 'hydro', pilot: 'cautious' });
    const a = await runReport(baseline.spec);
    const b = await runReport(baseline.spec);
    expect(pure(b)).toEqual(pure(a));
    expect(compareToBaseline(baseline, a)).toEqual([]);
    expect(a.finished).toBe(true);
    expect(a.finishSegment).toBe(15);
    expect(a.splits[0].segmentIndex).toBe(0);
    expect(a.inWaterSec).toBeGreaterThan(0);
    expect(a.steps).toBeGreaterThan(a.timeSec! * 60 - 1);
  });

  it('records a death and respawns as the wipeout screen does: glacial/cautious dies in segment 9 and finishes', async () => {
    const report = await runReport({ map: 'glacial', pilot: 'cautious' });
    expect(report.deaths).toHaveLength(1);
    expect(report.deaths[0].segmentIndex).toBe(9);
    expect(report.deathsBySegment).toEqual({ 9: 1 });
    expect(report.respawns).toBe(1);
    expect(report.finished).toBe(true);
    expect(report.finishSegment).toBe(17);
    // The run clock runs through the death: the finish is after it.
    expect(report.timeSec!).toBeGreaterThan(report.deaths[0].tSec);
  });

  it('times the racer under the cautious pilot, and seeds each novice apart', async () => {
    const cautious = await runReport({ map: 'hydro', pilot: 'cautious' });
    const racer = await runReport({ map: 'hydro', pilot: 'racer' });
    expect(racer.finished).toBe(true);
    expect(racer.timeSec!).toBeLessThan(cautious.timeSec! * 0.95);

    await breathe();
    const novice0 = await runReport({ map: 'hydro', pilot: 'novice', seedIndex: 0 });
    const novice1 = await runReport({ map: 'hydro', pilot: 'novice', seedIndex: 1 });
    await breathe();
    const novice0again = await runReport({ map: 'hydro', pilot: 'novice', seedIndex: 0 });
    expect(pure(novice0again)).toEqual(pure(novice0));
    expect(novice1.splits).not.toEqual(novice0.splits);
  });

  it('exports a pilot run as a .wsghost that the ghost pilot replays to the same finish', async () => {
    const report = await runReport({ map: 'hydro', pilot: 'racer', exportGhost: true });
    expect(report.ghost).toBeDefined();
    const parsed = importGhostFromJson(report.ghost!);
    if (!parsed.ok) throw new Error(`ghost rejected: ${parsed.reason}`);
    expect((parsed.file as { pilot?: string }).pilot).toBe('racer');
    expect(parsed.file.launchHour).toBe(18);
    const ghost = ghostPilot(parsed.file);
    if (!ghost) throw new Error('ghost cannot be replayed');
    const run = await createHeadlessRun({
      mapId: ghost.plan.mapId,
      vehicle: ghost.plan.vehicle,
      launchHour: ghost.plan.launchHour,
      seed: ghost.plan.seed,
      conditions: ghost.plan.conditions,
      quality: 'medium',
    });
    try {
      const replay = runUntil(run, ghost.input, { maxFrames: 20_000 });
      expect(replay.stop).toBe('finished');
      expect(run.finish?.segmentIndex).toBe(report.finishSegment);
      // A 10 Hz input track replays a 60 Hz pilot as it replays a player: the same run, give or take the windows.
      const last = replay.splits.at(-1)!;
      const recorded = report.splits.at(-1)!;
      expect(last[0]).toBe(recorded.segmentIndex);
      // 8 %: the racer taps the tuner's boost (#617 C) for one frame, and the window that keeps the
      // tap replays it up to five frames late — a boost 0.4 s long at 55 starts somewhere else.
      expect(Math.abs(last[1] / 1000 - recorded.tSec) / recorded.tSec).toBeLessThan(0.08);
    } finally {
      run.dispose();
    }
  });

  it('applies a --override set to its run only, and a gameplay change reads as a diff against the baseline', async () => {
    const gravity = PHYSICS.GRAVITY;
    const baseline = readBaseline({ map: 'hydro', pilot: 'cautious' });
    // Half gravity: heavier barely moves this run's finish time.
    const lighter = await runReport({ ...baseline.spec, overrides: { 'PHYSICS.GRAVITY': gravity * 0.5 } });
    expect(PHYSICS.GRAVITY).toBe(gravity);
    expect(lighter.overrides).toEqual({ 'PHYSICS.GRAVITY': gravity * 0.5 });
    const diff = compareToBaseline(baseline, lighter);
    expect(diff).toContainEqual(expect.stringMatching(/^hydro\/cautious h18: timeSec [\d.]+ → [\d.]+ \([+-][\d.]+ %, tolerance 5 %\)$/));
    expect(diff.find((line) => line.includes(': timeSec '))).toContain(` ${baseline.expect.timeSec} → ${lighter.timeSec} `);
  });
});
