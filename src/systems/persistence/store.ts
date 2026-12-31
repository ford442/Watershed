/**
 * store.ts — the device's saved data: one key–value namespace in IndexedDB (#597 E.1).
 *
 * Every module that keeps something between visits (the save — bests, PB ghosts,
 * rival ghosts, the eroded bed — the settings, the Workshop's rivers, the renderer
 * and material preferences, the safe-graphics badge, the debug stages) reads and
 * writes through here, and nothing else touches `localStorage` (ESLint owns the rule).
 *
 * WHY IndexedDB. `localStorage` is a ~5 MB synchronous store: a ghost is tens of kB,
 * a Workshop river more, and every PB rewrote the whole save on the main thread.
 * IndexedDB has the origin's real quota and writes off the main thread.
 *
 * WHY STILL SYNCHRONOUS READS. Thirty-odd call sites read the save in the middle of
 * a frame, a render or a store initialiser, and none of them can await. So the
 * page reads the whole namespace once, before React mounts (`bootStore`, awaited in
 * index.tsx), and serves every read from that snapshot. A write updates the snapshot
 * at once and reaches IndexedDB a microtask later, batched per key.
 *
 * MIGRATION. The first boot that finds IndexedDB without the marker copies every
 * key in `STORE_KEYS` out of `localStorage` (in one atomic transaction, with the
 * marker). The `localStorage` copies are left where they are, never read again
 * while IndexedDB works: an older build (a rollback) still finds its save.
 *
 * FALLBACK. No IndexedDB (an old private window, a blocked open, a boot that does
 * not answer within `timeoutMs`), or no boot at all (unit tests, the Node campaign
 * harness): reads and writes go straight to `localStorage`, as they always did,
 * and a write it refuses (private mode, quota) is kept in memory for the session.
 */

import { createStore, delMany, entries, setMany, type UseStore } from 'idb-keyval';

/** Every key the game keeps on the device. A new one is added here (and migrates by itself). */
export const STORE_KEYS = {
  /** PersistenceSystem: bests, PB / rival ghosts, campaign progress, the eroded bed. */
  save: 'watershed_save_v1',
  /** The pre-v1 high score; PersistenceSystem folds it into the save and deletes it. */
  legacyHighScore: 'watershed_highscore',
  /** useSettingsStore (zustand persist). */
  settings: 'watershed-settings',
  /** The Workshop's saved rivers (userLevelStore). */
  userLevels: 'watershed.userLevels',
  /** The renderer preference (`?renderer=` remembered). */
  rendererPreference: 'watershed.renderer.preference',
  /** The safe-graphics badge, dismissed once. */
  safeGraphicsAck: 'watershed:safe-graphics-ack',
  /** `?debug=1` stage toggles. */
  debugStages: 'watershed.debug.stages',
  /** River Stones, unlocks and equipped cosmetics (#611; systems/journey/journeyStore.ts). */
  journey: 'watershed.journey',
  /** The last runs per map, for the History screen (#578; systems/history/runHistory.ts, versioned `v`). */
  history: 'watershed.history',
} as const;

/**
 * Keys only lazy chunks read and write — Director mode's (src/director/; the results
 * screen hands it a ghost), the league's (systems/league/: the device, the submit queue),
 * an expedition's (systems/expedition/: how deep each river has been run)
 * and the coach's (systems/coach/: what has been said and taught):
 * the same namespace, listed by type so their strings stay out of the entry. New since
 * the IndexedDB move, so there is nothing to migrate.
 */
export type LazyStoreKey =
  | 'watershed.director'
  | 'watershed.director.ghost'
  | 'watershed.league'
  | 'watershed.league.queue'
  | 'watershed.expedition'
  | 'watershed.coach';

export type StoreKey = (typeof STORE_KEYS)[keyof typeof STORE_KEYS] | LazyStoreKey;

const KNOWN_KEYS: ReadonlySet<string> = new Set(Object.values(STORE_KEYS));

export function isStoreKey(name: string): name is StoreKey {
  return KNOWN_KEYS.has(name);
}

/** IndexedDB database and object store. One store per database (idb-keyval's rule). */
export const STORE_DB_NAME = 'watershed';
export const STORE_OBJECT_STORE = 'kv';
/** Present once the namespace has been migrated out of `localStorage`. */
export const STORE_MIGRATION_MARKER = '__watershed_store__';
const STORE_FORMAT_VERSION = 1;
const DEFAULT_BOOT_TIMEOUT_MS = 2500;

/** Where reads and writes go this session. */
export type StoreMode = 'indexeddb' | 'localStorage' | 'memory';

export interface StoreBootReport {
  mode: StoreMode;
  /** Keys copied out of `localStorage` by this boot (empty after the first). */
  migrated: StoreKey[];
  /** Why IndexedDB is not in use, when it is not. */
  fallbackReason?: 'unavailable' | 'open-failed' | 'timeout' | undefined;
}

export interface StoreBootOptions {
  /** Try IndexedDB (default true); false boots straight onto the fallback. */
  indexedDB?: boolean;
  /** `localStorage`; defaults to the page's. `null` = none. */
  localStorage?: Storage | null;
  /** Give up on IndexedDB after this long and use the fallback. */
  timeoutMs?: number;
}

interface StoreState {
  mode: StoreMode;
  /** IndexedDB mode: the whole namespace. Fallback modes: writes `localStorage` refused (null = removed). */
  values: Map<string, string | null>;
  /** IndexedDB writes not yet handed to a transaction (null = delete). */
  pending: Map<string, string | null>;
  flushQueued: boolean;
  /** The write chain: each batch starts after the one before it settles. */
  writes: Promise<void>;
  idb: UseStore | null;
  /** `localStorage` refused a write: stop touching it for the session. */
  localBroken: boolean;
  writeFailureLogged: boolean;
  report: StoreBootReport | null;
}

function freshState(): StoreState {
  return {
    mode: 'localStorage',
    values: new Map(),
    pending: new Map(),
    flushQueued: false,
    writes: Promise.resolve(),
    idb: null,
    localBroken: false,
    writeFailureLogged: false,
    report: null,
  };
}

// run-state: session — the device's saved data outlives every run
let state: StoreState = freshState();
// run-state: session — a benchmark page's hold on saving
let writesHeld = false;

function pageLocalStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

/** idb-keyval opens through the global `indexedDB`; a sandboxed frame may throw on reading it. */
function hasIndexedDB(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

// =============================================================================
// READ / WRITE
// =============================================================================

/** The saved value for `key`, or null. Synchronous in every mode. */
export function storeGet(key: StoreKey): string | null {
  if (state.mode !== 'localStorage') return state.values.get(key) ?? null;
  if (state.values.has(key)) return state.values.get(key) ?? null;
  if (state.localBroken) return null;
  try {
    return pageLocalStorage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Save `value` under `key`. Never throws: a refused write is kept for the session. */
export function storeSet(key: StoreKey, value: string): void {
  write(key, value);
}

/** Forget `key`. Never throws. */
export function storeRemove(key: StoreKey): void {
  write(key, null);
}

/**
 * While on, writes stay in this page's memory: reads see them, the device does not. For a page
 * whose runs are not the player's (the benchmark, #683).
 */
export function holdStoreWrites(on: boolean): void {
  writesHeld = on;
}

function write(key: StoreKey, value: string | null): void {
  if (writesHeld) {
    // `localStorage` mode reads null as "removed"; the others hold no such row.
    if (value === null && state.mode !== 'localStorage') state.values.delete(key);
    else state.values.set(key, value);
    return;
  }
  if (state.mode === 'indexeddb') {
    if (value === null) state.values.delete(key);
    else state.values.set(key, value);
    state.pending.set(key, value);
    scheduleFlush();
    return;
  }
  if (state.mode === 'memory') {
    if (value === null) state.values.delete(key);
    else state.values.set(key, value);
    return;
  }
  const ls = state.localBroken ? null : pageLocalStorage();
  if (ls) {
    try {
      if (value === null) ls.removeItem(key);
      else ls.setItem(key, value);
      state.values.delete(key);
      return;
    } catch {
      // Private mode / quota: keep this session's writes in memory from here on.
      state.localBroken = true;
    }
  }
  state.values.set(key, value);
}

function scheduleFlush(): void {
  if (state.flushQueued) return;
  state.flushQueued = true;
  queueMicrotask(() => {
    state.flushQueued = false;
    void queueBatch();
  });
}

/** Hand every pending write to one batch on the write chain. */
function queueBatch(): Promise<void> {
  const owner = state;
  if (owner.pending.size === 0 || !owner.idb) return owner.writes;
  const batch = [...owner.pending];
  owner.pending.clear();
  const idb = owner.idb;
  const sets = batch.filter((e): e is [string, string] => e[1] !== null);
  const dels = batch.filter((e) => e[1] === null).map(([k]) => k);
  owner.writes = owner.writes.then(async () => {
    try {
      // Two transactions at most; one batch never holds a key twice, so their order is free.
      await Promise.all([sets.length ? setMany(sets, idb) : null, dels.length ? delMany(dels, idb) : null]);
    } catch (error) {
      if (!owner.writeFailureLogged) {
        owner.writeFailureLogged = true;
        console.warn('[Store] IndexedDB write failed; this session keeps its changes in memory', error);
      }
    }
  });
  return owner.writes;
}

/** Resolves once every write made so far has reached IndexedDB (or failed). */
export function flushStore(): Promise<void> {
  return queueBatch();
}

// =============================================================================
// BOOT
// =============================================================================

/** Which keys a `localStorage` holds, with their values. */
function readLegacy(ls: Storage | null): [StoreKey, string][] {
  if (!ls) return [];
  const out: [StoreKey, string][] = [];
  for (const key of KNOWN_KEYS as ReadonlySet<StoreKey>) {
    try {
      const value = ls.getItem(key);
      if (value !== null) out.push([key, value]);
    } catch {
      return out;
    }
  }
  return out;
}

async function openNamespace(
  ls: Storage | null,
  attempt: { abandoned: boolean },
): Promise<{ idb: UseStore; values: Map<string, string | null>; migrated: StoreKey[] }> {
  const idb = createStore(STORE_DB_NAME, STORE_OBJECT_STORE);
  const rows = await entries<string, unknown>(idb);
  const values = new Map<string, string | null>();
  let marked = false;
  for (const [key, value] of rows) {
    if (key === STORE_MIGRATION_MARKER) marked = true;
    else if (typeof key === 'string' && typeof value === 'string') values.set(key, value);
  }
  const migrated: StoreKey[] = [];
  if (!marked) {
    const copies: [string, unknown][] = [];
    for (const [key, value] of readLegacy(ls)) {
      if (values.has(key)) continue; // IndexedDB already holds a newer one
      values.set(key, value);
      copies.push([key, value]);
      migrated.push(key);
    }
    copies.push([STORE_MIGRATION_MARKER, { version: STORE_FORMAT_VERSION, keys: migrated }]);
    // A boot that already gave up saves to localStorage this session: marking the
    // namespace migrated now would hide those writes from the next visit.
    if (attempt.abandoned) throw new Error('store boot abandoned');
    await setMany(copies, idb);
  }
  return { idb, values, migrated };
}

/**
 * Read the namespace into memory, migrating it out of `localStorage` on the first
 * visit. Awaited once, before the app reads anything. Never rejects: whatever goes
 * wrong, the page boots on the fallback.
 */
export async function bootStore(options: StoreBootOptions = {}): Promise<StoreBootReport> {
  const idbAvailable = options.indexedDB !== false && hasIndexedDB();
  const ls = options.localStorage !== undefined ? options.localStorage : pageLocalStorage();
  const timeoutMs = options.timeoutMs ?? DEFAULT_BOOT_TIMEOUT_MS;

  const fallback = (reason: StoreBootReport['fallbackReason']): StoreBootReport => {
    state = freshState();
    state.mode = ls ? 'localStorage' : 'memory';
    state.report = { mode: state.mode, migrated: [], fallbackReason: reason };
    return state.report;
  };

  if (!idbAvailable) return fallback('unavailable');

  const attempt = { abandoned: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });
  const opening = openNamespace(ls, attempt);
  opening.catch(() => undefined); // a late failure after the timeout is not an unhandled rejection
  try {
    const opened = await Promise.race([opening, timedOut]);
    if (opened === 'timeout') {
      attempt.abandoned = true;
      console.warn(`[Store] IndexedDB did not answer within ${timeoutMs} ms; saving to localStorage this session`);
      return fallback('timeout');
    }
    state = freshState();
    state.mode = 'indexeddb';
    state.idb = opened.idb;
    state.values = opened.values;
    state.report = { mode: 'indexeddb', migrated: opened.migrated };
    return state.report;
  } catch (error) {
    console.warn('[Store] IndexedDB unavailable; saving to localStorage this session', error);
    return fallback('open-failed');
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** What the last `bootStore` decided (null before it ran). */
export function storeBootReport(): StoreBootReport | null {
  return state.report;
}

/** Test helper — back to the unbooted `localStorage` passthrough. */
export function resetStoreForTests(): void {
  state = freshState();
  writesHeld = false;
}
