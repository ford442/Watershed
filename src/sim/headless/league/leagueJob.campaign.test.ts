/**
 * leagueJob.campaign.test.ts — which board a run belongs to, and what it takes to be on one
 * (#660 B). The service's own tests (server/test/) run the same job through the bundle.
 */
import { describe, expect, it } from 'vitest';
import { dailyRiverFor } from '../../../systems/daily/dailyRiver';
import { importGhostFromJson } from '../../../systems/ghost/ghostExport';
import { DEFAULT_RUN_CONDITIONS } from '../../../systems/journey/runSessionTypes';
import { DEFAULT_MAP_CONFIG } from '../../../systems/map/MapSystem';
import { LEAGUE_RIVER_BACKING_MAP } from '../../../systems/runRecord/leagueContract';
import { exportWsRunToJson, type RunOutcome, type RunRecordSetup, type WsRunFile } from '../../../systems/runRecord/wsrunFile';
import { loadHeadlessNative } from '../nativeNode';
import { recordPilotFinish } from '../verify/pilotRecord';
import { leagueBoardFor, verifyLeagueRiver, verifyLeagueRun } from './leagueJob';

const DAY = '2026-12-25';

describe('leagueBoardFor', () => {
  const daily = dailyRiverFor(DAY);
  const setup: RunRecordSetup = {
    mapId: daily.mapId,
    mapRevision: '00000000',
    vehicle: 'runner',
    launchHour: daily.launchHour,
    seed: DEFAULT_MAP_CONFIG.seed,
    quality: 'medium',
    conditions: daily.conditions,
    assists: 0,
    journeyMode: 'single',
    loadoutId: 'x',
    placedCacheIds: [],
    river: null,
  };
  const finished: RunOutcome = { steps: 10, finishStep: 10, timeMs: 167, splits: [], checksums: [], finalChecksum: null, pose: null, wipeout: false };
  const cls = { vehicle: 'runner', assists: 0, launchHour: daily.launchHour };

  it('puts a finish of the day’s river on the day’s board, by vehicle and assists', () => {
    expect(leagueBoardFor(setup, finished)).toEqual({ board: { kind: 'daily', date: DAY, ...cls } });
    expect(leagueBoardFor({ ...setup, vehicle: 'kayak', assists: 4 }, finished)).toEqual({
      board: { kind: 'daily', date: DAY, ...cls, vehicle: 'kayak', assists: 4 },
    });
  });

  it('says why a run is on none', () => {
    const why = (over: Partial<RunRecordSetup>, outcome = finished) => {
      const found = leagueBoardFor({ ...setup, ...over }, outcome);
      return 'unranked' in found ? found.unranked : found.board;
    };
    expect(why({}, { ...finished, finishStep: null, timeMs: null })).toBe('no_finish');
    expect(why({ seed: 7 })).toBe('not_standard');
    expect(why({ launchHour: (daily.launchHour + 1) % 24 })).toBe('not_the_daily');
    expect(why({ conditions: { ...daily.conditions, temperature: daily.conditions.temperature + 1 } })).toBe('not_the_daily');
    expect(why({ conditions: { ...daily.conditions, dailyKey: '2026-12-26' } })).toBe('not_the_daily');
    expect(why({ conditions: DEFAULT_RUN_CONDITIONS })).toBe('no_board');
    expect(why({ river: '1a2b3c4d' })).toBe('not_standard'); // the day's weather is not the river's
  });

  it('puts a player river on that river’s board, on the standard backing map and conditions', () => {
    const river = { ...setup, river: '1a2b3c4d', mapId: LEAGUE_RIVER_BACKING_MAP, conditions: DEFAULT_RUN_CONDITIONS };
    expect(leagueBoardFor(river, finished)).toEqual({ board: { kind: 'river', river: '1a2b3c4d', ...cls } });
    expect(leagueBoardFor({ ...river, mapId: 'lumber' }, finished)).toEqual({ unranked: 'not_standard' });
  });
});

describe('verifyLeagueRun', () => {
  it('names the board, writes the ghost, and holds a run from another build to this one when asked', async () => {
    const native = await loadHeadlessNative();
    const { mapId, launchHour, conditions } = dailyRiverFor(DAY);
    const text = await recordPilotFinish({ mapId, launchHour, conditions });
    const file = JSON.parse(text) as WsRunFile;
    const other = exportWsRunToJson({ ...file, build: { ...file.build, sim: 'deadbeef' } });
    const steps: number[] = [];

    const found = await verifyLeagueRun({ record: other, river: null, acrossBuilds: true }, { native, onSteps: (n) => steps.push(n) });
    expect(found).toMatchObject({ verdict: 'verified', reasons: [], board: { kind: 'daily', date: DAY }, unranked: null, outcome: { timeMs: file.claim.timeMs } });
    expect(steps).toEqual([file.claim.steps]);
    expect(importGhostFromJson(found.ghost!)).toMatchObject({ ok: true });

    expect(await verifyLeagueRun({ record: other, river: null }, { native })).toMatchObject({ verdict: 'refused', board: null, ghost: null });
    expect(await verifyLeagueRun({ record: '{}', river: null }, { native })).toMatchObject({ verdict: 'refused' });
  });
});

describe('verifyLeagueRiver', () => {
  it('refuses what is not a river, without throwing', async () => {
    const native = await loadHeadlessNative();
    expect(await verifyLeagueRiver({ segments: 'no' }, { native })).toMatchObject({ hash: null, verified: false, error: expect.any(String) });
  });
});
