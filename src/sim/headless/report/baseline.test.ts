/**
 * baseline.test.ts — the pure half of the balance lab (#577 D/E): baseline diffs, the summary
 * table, `--set` resolution. The runs themselves are in runReport.campaign.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { MOVEMENT } from '../../../constants/game';
import { summarize, summaryTable } from '../campaign/campaignJob';
import { baselineOf, compareToBaseline } from './baseline';
import type { RunReport } from './runReport';
import { applyTunables, readTunable } from './tunables';

function report(over: Partial<RunReport> = {}): RunReport {
  return {
    schema: 1,
    map: 'hydro',
    vehicle: 'runner',
    pilot: 'cautious',
    seedIndex: 0,
    launchHour: 18,
    quality: 'medium',
    overrides: {},
    assistBits: 0,
    finished: true,
    stop: 'finished',
    timeSec: 100,
    finishSegment: 15,
    splits: [],
    furthestSegment: 15,
    deaths: [],
    deathsBySegment: {},
    respawns: 0,
    inWaterSec: 50,
    flowMeanMs: 3,
    flowMaxMs: 6,
    hazards: { telegraphed: 0, activated: 0, hits: 0, survived: 0, list: [] },
    steps: 6000,
    wallMs: 1000,
    simPerWall: 100,
    ...over,
  };
}

describe('compareToBaseline', () => {
  const baseline = baselineOf({ map: 'hydro', pilot: 'cautious' }, report());

  it('stores the resolved spec, so a later default cannot change what it pins', () => {
    expect(baseline.spec).toMatchObject({ map: 'hydro', pilot: 'cautious', launchHour: 18, quality: 'medium', maxDeaths: 5 });
  });

  it('accepts the same run, and a time inside the tolerance', () => {
    expect(compareToBaseline(baseline, report())).toEqual([]);
    expect(compareToBaseline(baseline, report({ timeSec: 104.9 }))).toEqual([]);
  });

  it('says how far a time moved past the tolerance', () => {
    expect(compareToBaseline(baseline, report({ timeSec: 107.5 }))).toEqual([
      'hydro/cautious: timeSec 100 → 107.5 (+7.5 %, tolerance 5 %)',
    ]);
  });

  it('fails a pilot that no longer finishes, with where it died', () => {
    const lines = compareToBaseline(
      baseline,
      report({
        finished: false,
        stop: 'gave-up',
        timeSec: null,
        finishSegment: null,
        furthestSegment: 9,
        deaths: [{ segmentIndex: 9, cause: 'below-envelope', tSec: 40 }],
        deathsBySegment: { 9: 1 },
        respawns: 0,
      }),
    );
    expect(lines[0]).toBe('hydro/cautious: no longer finishes (gave-up, last death in segment 9, below-envelope; furthest segment 9, was 15)');
    expect(lines).toContain('hydro/cautious: deaths 0 → 1');
    expect(lines).toContain('hydro/cautious: deathsBySegment {} → {"9":1}');
  });

  it('asks for a re-record across a schema change', () => {
    expect(compareToBaseline({ ...baseline, schema: 0 }, report())[0]).toMatch(/re-record/);
  });
});

describe('summary', () => {
  it('folds seeds into one row per map, pilot and hour', () => {
    const rows = summarize([
      report({ seedIndex: 0, timeSec: 100 }),
      report({ seedIndex: 1, timeSec: 120, deaths: [{ segmentIndex: 7, cause: 'other', tSec: 1 }], deathsBySegment: { 7: 1 } }),
      report({ seedIndex: 2, finished: false, stop: 'gave-up', timeSec: null, deathsBySegment: { 7: 2, 3: 1 }, deaths: [] }),
      report({ map: 'meander', pilot: 'racer', timeSec: 273 }),
    ]);
    expect(rows.map((r) => `${r.map}/${r.pilot}`)).toEqual(['meander/racer', 'hydro/cautious']);
    const hydro = rows[1];
    expect(hydro).toMatchObject({ runs: 3, finished: 2, medianTimeSec: 110, bestTimeSec: 100, deadliest: '7×3 3×1' });
    const table = summaryTable(rows);
    expect(table.split('\n')[0]).toMatch(/^\| map +\| vehicle \| pilot +\| hour \| finish \| median/);
    expect(table).toContain('| 2/3    | 1:50.0 | 1:40.0 |');
  });
});

describe('tunables', () => {
  it('writes a field and puts it back', () => {
    const before = MOVEMENT.SLIDE_SPEED_BOOST;
    const restore = applyTunables({ 'MOVEMENT.SLIDE_SPEED_BOOST': 1.2 });
    expect(readTunable('MOVEMENT.SLIDE_SPEED_BOOST')).toBe(1.2);
    expect(MOVEMENT.SLIDE_SPEED_BOOST).toBe(1.2);
    restore();
    expect(MOVEMENT.SLIDE_SPEED_BOOST).toBe(before);
  });

  it('refuses unknown tables, missing fields and non-numbers, changing nothing', () => {
    const before = MOVEMENT.DODGE_FORCE;
    expect(() => applyTunables({ 'MOVEMENT.DODGE_FORCE': 1, 'NOPE.X': 1 })).toThrow(/unknown table/);
    expect(MOVEMENT.DODGE_FORCE).toBe(before);
    expect(() => readTunable('MOVEMENT.NOT_A_FIELD')).toThrow(/not a numeric field/);
    expect(() => applyTunables({ 'MOVEMENT.DODGE_FORCE': Number.NaN })).toThrow(/finite/);
  });
});
