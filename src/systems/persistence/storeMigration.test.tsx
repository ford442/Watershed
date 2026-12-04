/**
 * #597 E.1 — every module that kept data in localStorage finds it again after the
 * one-time move to IndexedDB, through its own reader. The localStorage copies are
 * wiped after the boot, so each read below can only have come from IndexedDB.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import glacialLevel from '../../maps/glacial_source.json';
import { STORE_KEYS, bootStore, flushStore, resetStoreForTests, storeGet } from './store';
import {
  buildRunKey,
  getLaunchHour,
  getRunBest,
  loadPersistence,
  resetPersistenceForTests,
  updateRunBest,
  type PersistencePayload,
} from './PersistenceSystem';
import { rehydrateSettings, useSettingsStore } from '../settings/useSettingsStore';
import { listUserLevels } from '../map/userLevelStore';
import { readStoredMaterialBackend } from '../../rendering/materialBackend';
import { parseRendererPreference } from '../../rendering/rendererConfig';
import { readSafeGraphicsAck } from '../../components/SafeGraphicsBadge';
import { useDebugStages } from '../../debug/debugStages';

const realIndexedDB = globalThis.indexedDB;
const originalUrl = window.location.href;

const SAVE: PersistencePayload = {
  version: 1,
  settings: { quality: 'medium', soundVolume: 0.5 },
  vehicleType: 'raft',
  ghostEnabled: false,
  lastMapId: 'glacial',
  completedMaps: ['meander'],
  launchHour: 14,
  runs: {
    [buildRunKey('meander', 7)]: { bestScore: 900, bestAirTime: 2, bestTimeMs: 81_000, ghostData: 'GHOST' },
  },
};

/** Every key in use when the store landed, as an older build wrote it. */
function seedOldProfile(): void {
  const ls = window.localStorage;
  ls.setItem(STORE_KEYS.save, JSON.stringify(SAVE));
  ls.setItem(STORE_KEYS.settings, JSON.stringify({ state: { fov: 95, masterVolume: 0.3 }, version: 4 }));
  ls.setItem(
    STORE_KEYS.userLevels,
    JSON.stringify([{ id: 'my-river', savedAt: 1, level: glacialLevel }]),
  );
  ls.setItem(STORE_KEYS.materialBackend, 'tsl');
  ls.setItem(STORE_KEYS.rendererPreference, 'webgpu');
  ls.setItem(STORE_KEYS.safeGraphicsAck, '1');
  ls.setItem(STORE_KEYS.debugStages, JSON.stringify({ audio: false }));
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  window.localStorage.clear();
  resetStoreForTests();
  resetPersistenceForTests();
});

afterEach(() => {
  globalThis.indexedDB = realIndexedDB;
  window.localStorage.clear();
  window.history.replaceState({}, '', originalUrl);
  resetStoreForTests();
  resetPersistenceForTests();
});

describe('an old localStorage profile after the move to IndexedDB', () => {
  it('reads back through every module that saved it', async () => {
    seedOldProfile();
    const report = await bootStore();
    expect(report.mode).toBe('indexeddb');
    expect(report.migrated).toHaveLength(7);
    window.localStorage.clear(); // from here on, only IndexedDB holds the profile

    // PersistenceSystem: bests, PB ghost, campaign progress, launch hour.
    const save = loadPersistence();
    expect(save.vehicleType).toBe('raft');
    expect(save.completedMaps).toEqual(['meander']);
    expect(getLaunchHour()).toBe(14);
    expect(getRunBest(buildRunKey('meander', 7))).toMatchObject({ bestTimeMs: 81_000, ghostData: 'GHOST' });

    // useSettingsStore (zustand persist).
    rehydrateSettings();
    await Promise.resolve();
    expect(useSettingsStore.getState().fov).toBe(95);
    expect(useSettingsStore.getState().masterVolume).toBe(0.3);

    // The Workshop's saved rivers.
    expect(listUserLevels().map((e) => e.id)).toEqual(['my-river']);

    // Renderer / material preferences and the safe-graphics badge.
    expect(readStoredMaterialBackend()).toBe('tsl');
    expect(parseRendererPreference('')).toBe('webgpu');
    expect(readSafeGraphicsAck()).toBe(true);

    // `?debug=1` stage toggles.
    window.history.replaceState({}, '', '/?debug=1');
    const Harness = () => <span>{String(useDebugStages().enabledStages.audio)}</span>;
    render(<Harness />);
    expect(screen.getByText('false')).toBeInTheDocument();
  });

  it('keeps saving there: a new PB survives a reload with localStorage empty', async () => {
    seedOldProfile();
    await bootStore();
    window.localStorage.clear();

    updateRunBest(buildRunKey('meander', 7), { bestScore: 1200 });
    await flushStore();
    expect(window.localStorage.getItem(STORE_KEYS.save)).toBeNull();

    // Reload.
    resetStoreForTests();
    resetPersistenceForTests();
    await bootStore();
    expect(getRunBest(buildRunKey('meander', 7)).bestScore).toBe(1200);
  });

  it('folds the pre-v1 high score into the save and deletes it, in IndexedDB', async () => {
    window.localStorage.setItem(STORE_KEYS.legacyHighScore, '1337');
    const report = await bootStore();
    expect(report.migrated).toEqual([STORE_KEYS.legacyHighScore]);

    expect(getRunBest(buildRunKey('meander', 12345)).bestScore).toBe(1337);
    expect(storeGet(STORE_KEYS.legacyHighScore)).toBeNull();
    await flushStore();

    resetStoreForTests();
    resetPersistenceForTests();
    await bootStore();
    expect(storeGet(STORE_KEYS.legacyHighScore)).toBeNull();
    expect(getRunBest(buildRunKey('meander', 12345)).bestScore).toBe(1337);
  });
});
