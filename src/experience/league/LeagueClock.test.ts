/** What the league makes of the run clock's reports (runClock.test.ts has the clock itself). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const queue = vi.hoisted(() => ({ run: vi.fn((_run: unknown) => 'queued-1' as string | null) }));
vi.mock('../../systems/league/submitQueue', () => ({ queueLeagueRun: queue.run }));

import { reportLeagueRun } from './LeagueClock';
import { getLeagueRunStatus } from './leagueRunStatus';

const result = { run: 'RECORD', timeMs: 67, startedAt: 1, finishedAt: 2 };

beforeEach(() => queue.run.mockClear());

describe('reportLeagueRun', () => {
  it('queues a finished run', () => {
    reportLeagueRun({ state: 'finished', result });
    expect(queue.run).toHaveBeenCalledWith({ ...result, river: null });
    expect(getLeagueRunStatus()).toEqual({ state: 'finished', queued: 'queued-1' });
  });

  it('sends nothing without a record, or for a run that was void', () => {
    reportLeagueRun({ state: 'finished', result: { ...result, run: null } });
    expect(getLeagueRunStatus()).toEqual({ state: 'void', reason: 'no-record' });
    reportLeagueRun({ state: 'void', reason: 'settings' });
    expect(getLeagueRunStatus()).toEqual({ state: 'void', reason: 'settings' });
    expect(queue.run).not.toHaveBeenCalled();
  });

  it('shows a world that is up as still waiting: it starts at once', () => {
    reportLeagueRun({ state: 'waiting' });
    reportLeagueRun({ state: 'ready' });
    expect(getLeagueRunStatus()).toEqual({ state: 'waiting' });
  });
});
