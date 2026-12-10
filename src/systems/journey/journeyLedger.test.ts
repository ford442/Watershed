import {
  JOURNEY_HISTORY_LIMIT,
  applyAward,
  createLedger,
  equip,
  loadLedger,
  migrateFromSave,
  nextDailyStreak,
  parseLedger,
  previousDateKey,
  purchase,
} from './journeyLedger';
import { STONE_RULES, stonesForRun } from './stones';
import { DEFAULT_EQUIPPED, FREE_UNLOCKS, UNLOCKS, unlockDef } from './unlocks';

const award = (total: number) => ({ total, lines: [{ reason: 'finish' as const, count: 1, stones: total }] });

describe('journey ledger', () => {
  it('starts with the free cosmetics owned and equipped', () => {
    const l = createLedger();
    expect(l.balance).toBe(0);
    expect(l.unlocked).toEqual(FREE_UNLOCKS);
    expect(l.equipped).toEqual(DEFAULT_EQUIPPED);
  });

  it('migrates a save: each completed map banked as finish + first finish', () => {
    const l = migrateFromSave(['meander', 'glacial', 'meander'], '2026-12-10');
    const perMap = STONE_RULES.finish + STONE_RULES.firstFinish;
    expect(l.balance).toBe(2 * perMap);
    expect(l.lifetime).toBe(2 * perMap);
    expect(l.finishedMaps).toEqual(['meander', 'glacial']);
    expect(l.history[0]).toMatchObject({ map: 'carriedOver', total: 2 * perMap });
    expect(migrateFromSave([], '2026-12-10')).toEqual(createLedger());
  });

  it('loads a stored ledger, and rebuilds one that does not parse from the save', () => {
    const stored = { ...createLedger(), balance: 7 };
    expect(loadLedger(JSON.stringify(stored), ['meander'], '2026-12-10')).toEqual({ ledger: stored, migrated: false });
    for (const bad of ['{not json', JSON.stringify({ version: 99 }), JSON.stringify([1, 2])]) {
      const out = loadLedger(bad, ['meander'], '2026-12-10');
      expect(out.migrated).toBe(true);
      expect(out.ledger.finishedMaps).toEqual(['meander']);
    }
    expect(loadLedger(null, [], '2026-12-10').migrated).toBe(true);
  });

  it('parses defensively: unknown unlocks dropped, an unowned or wrong-slot equip falls back', () => {
    const parsed = parseLedger({
      version: 1,
      balance: -4,
      lifetime: 3.7,
      unlocked: ['raftSkin.birch', 'bogus', 42],
      equipped: { raftSkin: 'raftSkin.birch', paddle: 'paddle.carbon', sky: 'raftSkin.birch' },
      finishedMaps: ['meander', 'meander', 3],
      daily: { lastDate: 'yesterday', streak: 4 },
      history: Array.from({ length: 30 }, () => ({ map: 'meander', date: '2026-12-01', total: 3, lines: [] })),
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.balance).toBe(0);
    expect(parsed!.lifetime).toBe(3);
    expect(parsed!.unlocked).toContain('raftSkin.birch');
    expect(parsed!.unlocked).not.toContain('bogus');
    expect(parsed!.equipped).toEqual({ raftSkin: 'raftSkin.birch', paddle: 'paddle.none', sky: 'sky.natural' });
    expect(parsed!.finishedMaps).toEqual(['meander']);
    expect(parsed!.daily).toEqual({ lastDate: null, streak: 0 });
    expect(parsed!.history).toHaveLength(JOURNEY_HISTORY_LIMIT);
  });

  it('banks an award: balance, lifetime, finished maps, history', () => {
    let l = createLedger();
    l = applyAward(l, award(10), { map: 'meander', date: '2026-12-10', finished: true });
    l = applyAward(l, award(0), { map: 'glacial', date: '2026-12-10', finished: true });
    expect(l.balance).toBe(10);
    expect(l.lifetime).toBe(10);
    expect(l.finishedMaps).toEqual(['meander', 'glacial']);
    expect(l.history).toHaveLength(1);
  });

  it('counts the daily streak by consecutive UTC days, once per day', () => {
    expect(previousDateKey('2026-03-01')).toBe('2026-02-28');
    expect(nextDailyStreak({ lastDate: null, streak: 0 }, '2026-12-10')).toEqual({ streak: 1, firstToday: true });
    expect(nextDailyStreak({ lastDate: '2026-12-09', streak: 3 }, '2026-12-10')).toEqual({ streak: 4, firstToday: true });
    expect(nextDailyStreak({ lastDate: '2026-12-10', streak: 4 }, '2026-12-10')).toEqual({ streak: 4, firstToday: false });
    expect(nextDailyStreak({ lastDate: '2026-12-07', streak: 9 }, '2026-12-10')).toEqual({ streak: 1, firstToday: true });
    let l = createLedger();
    l = applyAward(l, award(1), { map: 'meander', date: '2026-12-09', finished: true, daily: true });
    l = applyAward(l, award(1), { map: 'hydro', date: '2026-12-10', finished: true, daily: true });
    expect(l.daily).toEqual({ lastDate: '2026-12-10', streak: 2 });
  });

  it('buys with stones, equips what it buys, and refuses what it cannot', () => {
    let l = { ...createLedger(), balance: 25 };
    expect(purchase(l, 'sky.aurora')).toBe('short');
    expect(purchase(l, 'raftSkin.classic')).toBe('owned');
    const bought = purchase(l, 'raftSkin.birch');
    if (typeof bought === 'string') throw new Error(bought);
    l = bought;
    expect(l.balance).toBe(25 - unlockDef('raftSkin.birch').cost);
    expect(l.equipped.raftSkin).toBe('raftSkin.birch');
    const access = purchase({ ...l, balance: 100 }, 'access.raftEverywhere');
    if (typeof access === 'string') throw new Error(access);
    expect(access.unlocked).toContain('access.raftEverywhere');
    expect(access.equipped).toEqual(l.equipped);
    // Equip back to the free default; an unowned one is a no-op.
    expect(equip(l, 'raftSkin.classic').equipped.raftSkin).toBe('raftSkin.classic');
    expect(equip(l, 'raftSkin.glacier')).toBe(l);
  });

  it('a full campaign earns enough for its first unlocks but not the catalog', () => {
    // Each map finished once, unassisted: the stones a first campaign pays at least.
    let l = createLedger();
    const maps: Array<[string, number, number]> = [['glacial', 18, 1], ['lumber', 41, 1], ['meander', 39, 1], ['hydro', 16, 0], ['delta', 22, 0]];
    for (const [map, segments, survived] of maps) {
      const a = stonesForRun(
        { map, finished: true, splits: Array.from({ length: segments }, (_, i) => ({ segmentIndex: i, tSec: i })), hazards: { survived }, assistBits: 0 },
        { firstFinish: true },
      );
      l = applyAward(l, a, { map, date: '2026-12-10', finished: true });
    }
    const cheapest = Math.min(...UNLOCKS.filter((u) => u.cost > 0).map((u) => u.cost));
    const catalog = UNLOCKS.reduce((n, u) => n + u.cost, 0);
    expect(l.balance).toBeGreaterThanOrEqual(cheapest * 3);
    expect(l.balance).toBeLessThan(catalog / 2);
  });
});
