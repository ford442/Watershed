import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STORE_KEYS, resetStoreForTests, storeGet, storeSet } from '../persistence/store';
import { markMapCompleted, resetPersistenceForTests } from '../persistence/PersistenceSystem';
import { freshRun } from '../../sim/core/runScope';
import { gameEvents } from '../events/GameEvents';
import { STONE_RULES } from './stones';
import { buyUnlock, equipCosmetic, getLedger, resetJourneyStoreForTests, subscribeLedger } from './journeyStore';
import { getEquippedCosmetic, hasUnlock, resetCosmeticsForTests } from './cosmeticsRuntime';
import { awardRun, getRunAward } from './awardRun';
import { currentStoneRunSeq, initStoneTallyListener, queueFinishStones } from './finishStones';
import { setActiveUserRiver, createUserRiver } from '../map/userRiverSession';
import { createBlankRiver } from '../../workshop/workshopTemplates';

const capture = (over: Partial<Parameters<typeof awardRun>[0]> = {}) => ({
  map: 'meander',
  seq: 0,
  splits: Array.from({ length: 10 }, (_, i) => ({ segmentIndex: i, tSec: i * 5 })),
  previousSplits: null,
  hazardsSurvived: 0,
  assistBits: 0,
  dailyKey: null,
  ...over,
});

beforeEach(() => {
  localStorage.clear();
  resetStoreForTests();
  resetPersistenceForTests();
  resetJourneyStoreForTests();
  resetCosmeticsForTests();
  freshRun();
});

describe('journey store', () => {
  it('migrates the save on first read and saves the ledger under its key', () => {
    markMapCompleted('meander');
    markMapCompleted('glacial');
    resetPersistenceForTests(); // flushes the save through the store
    const ledger = getLedger();
    expect(ledger.balance).toBe(2 * (STONE_RULES.finish + STONE_RULES.firstFinish));
    expect(JSON.parse(storeGet(STORE_KEYS.journey) ?? '{}').balance).toBe(ledger.balance);
  });

  it('banks a finish once per map for the first-finish bonus, and the results screen finds it by run', () => {
    const first = awardRun(capture({ seq: 3 }));
    const second = awardRun(capture({ seq: 4 }));
    expect(first.award.lines.some((l) => l.reason === 'firstFinish')).toBe(true);
    expect(second.award.lines.some((l) => l.reason === 'firstFinish')).toBe(false);
    expect(getLedger().balance).toBe(first.award.total + second.award.total);
    expect(getRunAward(4)).toEqual(second);
    expect(getRunAward(3)).toBeNull();
  });

  it('pays the daily streak on the day’s first finish only', () => {
    const a = awardRun(capture({ dailyKey: '2026-12-09' }));
    const b = awardRun(capture({ dailyKey: '2026-12-10' }));
    const c = awardRun(capture({ dailyKey: '2026-12-10' }));
    const streak = (x: typeof a) => x.award.lines.find((l) => l.reason === 'dailyStreak')?.stones ?? 0;
    expect([streak(a), streak(b), streak(c)]).toEqual([1, 2, 0]);
    expect(getLedger().daily).toEqual({ lastDate: '2026-12-10', streak: 2 });
  });

  it('buys and equips through the ledger; the scene reader follows without a reload', () => {
    storeSet(STORE_KEYS.journey, JSON.stringify({ ...getLedger(), balance: 50 }));
    resetJourneyStoreForTests();
    const heard = vi.fn();
    subscribeLedger(heard);
    expect(buyUnlock('sky.aurora')).toBeNull();
    expect(heard).toHaveBeenCalled();
    expect(getEquippedCosmetic('sky')).toBe('sky.aurora');
    expect(hasUnlock('sky.aurora')).toBe(true);
    expect(buyUnlock('raftSkin.glacier')).toBe('short');
    equipCosmetic('sky.natural');
    expect(getEquippedCosmetic('sky')).toBe('sky.natural');
  });
});

describe('finish capture', () => {
  it('tallies hazards that went active and missed, and pays each once across a journey', async () => {
    initStoneTallyListener();
    gameEvents.emit('watershed-run-reset', {});
    const seq = currentStoneRunSeq();
    const phase = (hazardId: string) =>
      gameEvents.emit('hazard-phase', { hazardId, kind: 'logJam', segmentIndex: 3, phase: 'active', anchor: null });
    phase('a');
    phase('b');
    gameEvents.emit('hazard-hit', { hazardId: 'b', kind: 'logJam', segmentIndex: 3, wetness: 0, chill: 0 });
    const splits = Array.from({ length: 6 }, (_, i) => ({ segmentIndex: i, tMs: i * 1000, speed: 1 }));
    queueFinishStones('glacial', splits);
    await vi.waitFor(() => expect(getRunAward(seq)).not.toBeNull());
    const first = getRunAward(seq)!;
    expect(first.award.lines.find((l) => l.reason === 'hazards')?.count).toBe(1);
    expect(first.award.lines.find((l) => l.reason === 'distance')?.count).toBe(6);
    // The journey's next map: only its own splits and hazards.
    phase('c');
    queueFinishStones('lumber', [...splits, ...splits.map((s) => ({ ...s, segmentIndex: s.segmentIndex + 20 }))]);
    await vi.waitFor(() => expect(getRunAward(seq)?.map).toBe('lumber'));
    const second = getRunAward(seq)!;
    expect(second.award.lines.find((l) => l.reason === 'hazards')?.count).toBe(1);
    expect(second.award.lines.find((l) => l.reason === 'distance')?.count).toBe(6);
  });

  it('banks nothing for a player river', async () => {
    setActiveUserRiver(createUserRiver('mine', createBlankRiver()));
    queueFinishStones('meander', [{ segmentIndex: 0, tMs: 0, speed: 0 }]);
    await new Promise((r) => setTimeout(r, 20));
    expect(storeGet(STORE_KEYS.journey)).toBeNull();
    setActiveUserRiver(null);
  });
});
