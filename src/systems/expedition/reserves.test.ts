import { describe, expect, it } from 'vitest';
import { RESERVES } from './expeditionTables';
import { launchReserves, payForWipeout, reachAllowance, reservesEnd, restAtPool, spendReserves, takeCache } from './reserves';

const spend = (r: ReturnType<typeof launchReserves>, seconds: number, coreTemp: number) => {
  for (let i = 0; i < seconds * 60; i += 1) spendReserves(r, 1 / 60, coreTemp, 'runner');
};

describe('reserves (#684 B)', () => {
  it('the clock always runs; warmth only goes in the cold', () => {
    const r = launchReserves(100, 'runner');
    spend(r, 20, 1);
    expect(r.time).toBeCloseTo(100 + RESERVES.time.spare.runner - 20, 6);
    expect(r.warmth).toBe(1);
    spend(r, 20, 0);
    expect(r.warmth).toBeCloseTo(1 - 20 * RESERVES.warmth.drain.runner, 6);
  });

  it('a pool gives warmth back and the next reach its time, and what was left over carries', () => {
    const r = { ...launchReserves(100, 'runner'), warmth: 0.4, time: 12 };
    restAtPool(r, 90);
    expect(r.time).toBe(102);
    expect(r.warmth).toBeCloseTo(0.4 + RESERVES.warmth.pool, 6);
    restAtPool({ ...r, warmth: 0.99 }, 90);
    expect(r.warmth).toBeLessThanOrEqual(1);
  });

  it('a wipeout costs warmth and time, unless a cache carried pays for it', () => {
    const r = launchReserves(100, 'runner');
    takeCache(r);
    const before = { ...r };
    expect(payForWipeout(r)).toBe('cache');
    expect(r).toEqual({ ...before, caches: 0, wipeouts: 1 });
    expect(payForWipeout(r)).toBe('reserves');
    expect(r.warmth).toBeCloseTo(before.warmth - RESERVES.warmth.wipeout, 6);
    expect(r.time).toBeCloseTo(before.time - RESERVES.time.wipeout, 6);
  });

  it('either running out ends the run, warmth named first', () => {
    expect(reservesEnd(launchReserves(1, 'runner'))).toBeNull();
    expect(reservesEnd({ ...launchReserves(1, 'runner'), time: 0 })).toBe('time');
    expect(reservesEnd({ ...launchReserves(1, 'runner'), warmth: 0 })).toBe('warmth');
    expect(reservesEnd({ ...launchReserves(1, 'runner'), warmth: 0, time: 0 })).toBe('warmth');
  });

  it('a slower boat launches with more seconds in hand: the same stretch of river, not the same clock', () => {
    const { runner, raft, kayak } = RESERVES.time.spare;
    expect(launchReserves(100, 'raft').time).toBe(100 + raft);
    expect(raft).toBeGreaterThan(kayak);
    expect(kayak).toBeGreaterThan(runner);
  });

  it('a harder reach is given less time for its length, and a raft more than a runner', () => {
    expect(reachAllowance(1000, 1, 'runner')).toBeLessThan(reachAllowance(1000, 0, 'runner'));
    expect(reachAllowance(1000, 0.5, 'raft')).toBeGreaterThan(reachAllowance(1000, 0.5, 'runner'));
  });
});
