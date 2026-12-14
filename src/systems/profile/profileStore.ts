/**
 * profileStore.ts — read this device's profile for export, write an imported one (#578 D.1).
 *
 * The store half of profile.ts. Every section goes back through the module that owns it (the
 * save through PersistenceSystem's validated write, the history through historyStore) or its
 * store key (settings, rivers, stones), then the whole namespace is flushed to IndexedDB. The
 * live copies — the settings store, the stones ledger, the save's cache — are not patched in
 * place: the caller reloads the page, which is what the Options panel does after an import.
 */
import { loadPersistence, savePersistence } from '../persistence/PersistenceSystem';
import { STORE_KEYS, flushStore, storeGet, storeSet } from '../persistence/store';
import { getHistory, replaceHistory } from '../history/historyStore';
import { loadLedger } from '../journey/journeyLedger';
import { applyProfile, type ImportMode, type ProfileContents, type SettingsEnvelope } from './profile';
import type { StoredUserLevel } from '../map/userLevelStore';
import { getCompletedMaps } from '../persistence/PersistenceSystem';
import { dailyDateKey } from '../daily/dailyRiver';

function readJson(key: Parameters<typeof storeGet>[0]): unknown {
  const raw = storeGet(key);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/** This device's profile as it stands: what an export writes and what an import is planned against. */
export function collectProfile(): ProfileContents {
  const contents: ProfileContents = { save: loadPersistence(), history: getHistory() };
  const settings = readJson(STORE_KEYS.settings);
  if (settings && typeof settings === 'object' && 'state' in settings && 'version' in settings) {
    contents.settings = settings as SettingsEnvelope;
  }
  const levels = readJson(STORE_KEYS.userLevels);
  if (Array.isArray(levels)) contents.userLevels = levels as StoredUserLevel[];
  const stored = storeGet(STORE_KEYS.journey);
  if (stored !== null) contents.journey = loadLedger(stored, getCompletedMaps(), dailyDateKey()).ledger;
  return contents;
}

/**
 * Write `incoming` onto this device. `confirmed` must be the player's yes (profile.ts refuses
 * without it, before anything is written). Resolves once the store has flushed; the page then
 * has to reload to read it.
 */
export async function writeImportedProfile(incoming: ProfileContents, mode: ImportMode, confirmed: boolean): Promise<void> {
  const next = applyProfile(collectProfile(), incoming, mode, confirmed);
  if (next.save) savePersistence(next.save);
  if (next.history) replaceHistory(next.history);
  if (next.settings) storeSet(STORE_KEYS.settings, JSON.stringify(next.settings));
  if (next.userLevels) storeSet(STORE_KEYS.userLevels, JSON.stringify(next.userLevels));
  if (next.journey) storeSet(STORE_KEYS.journey, JSON.stringify(next.journey));
  await flushStore();
}
