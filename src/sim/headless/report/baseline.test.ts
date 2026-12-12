/**
 * baseline.test.ts — the pure half of the balance lab (#577 D/E): baseline diffs, the summary
 * table, `--set` resolution. The runs themselves are in runReport.campaign.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { MOVEMENT } from '../../../constants/game';
import { summarize, summaryTable } from '../campaign/campaignJob';
import { balanceRules, baselineName, baselineOf, compareToBaseline } from './baseline';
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
    vehicleModes: { capsizes: 0, cues: 0, uncued: 0, reboards: 0, portages: 0, swimSec: 0 },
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
      'hydro/cautious h18: timeSec 100 → 107.5 (+7.5 %, tolerance 5 %)',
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
    expect(lines[0]).toBe('hydro/cautious h18: no longer finishes (gave-up, last death in segment 9, below-envelope; furthest segment 9, was 15)');
    expect(lines).toContain('hydro/cautious h18: deaths 0 → 1');
    expect(lines).toContain('hydro/cautious h18: deathsBySegment {} → {"9":1}');
  });

  it('asks for a re-record across a schema change', () => {
    expect(compareToBaseline({ ...baseline, schema: 0 }, report())[0]).toMatch(/re-record/);
  });
});

describe('baseline names', () => {
  it('carry the vehicle and the launch hour', () => {
    expect(baselineName({ map: 'delta', pilot: 'cautious' })).toBe('delta-raft-cautious-h18.json');
    expect(baselineName({ map: 'hydro', pilot: 'racer', vehicle: 'runner', launchHour: 6 })).toBe('hydro-runner-racer-h06.json');
  });
});

describe('balanceRules (#617 C.2, D.3)', () => {
  const cell = (pilot: string, over: Partial<RunReport> = {}, launchHour = 14) =>
    baselineOf({ map: 'hydro', pilot: pilot as RunReport['pilot'], launchHour }, report({ pilot: pilot as RunReport['pilot'], launchHour, ...over }));
  const unfinished = { finished: false, stop: 'gave-up' as const, timeSec: null, finishSegment: null, furthestSegment: 9 };

  it('holds when the cautious pilot finishes, the racer is 10 % faster and the novice dies as often', () => {
    expect(balanceRules([cell('cautious'), cell('racer', { timeSec: 90 }), cell('novice', { timeSec: 130 })])).toEqual([]);
  });

  it('fails a cautious baseline that does not finish, unless the allow-list names it with a reason', () => {
    const set = [cell('cautious', unfinished)];
    expect(balanceRules(set)).toEqual(['hydro/cautious h14: the cautious pilot does not finish (gave-up at segment 9)']);
    expect(balanceRules(set, [{ baseline: 'hydro-runner-cautious-h14.json', reason: 'the dam release' }], 1)).toEqual([]);
    expect(balanceRules(set, [{ baseline: 'hydro-runner-cautious-h14.json', reason: ' ' }], 1)).toEqual([
      'hydro-runner-cautious-h14.json: allowed not to finish without a reason',
    ]);
  });

  it('keeps the allow-list shrinking: past its ceiling, or naming a baseline that finishes, it fails', () => {
    const allow = [{ baseline: 'hydro-runner-cautious-h14.json', reason: 'the dam release' }];
    expect(balanceRules([cell('cautious', unfinished)], allow, 0)[0]).toMatch(/ceiling is 0: it only shrinks/);
    expect(balanceRules([cell('cautious')], allow, 1)).toEqual([
      'hydro-runner-cautious-h14.json: finishes now — take it off the allow-list and lower the ceiling',
    ]);
    expect(balanceRules([], allow, 1)[0]).toMatch(/no such baseline/);
  });

  it('wants the racer 10 % faster and the novice dying at least as often, per hour', () => {
    const lines = balanceRules([cell('cautious', { deaths: [{ segmentIndex: 3, cause: 'other', tSec: 1 }] }), cell('racer', { timeSec: 95 }), cell('novice')]);
    expect(lines).toEqual([
      'hydro/racer h14: 95 s is 5.0 % faster than cautious (100 s); the rule is 10 %',
      'hydro/novice h14: the novice dies 0×, fewer than the cautious pilot (1×)',
    ]);
    // Another hour is another cell.
    expect(balanceRules([cell('cautious'), cell('racer', { timeSec: 95 }, 6)])).toEqual([]);
  });

  it('fails a raft baseline that capsized on a roll with no cue first (#624)', () => {
    const raft = (uncued: number) =>
      baselineOf(
        { map: 'delta', pilot: 'novice', vehicle: 'raft', launchHour: 14 },
        report({ map: 'delta', pilot: 'novice', vehicle: 'raft', launchHour: 14, vehicleModes: { capsizes: 3, cues: 3, uncued, reboards: 3, portages: 0, swimSec: 9 } }),
      );
    expect(raft(0).expect.vehicleModes).toEqual({ capsizes: 3, uncued: 0, reboards: 3, portages: 0 });
    expect(balanceRules([raft(0)])).toEqual([]);
    expect(balanceRules([raft(1)])).toEqual(['delta/raft/novice h14: 1 capsize(s) with no cue first']);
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
