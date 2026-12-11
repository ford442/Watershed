/**
 * historyStore.ts — the device's run history over the store (`STORE_KEYS.history`).
 *
 * Lazy-side: only the finish / DNF flush (historyTally.ts, by dynamic import), the
 * History screen and the profile export read it. A file a newer build wrote is left
 * alone: reads see an empty history and writes are refused until it is replaced on
 * purpose (a profile import, after its confirmation).
 */
import { STORE_KEYS, storeGet, storeSet } from '../persistence/store';
import { addHistoryEntry, emptyHistory, parseHistory, type HistoryEntry, type HistoryFile } from './runHistory';

// run-state: session — the device's history outlives every run
let cache: { file: HistoryFile; writable: boolean } | null = null;
// run-state: session — screens subscribed to the history
const listeners = new Set<() => void>();

function load(): { file: HistoryFile; writable: boolean } {
  if (!cache) {
    const parsed = parseHistory(storeGet(STORE_KEYS.history));
    cache = { file: parsed.file, writable: parsed.ok || parsed.reason !== 'newer' };
  }
  return cache;
}

export function getHistory(): HistoryFile {
  return load().file;
}

export function subscribeHistory(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function commit(file: HistoryFile): void {
  cache = { file, writable: true };
  storeSet(STORE_KEYS.history, JSON.stringify(file));
  for (const l of listeners) l();
}

/** Record one run. False when the saved file is a newer build's (left untouched). */
export function recordHistoryEntry(mapId: string, entry: HistoryEntry): boolean {
  const cur = load();
  if (!cur.writable) return false;
  commit(addHistoryEntry(cur.file, mapId, entry));
  return true;
}

/** Replace the whole history (a confirmed profile import). */
export function replaceHistory(file: HistoryFile): void {
  commit(file);
}

export function clearHistory(): void {
  commit(emptyHistory());
}

/** Test seam: forget the loaded copy. */
export function resetHistoryStoreForTests(): void {
  cache = null;
  listeners.clear();
}
