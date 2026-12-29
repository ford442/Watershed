/** A race's run goes to the board only when the player asked for it (#671, LEAGUE_PRIVACY.md). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const submitClockedRun = vi.hoisted(() => vi.fn());
vi.mock('../config/league', () => ({ LEAGUE_URL: 'https://league.test' }));
vi.mock('../experience/league/leagueClockChunk', () => ({ leagueClockChunk: { get: () => ({ submitClockedRun }) } }));

import { getLeagueRunStatus, setLeagueRunStatus } from '../experience/league/leagueRunStatus';
import type { ClockedRunResult } from '../experience/runClock/runClock';
import { TERMS } from '../testing/raceTestKit';
import { hasBoard, submitRaceRun, wantsTheBoard, wantTheBoard } from './raceLeague';

const RESULT: ClockedRunResult = { run: '{}', timeMs: 30_000, startedAt: 1, finishedAt: 2 };
const DAILY = { ...TERMS, conditions: { ...TERMS.conditions, dailyKey: '2026-12-29' } };
const RIVER = { ...TERMS, river: 'abcd1234' };

beforeEach(() => {
  submitClockedRun.mockClear();
  wantTheBoard(false);
});

describe('raceLeague', () => {
  it('knows the rivers that have a board', () => {
    expect([TERMS, DAILY, RIVER].map(hasBoard)).toEqual([false, true, true]);
  });

  it('sends nothing unless the box was ticked, and clears the last run’s league line', () => {
    expect(wantsTheBoard()).toBe(false);
    setLeagueRunStatus({ state: 'waiting' } as never);
    submitRaceRun(RESULT, DAILY);
    expect(submitClockedRun).not.toHaveBeenCalled();
    expect(getLeagueRunStatus()).toEqual({ state: 'none' });
  });

  it('sends a ticked run on a river with a board, and no other', () => {
    wantTheBoard(true);
    submitRaceRun(RESULT, TERMS);
    submitRaceRun(RESULT, null);
    expect(submitClockedRun).not.toHaveBeenCalled();
    submitRaceRun(RESULT, RIVER);
    expect(submitClockedRun).toHaveBeenCalledExactlyOnceWith(RESULT);
  });
});
