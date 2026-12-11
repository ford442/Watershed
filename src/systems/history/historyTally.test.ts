import { beforeEach, describe, expect, it, vi } from 'vitest';
import { freshRun } from '../../sim/core/runScope';
import { gameEvents } from '../events/GameEvents';
import { useGameStore } from '../GameState';
import { resetStoreForTests } from '../persistence/store';
import { resetPersistenceForTests } from '../persistence/PersistenceSystem';
import { initRunSession } from '../journey/runSession';
import { flushPendingHistory, initHistoryTally, queueFinishHistory } from './historyTally';
import { getHistory, resetHistoryStoreForTests } from './historyStore';

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  localStorage.clear();
  resetStoreForTests();
  resetPersistenceForTests();
  resetHistoryStoreForTests();
  freshRun();
  initHistoryTally();
  initRunSession({ mapId: 'meander', launchHour: 14 });
});

const die = (segment: number) => {
  useGameStore.setState({ currentSegmentIndex: segment });
  useGameStore.setState({ isWipeout: true });
  useGameStore.setState({ isWipeout: false });
};

describe('history tally', () => {
  it('a finish carries the wipeouts and hazards of the run, once', async () => {
    die(3);
    die(3);
    die(5);
    gameEvents.emit('hazard-phase', { hazardId: 'a', phase: 'active' } as never);
    gameEvents.emit('hazard-phase', { hazardId: 'b', phase: 'active' } as never);
    gameEvents.emit('hazard-hit', { hazardId: 'b' } as never);
    queueFinishHistory('meander', 91_234, [{ segmentIndex: 0, tMs: 9_000, speed: 10 }]);
    await settle();
    await settle();
    const [e] = getHistory().maps['meander'] ?? [];
    expect(e).toMatchObject({
      outcome: 'finish', timeMs: 91_234, launchHour: 14, deaths: [[3, 2], [5, 1]],
      hazardHits: 1, hazardsSurvived: 1, splits: [[0, 9_000]],
    });
    // The tally went with it: the next finish starts clean.
    queueFinishHistory('meander', 80_000, []);
    await settle();
    await settle();
    expect(getHistory().maps['meander']![1]!.deaths).toEqual([]);
  });

  it('a run that ends without a finish is saved as a DNF when the next run starts', async () => {
    die(4);
    initRunSession({ mapId: 'meander', launchHour: 14 }); // a new run
    gameEvents.emit('watershed-run-reset', {});
    await settle();
    await settle();
    expect(getHistory().maps['meander']).toMatchObject([{ outcome: 'dnf', timeMs: 0, deaths: [[4, 1]] }]);
  });

  it('a run with nothing in it leaves no entry', async () => {
    flushPendingHistory();
    await settle();
    expect(getHistory().maps).toEqual({});
  });

  it('a respawn inside the same run does not end it', async () => {
    die(2);
    gameEvents.emit('watershed-run-reset', {}); // what a respawn emits
    await settle();
    await settle();
    expect(getHistory().maps).toEqual({});
    queueFinishHistory('meander', 70_000, []);
    await settle();
    await settle();
    expect(getHistory().maps['meander']![0]!.deaths).toEqual([[2, 1]]);
  });

  it('records nothing for a replay', async () => {
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, search: '?replay=x' } as Location);
    die(1);
    queueFinishHistory('meander', 70_000, []);
    await settle();
    expect(getHistory().maps).toEqual({});
    vi.restoreAllMocks();
  });
});
