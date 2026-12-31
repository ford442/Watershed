import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { createStore, entries, get, set } from 'idb-keyval';
import {
  STORE_DB_NAME,
  STORE_KEYS,
  STORE_MIGRATION_MARKER,
  STORE_OBJECT_STORE,
  bootStore,
  flushStore,
  holdStoreWrites,
  isStoreKey,
  resetStoreForTests,
  storeBootReport,
  storeGet,
  storeRemove,
  storeSet,
} from './store';

/** What IndexedDB holds right now (a fresh handle, so nothing is served from the store's snapshot). */
async function idbRows(): Promise<Map<string, unknown>> {
  return new Map(await entries<string, unknown>(createStore(STORE_DB_NAME, STORE_OBJECT_STORE)));
}

const realIndexedDB = globalThis.indexedDB;

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  window.localStorage.clear();
  resetStoreForTests();
});

afterEach(() => {
  globalThis.indexedDB = realIndexedDB;
  window.localStorage.clear();
  resetStoreForTests();
  vi.restoreAllMocks();
});

describe('the key registry', () => {
  it('names every key the game kept in localStorage before IndexedDB (#597 E.1)', () => {
    // The keys in use when the store landed. A new key joins STORE_KEYS (and migrates by
    // itself); removing one from this list strands that data on every device that has it.
    expect(new Set(Object.values(STORE_KEYS))).toEqual(
      new Set([
        'watershed_save_v1',
        'watershed_highscore',
        'watershed-settings',
        'watershed.userLevels',
        'watershed.renderer.preference',
        'watershed:safe-graphics-ack',
        'watershed.debug.stages',
        // River Stones and unlocks (#611); seeded from the save's completed maps on its first read.
        'watershed.journey',
        // The last runs per map for the History screen (#578); versioned `v`, empty until the first run.
        'watershed.history',
      ]),
    );
    expect(isStoreKey('watershed-settings')).toBe(true);
    expect(isStoreKey('something-else')).toBe(false);
  });
});

describe('before boot (tests, the Node harness): localStorage passthrough', () => {
  it('reads and writes localStorage directly', () => {
    window.localStorage.setItem(STORE_KEYS.settings, 'a');
    expect(storeGet(STORE_KEYS.settings)).toBe('a');
    storeSet(STORE_KEYS.settings, 'b');
    expect(window.localStorage.getItem(STORE_KEYS.settings)).toBe('b');
    storeRemove(STORE_KEYS.settings);
    expect(window.localStorage.getItem(STORE_KEYS.settings)).toBeNull();
  });

  it('keeps a write localStorage refuses in memory, and never throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    expect(() => storeSet(STORE_KEYS.save, '{}')).not.toThrow();
    expect(storeGet(STORE_KEYS.save)).toBe('{}');
    storeRemove(STORE_KEYS.save);
    expect(storeGet(STORE_KEYS.save)).toBeNull();
  });
});

describe('bootStore — IndexedDB', () => {
  it('migrates every key out of localStorage once, in one transaction with the marker', async () => {
    const legacy = Object.values(STORE_KEYS).map((key, i) => [key, `value-${i}`] as const);
    for (const [key, value] of legacy) window.localStorage.setItem(key, value);
    window.localStorage.setItem('unrelated', 'x');

    const report = await bootStore();
    expect(report.mode).toBe('indexeddb');
    expect(new Set(report.migrated)).toEqual(new Set(Object.values(STORE_KEYS)));
    for (const [key, value] of legacy) expect(storeGet(key)).toBe(value);

    const rows = await idbRows();
    for (const [key, value] of legacy) expect(rows.get(key)).toBe(value);
    expect(rows.get(STORE_MIGRATION_MARKER)).toMatchObject({ version: 1 });
    expect(rows.has('unrelated')).toBe(false);
    // The localStorage copies stay for a rollback to an older build.
    expect(window.localStorage.getItem(STORE_KEYS.save)).toBe(legacy[0][1]);
  });

  it('never migrates again: IndexedDB wins over a later localStorage value', async () => {
    window.localStorage.setItem(STORE_KEYS.settings, 'first');
    await bootStore();
    window.localStorage.setItem(STORE_KEYS.settings, 'written-by-an-older-build');
    window.localStorage.setItem(STORE_KEYS.debugStages, 'new-key-in-localStorage');

    resetStoreForTests();
    const report = await bootStore();
    expect(report.migrated).toEqual([]);
    expect(storeGet(STORE_KEYS.settings)).toBe('first');
    expect(storeGet(STORE_KEYS.debugStages)).toBeNull();
  });

  it('keeps a value IndexedDB already holds over the localStorage copy', async () => {
    await set(STORE_KEYS.save, 'from-idb', createStore(STORE_DB_NAME, STORE_OBJECT_STORE));
    window.localStorage.setItem(STORE_KEYS.save, 'from-localStorage');
    window.localStorage.setItem(STORE_KEYS.settings, 'only-in-localStorage');

    const report = await bootStore();
    expect(report.migrated).toEqual([STORE_KEYS.settings]);
    expect(storeGet(STORE_KEYS.save)).toBe('from-idb');
    expect(storeGet(STORE_KEYS.settings)).toBe('only-in-localStorage');
  });

  it('serves reads from the snapshot and writes to IndexedDB, not localStorage', async () => {
    await bootStore();
    storeSet(STORE_KEYS.save, 'v1');
    storeSet(STORE_KEYS.save, 'v2'); // coalesced with the first: one batch, last write wins
    storeSet(STORE_KEYS.userLevels, '[]');
    expect(storeGet(STORE_KEYS.save)).toBe('v2');
    await flushStore();

    const store = createStore(STORE_DB_NAME, STORE_OBJECT_STORE);
    expect(await get(STORE_KEYS.save, store)).toBe('v2');
    expect(await get(STORE_KEYS.userLevels, store)).toBe('[]');
    expect(window.localStorage.getItem(STORE_KEYS.save)).toBeNull();

    storeRemove(STORE_KEYS.save);
    expect(storeGet(STORE_KEYS.save)).toBeNull();
    await flushStore();
    expect(await get(STORE_KEYS.save, store)).toBeUndefined();
  });

  it('a value far past localStorage’s ~5 MB quota saves (the reason for IndexedDB)', async () => {
    await bootStore();
    const big = 'g'.repeat(6 * 1024 * 1024);
    storeSet(STORE_KEYS.userLevels, big);
    await flushStore();
    resetStoreForTests();
    await bootStore();
    expect(storeGet(STORE_KEYS.userLevels)?.length).toBe(big.length);
  });

  it('writes made between two batches land in order', async () => {
    await bootStore();
    storeSet(STORE_KEYS.save, 'a');
    await Promise.resolve();
    storeSet(STORE_KEYS.save, 'b');
    await Promise.resolve();
    storeRemove(STORE_KEYS.save);
    await Promise.resolve();
    storeSet(STORE_KEYS.save, 'c');
    await flushStore();
    resetStoreForTests();
    await bootStore();
    expect(storeGet(STORE_KEYS.save)).toBe('c');
  });
});

describe('holdStoreWrites (the benchmark page, #683)', () => {
  it('IndexedDB: held writes are read back here and never reach the device', async () => {
    await set(STORE_KEYS.settings, 'mine', createStore(STORE_DB_NAME, STORE_OBJECT_STORE));
    await bootStore();
    holdStoreWrites(true);
    storeSet(STORE_KEYS.settings, 'benchmark');
    storeSet(STORE_KEYS.save, 'its run');
    await flushStore();
    expect(storeGet(STORE_KEYS.settings)).toBe('benchmark');
    expect((await idbRows()).get(STORE_KEYS.settings)).toBe('mine');
    // Released: the next write saves, and brings none of the held ones with it.
    holdStoreWrites(false);
    storeSet(STORE_KEYS.settings, 'accepted');
    await flushStore();
    const rows = await idbRows();
    expect(rows.get(STORE_KEYS.settings)).toBe('accepted');
    expect(rows.has(STORE_KEYS.save)).toBe(false);
  });

  it('localStorage: the same, removals included', () => {
    window.localStorage.setItem(STORE_KEYS.settings, 'mine');
    holdStoreWrites(true);
    storeRemove(STORE_KEYS.settings);
    expect(storeGet(STORE_KEYS.settings)).toBeNull();
    expect(window.localStorage.getItem(STORE_KEYS.settings)).toBe('mine');
  });
});

describe('bootStore — fallbacks', () => {
  it('no IndexedDB: localStorage, as before', async () => {
    window.localStorage.setItem(STORE_KEYS.save, 'ls');
    const report = await bootStore({ indexedDB: false });
    expect(report).toEqual({ mode: 'localStorage', migrated: [], fallbackReason: 'unavailable' });
    expect(storeGet(STORE_KEYS.save)).toBe('ls');
    storeSet(STORE_KEYS.save, 'ls2');
    expect(window.localStorage.getItem(STORE_KEYS.save)).toBe('ls2');
  });

  it('neither IndexedDB nor localStorage: memory for the session', async () => {
    const report = await bootStore({ indexedDB: false, localStorage: null });
    expect(report.mode).toBe('memory');
    storeSet(STORE_KEYS.save, 'm');
    expect(storeGet(STORE_KEYS.save)).toBe('m');
    expect(window.localStorage.getItem(STORE_KEYS.save)).toBeNull();
  });

  it('an open that throws boots on localStorage', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(globalThis.indexedDB, 'open').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    window.localStorage.setItem(STORE_KEYS.save, 'ls');
    const report = await bootStore();
    expect(report.fallbackReason).toBe('open-failed');
    expect(storeGet(STORE_KEYS.save)).toBe('ls');
  });

  it('an open that never answers times out, and never marks the namespace migrated afterwards', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const factory = globalThis.indexedDB;
    let release: (() => void) | null = null;
    const realOpen = factory.open.bind(factory);
    vi.spyOn(factory, 'open').mockImplementation((name: string, version?: number) => {
      // A request that answers only when released (after the timeout): the real open
      // starts then, and its events are forwarded to the handlers idb-keyval set here.
      const fake = {} as IDBOpenDBRequest;
      release = () => {
        const request = realOpen(name, version);
        Object.defineProperty(fake, 'result', { get: () => request.result });
        request.onupgradeneeded = (e) => fake.onupgradeneeded?.call(request, e as IDBVersionChangeEvent);
        request.onsuccess = (e) => fake.onsuccess?.call(request, e);
        request.onerror = (e) => fake.onerror?.call(request, e);
      };
      return fake;
    });
    window.localStorage.setItem(STORE_KEYS.save, 'ls');

    const report = await bootStore({ timeoutMs: 20 });
    expect(report.fallbackReason).toBe('timeout');
    expect(storeGet(STORE_KEYS.save)).toBe('ls');
    storeSet(STORE_KEYS.save, 'written-this-session');

    // The open answers late: the abandoned boot must not mark the namespace.
    vi.mocked(factory.open).mockRestore();
    release!();
    await new Promise((r) => setTimeout(r, 30));
    const rows = await idbRows();
    expect(rows.has(STORE_MIGRATION_MARKER)).toBe(false);

    // So the next visit migrates this session's write.
    resetStoreForTests();
    const next = await bootStore();
    expect(next.mode).toBe('indexeddb');
    expect(storeGet(STORE_KEYS.save)).toBe('written-this-session');
    expect(storeBootReport()?.migrated).toContain(STORE_KEYS.save);
  });
});
