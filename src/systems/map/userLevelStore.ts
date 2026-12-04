/**
 * userLevelStore — workshop-scale user drainage (#391 Phase C).
 *
 * Drop JSON in public/levels/ (same-origin fetch) or persist in the device store
 * (`persistence/store.ts`: IndexedDB since #597 E.1, so a river is not held to
 * localStorage's ~5 MB).
 * Not Steam Workshop. No accounts. Validates with assertLevelData / ajv.
 */

import { wallClockEpochMs } from '../../utils/wallClock';
import { assertLevelData } from '../../maps/assertLevelData';
import type { LevelData } from './MapSystem';
import { STORE_KEYS, storeGet, storeRemove, storeSet } from '../persistence/store';

export const USER_LEVEL_STORAGE_KEY = STORE_KEYS.userLevels;

export interface StoredUserLevel {
  id: string;
  savedAt: number;
  level: LevelData;
}

function readAll(): StoredUserLevel[] {
  try {
    const raw = storeGet(USER_LEVEL_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => item && typeof item === 'object' && typeof (item as StoredUserLevel).id === 'string');
  } catch {
    return [];
  }
}

function writeAll(entries: StoredUserLevel[]): void {
  storeSet(USER_LEVEL_STORAGE_KEY, JSON.stringify(entries));
}

export function parseAndValidateUserLevel(raw: unknown, label = 'user-level'): LevelData {
  return assertLevelData(raw, label);
}

export function saveUserLevel(id: string, raw: unknown): StoredUserLevel {
  const level = parseAndValidateUserLevel(raw, id);
  const entry: StoredUserLevel = { id, savedAt: wallClockEpochMs(), level };
  const next = readAll().filter((item) => item.id !== id);
  next.push(entry);
  writeAll(next);
  return entry;
}

export function loadUserLevel(id: string): StoredUserLevel | null {
  return readAll().find((item) => item.id === id) ?? null;
}

export function listUserLevels(): StoredUserLevel[] {
  return readAll();
}

export function clearUserLevelsForTests(): void {
  storeRemove(USER_LEVEL_STORAGE_KEY);
}
