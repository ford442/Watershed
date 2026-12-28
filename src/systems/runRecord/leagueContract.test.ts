import { describe, expect, it } from 'vitest';
import {
  dailyBoardClosesAt,
  isoWeekKey,
  isUtcDate,
  leagueBoardKey,
  leagueLabel,
  leagueName,
  parseLeagueBoardKey,
  type LeagueBoard,
} from './leagueContract';

describe('board keys', () => {
  it.each<[string, LeagueBoard]>([
    ['daily_2026-12-28_runner_a0_h07', { kind: 'daily', date: '2026-12-28', vehicle: 'runner', assists: 0, launchHour: 7 }],
    ['river_1a2b3c4d_2026-W53_kayak_a1f_h18', { kind: 'river', river: '1a2b3c4d', week: '2026-W53', vehicle: 'kayak', assists: 31, launchHour: 18 }],
  ])('%s reads back', (key, board) => {
    expect(leagueBoardKey(board)).toBe(key);
    expect(parseLeagueBoardKey(key)).toEqual(board);
  });

  it.each(['', 'daily_2026-02-30_runner_a0_h07', 'daily_2026-12-28_runner_a0_h24', 'river_1a2b3c4d_runner_a0_h07', 'daily_2026-12-28_runner_a0_h07 '])(
    '%j is not one',
    (key) => expect(parseLeagueBoardKey(key)).toBeNull(),
  );
});

describe('dates', () => {
  it('knows the ISO week, across a year end', () => {
    const week = (iso: string) => isoWeekKey(Date.parse(iso));
    expect(week('2026-12-27T23:59:59Z')).toBe('2026-W52');
    expect(week('2026-12-28T00:00:00Z')).toBe('2026-W53');
    expect(week('2027-01-03T23:59:59Z')).toBe('2026-W53');
    expect(week('2027-01-04T00:00:00Z')).toBe('2027-W01');
    expect(week('2024-12-30T12:00:00Z')).toBe('2025-W01');
  });

  it('knows a date, and when its board closes', () => {
    expect(isUtcDate('2028-02-29')).toBe(true);
    expect(isUtcDate('2026-02-29')).toBe(false);
    expect(new Date(dailyBoardClosesAt('2026-12-28')).toISOString()).toBe('2026-12-31T00:00:00.000Z');
  });
});

describe('names', () => {
  it('keeps letters of any script and drops what could disguise them', () => {
    expect(leagueName('  Zoë   Нина ')).toBe('Zoë Нина');
    expect(leagueName('Ann\u202Eeel\u200b')).toBe('Anneel');
    expect(leagueName('<b>Bo</b>')).toBe('bBob');
    expect(leagueName('Ｗｉｄｅ')).toBe('Wide');
    expect(leagueName(`a${'\u0301'.repeat(9)}bc`)).toBe('á\u0301\u0301\u0301bc');
  });

  it('wants two characters, one of them a letter or digit, and stops at twenty', () => {
    expect(leagueName('x')).toBeNull();
    expect(leagueName('--')).toBeNull();
    expect(leagueName('🙂🙂')).toBeNull();
    expect(leagueName('a'.repeat(30))).toHaveLength(20);
    expect(leagueLabel('', 10)).toBe('');
  });
});
