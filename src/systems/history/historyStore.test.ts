import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { STORE_KEYS, bootStore, flushStore, resetStoreForTests, storeGet, storeSet } from '../persistence/store';
import { HISTORY_VERSION, emptyHistory, type HistoryEntry } from './runHistory';
import { clearHistory, getHistory, recordHistoryEntry, replaceHistory, resetHistoryStoreForTests, subscribeHistory } from './historyStore';

const realIndexedDB = globalThis.indexedDB;
const entry = (over: Partial<HistoryEntry> = {}): HistoryEntry => ({
  at: 1, outcome: 'finish', vehicle: 'runner', timeMs: 80_000, launchHour: 6, assists: 0,
  splits: [[0, 80_000]], deaths: [], hazardHits: 0, hazardsSurvived: 0, ...over,
});

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  window.localStorage.clear();
  resetStoreForTests();
  resetHistoryStoreForTests();
});
afterEach(() => {
  globalThis.indexedDB = realIndexedDB;
  window.localStorage.clear();
  resetStoreForTests();
  resetHistoryStoreForTests();
});

describe('history store', () => {
  it('saves under its key and survives a reload', async () => {
    await bootStore();
    expect(recordHistoryEntry('meander', entry())).toBe(true);
    await flushStore();

    resetStoreForTests();
    resetHistoryStoreForTests();
    await bootStore();
    expect(getHistory().maps['meander']).toEqual([entry()]);
  });

  it('tells subscribers when a run lands', async () => {
    await bootStore();
    let calls = 0;
    const off = subscribeHistory(() => { calls += 1; });
    recordHistoryEntry('meander', entry());
    off();
    recordHistoryEntry('meander', entry({ at: 2 }));
    expect(calls).toBe(1);
  });

  it('never overwrites a file a newer build wrote', async () => {
    await bootStore();
    const newer = JSON.stringify({ v: HISTORY_VERSION + 1, maps: { meander: [entry()] } });
    storeSet(STORE_KEYS.history, newer);
    expect(getHistory()).toEqual(emptyHistory());
    expect(recordHistoryEntry('meander', entry())).toBe(false);
    expect(storeGet(STORE_KEYS.history)).toBe(newer);
    // …until a confirmed import replaces it on purpose.
    replaceHistory({ v: HISTORY_VERSION, maps: { meander: [entry({ at: 9 })] } });
    expect(recordHistoryEntry('meander', entry({ at: 10 }))).toBe(true);
  });

  it('clears', async () => {
    await bootStore();
    recordHistoryEntry('meander', entry());
    clearHistory();
    expect(getHistory().maps).toEqual({});
  });
});

describe('history across the store’s previous version', () => {
  it('a device already on IndexedDB (marker, no history key) starts empty and then records', async () => {
    // The previous build's store: migrated, holding a save but no history.
    await bootStore();
    storeSet(STORE_KEYS.save, '{"version":1}');
    await flushStore();
    resetStoreForTests();
    resetHistoryStoreForTests();
    const report = await bootStore();
    expect(report.mode).toBe('indexeddb');
    expect(report.migrated).toEqual([]); // nothing left to move: the first boot already did
    expect(getHistory()).toEqual(emptyHistory());
    recordHistoryEntry('meander', entry());
    await flushStore();
    expect(storeGet(STORE_KEYS.save)).toBe('{"version":1}');
    expect(JSON.parse(storeGet(STORE_KEYS.history) ?? '{}').v).toBe(HISTORY_VERSION);
  });

  it('a pre-IndexedDB device (history only in localStorage) migrates it in the first boot', async () => {
    const file = { v: HISTORY_VERSION, maps: { meander: [entry()] } };
    window.localStorage.setItem(STORE_KEYS.history, JSON.stringify(file));
    const report = await bootStore();
    expect(report.migrated).toContain(STORE_KEYS.history);
    window.localStorage.clear();
    expect(getHistory().maps['meander']).toEqual([entry()]);
  });
});
