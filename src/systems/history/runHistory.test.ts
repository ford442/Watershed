import { describe, expect, it } from 'vitest';
import {
  HISTORY_MAX_MAPS,
  HISTORY_MAX_PER_MAP,
  HISTORY_VERSION,
  addHistoryEntry,
  bestByHour,
  deathsBySegment,
  emptyHistory,
  mergeHistory,
  migrateHistory,
  parseHistory,
  segmentDurations,
  timeTrend,
  type HistoryEntry,
} from './runHistory';

const entry = (over: Partial<HistoryEntry> = {}): HistoryEntry => ({
  at: 1000,
  outcome: 'finish',
  vehicle: 'runner',
  timeMs: 90_000,
  launchHour: 18,
  assists: 0,
  splits: [
    [0, 10_000],
    [1, 25_000],
    [2, 90_000],
  ],
  deaths: [],
  hazardHits: 0,
  hazardsSurvived: 2,
  ...over,
});

describe('parseHistory', () => {
  it('reads nothing as an empty, writable history', () => {
    expect(parseHistory(undefined)).toEqual({ ok: true, file: emptyHistory() });
    expect(parseHistory(null).ok).toBe(true);
  });

  it('round-trips what addHistoryEntry wrote', () => {
    const file = addHistoryEntry(emptyHistory(), 'meander', entry());
    const parsed = parseHistory(JSON.stringify(file));
    expect(parsed).toEqual({ ok: true, file });
  });

  it('treats garbage as malformed (empty)', () => {
    expect(parseHistory('{nope')).toMatchObject({ ok: false, reason: 'malformed' });
    expect(parseHistory('[]')).toMatchObject({ ok: false, reason: 'malformed' });
  });

  it('reads a newer build’s file as empty and says so, so it is never overwritten', () => {
    const parsed = parseHistory(JSON.stringify({ v: HISTORY_VERSION + 1, maps: { meander: [entry()] } }));
    expect(parsed).toMatchObject({ ok: false, reason: 'newer' });
    expect(parsed.file.maps).toEqual({});
  });

  it('drops the entries that are not ours and keeps the rest', () => {
    const parsed = migrateHistory({
      v: 1,
      maps: { meander: [entry(), { at: 'x' }, entry({ at: 2 }), { ...entry(), splits: 'no' }, null] },
    });
    expect(parsed.ok && parsed.file.maps['meander']?.map((e) => e.at)).toEqual([1000, 2]);
  });

  it('clamps an entry’s launch hour and drops a bad daily key', () => {
    const parsed = migrateHistory({ v: 1, maps: { m: [{ ...entry(), launchHour: 99, daily: 'tomorrow' }] } });
    const e = parsed.file.maps['m']![0]!;
    expect(e.launchHour).toBe(23);
    expect(e.daily).toBeUndefined();
  });
});

describe('addHistoryEntry', () => {
  it('keeps the last N runs per map, newest last', () => {
    let file = emptyHistory();
    for (let i = 0; i < HISTORY_MAX_PER_MAP + 5; i += 1) file = addHistoryEntry(file, 'meander', entry({ at: i }));
    const list = file.maps['meander']!;
    expect(list).toHaveLength(HISTORY_MAX_PER_MAP);
    expect(list[0]!.at).toBe(5);
    expect(list[list.length - 1]!.at).toBe(HISTORY_MAX_PER_MAP + 4);
  });

  it('keeps the most recently played maps when there are too many', () => {
    let file = emptyHistory();
    for (let i = 0; i < HISTORY_MAX_MAPS + 3; i += 1) file = addHistoryEntry(file, `m${i}`, entry({ at: i }));
    expect(Object.keys(file.maps)).toHaveLength(HISTORY_MAX_MAPS);
    expect(file.maps['m0']).toBeUndefined();
    expect(file.maps[`m${HISTORY_MAX_MAPS + 2}`]).toBeDefined();
  });

  it('does not mutate the file it was given', () => {
    const base = addHistoryEntry(emptyHistory(), 'meander', entry());
    addHistoryEntry(base, 'meander', entry({ at: 5 }));
    expect(base.maps['meander']).toHaveLength(1);
  });
});

describe('mergeHistory', () => {
  it('unions two devices’ runs without duplicating a run both hold', () => {
    const a = addHistoryEntry(addHistoryEntry(emptyHistory(), 'meander', entry({ at: 1 })), 'meander', entry({ at: 2 }));
    const b = addHistoryEntry(addHistoryEntry(emptyHistory(), 'meander', entry({ at: 2 })), 'glacial', entry({ at: 3 }));
    const merged = mergeHistory(a, b);
    expect(merged.maps['meander']!.map((e) => e.at)).toEqual([1, 2]);
    expect(merged.maps['glacial']).toHaveLength(1);
  });
});

describe('aggregates', () => {
  it('timeTrend lists finishes in play order and flags assisted ones', () => {
    const trend = timeTrend([
      entry({ at: 1, timeMs: 100_000 }),
      entry({ at: 2, outcome: 'dnf', timeMs: 0 }),
      entry({ at: 3, timeMs: 90_000, assists: 2 }),
    ]);
    expect(trend).toEqual([
      { at: 1, timeMs: 100_000, assisted: false },
      { at: 3, timeMs: 90_000, assisted: true },
    ]);
  });

  it('deathsBySegment sums wipeouts per segment across runs and names the worst', () => {
    const strip = deathsBySegment([
      entry({ deaths: [[2, 1]] }),
      entry({ outcome: 'dnf', timeMs: 0, splits: [], deaths: [[2, 2], [5, 1]] }),
    ]);
    expect(strip.counts).toEqual([0, 0, 3, 0, 0, 1]);
    expect(strip).toMatchObject({ total: 4, worst: 2, worstCount: 3 });
  });

  it('deathsBySegment on a run with no deaths has no worst segment', () => {
    expect(deathsBySegment([entry()])).toMatchObject({ total: 0, worst: -1, counts: [0, 0, 0] });
    expect(deathsBySegment([])).toMatchObject({ counts: [], worst: -1 });
  });

  it('segmentDurations turns cumulative splits into segment times', () => {
    expect(segmentDurations(entry().splits)).toEqual([
      { index: 0, ms: 10_000 },
      { index: 1, ms: 15_000 },
      { index: 2, ms: 65_000 },
    ]);
  });

  it('bestByHour reports the best time and fastest segment per hour, unassisted only', () => {
    const rows = bestByHour([
      entry({ launchHour: 6, timeMs: 95_000 }),
      entry({ launchHour: 6, timeMs: 88_000, splits: [[0, 8_000], [1, 88_000]] }),
      entry({ launchHour: 14, timeMs: 70_000, assists: 1 }),
      entry({ launchHour: 18, outcome: 'dnf', timeMs: 0, splits: [] }),
    ]);
    expect(rows).toEqual([{ hour: 6, runs: 2, bestTimeMs: 88_000, bestSegment: { index: 0, ms: 8_000 } }]);
  });
});
