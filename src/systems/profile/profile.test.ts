import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import glacialLevel from '../../maps/glacial_source.json';
import { STORE_KEYS, bootStore, flushStore, resetStoreForTests, storeGet, storeSet } from '../persistence/store';
import {
  buildRunKey,
  getDefaultPersistence,
  loadPersistence,
  resetPersistenceForTests,
  savePersistence,
  type PersistencePayload,
} from '../persistence/PersistenceSystem';
import { HISTORY_VERSION, type HistoryEntry } from '../history/runHistory';
import { getHistory, recordHistoryEntry, resetHistoryStoreForTests } from '../history/historyStore';
import { createLedger } from '../journey/journeyLedger';
import type { LevelData } from '../map/MapSystem.types';
import {
  ProfileError,
  ProfileNotConfirmedError,
  applyProfile,
  encodeProfile,
  mergeSave,
  planProfileImport,
  profileFileName,
  readProfile,
  resultOfImport,
  summarizeProfile,
  type ProfileContents,
} from './profile';
import { collectProfile, writeImportedProfile } from './profileStore';

const realIndexedDB = globalThis.indexedDB;
const run = (over: Partial<PersistencePayload['runs'][string]> = {}) => ({ bestScore: 100, bestAirTime: 1, ...over });
const entry = (over: Partial<HistoryEntry> = {}): HistoryEntry => ({
  at: 1, outcome: 'finish', vehicle: 'runner', timeMs: 80_000, launchHour: 6, assists: 0,
  splits: [[0, 80_000]], deaths: [], hazardHits: 0, hazardsSurvived: 0, ...over,
});

const save = (runs: PersistencePayload['runs'], extra: Partial<PersistencePayload> = {}): PersistencePayload => ({
  ...getDefaultPersistence(),
  runs,
  ...extra,
});
const KEY = buildRunKey('meander', 7);

const profile = (): ProfileContents => ({
  save: save({ [KEY]: run({ bestTimeMs: 70_000, ghostData: 'GHOST-A', splits: [{ segmentIndex: 0, tMs: 5_000, speed: 9 }] }) }, { completedMaps: ['meander'], launchHour: 14 }),
  settings: { state: { fov: 95 }, version: 4 },
  history: { v: HISTORY_VERSION, maps: { meander: [entry()] } },
  userLevels: [{ id: 'my-river', savedAt: 5, level: glacialLevel as unknown as LevelData }],
  journey: { ...createLedger(), balance: 3, lifetime: 7 },
});

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  window.localStorage.clear();
  resetStoreForTests();
  resetPersistenceForTests();
  resetHistoryStoreForTests();
});
afterEach(() => {
  globalThis.indexedDB = realIndexedDB;
  window.localStorage.clear();
  resetStoreForTests();
  resetPersistenceForTests();
  resetHistoryStoreForTests();
});

describe('.wsprofile encode / read', () => {
  it('round-trips every section and says what is inside without inflating', () => {
    const text = encodeProfile(profile(), Date.UTC(2026, 11, 11));
    const envelope = JSON.parse(text) as Record<string, unknown>;
    expect(envelope).toMatchObject({ wsprofile: 1, encoding: 'deflate-base64url', summary: { pbs: 1, runs: 1, rivers: 1, hasSettings: true } });
    const read = readProfile(text);
    expect(read.problems).toEqual([]);
    expect(read.contents.save?.runs[KEY]?.ghostData).toBe('GHOST-A');
    expect(read.contents.settings).toEqual({ state: { fov: 95 }, version: 4 });
    expect(read.contents.userLevels?.[0]?.id).toBe('my-river');
    expect(read.contents.history?.maps['meander']).toHaveLength(1);
    expect(read.contents.journey?.lifetime).toBe(7);
    expect(read.createdAt).toBe(Date.UTC(2026, 11, 11));
    expect(profileFileName(Date.UTC(2026, 11, 11))).toBe('watershed-2026-12-11.wsprofile');
  });

  it('leaves the eroded bed out', () => {
    const p = profile();
    p.save = { ...p.save!, erosion: { 'meander:0': { n: 4, q: 'AAAA', t: 1 } } };
    const read = readProfile(encodeProfile(p, 0));
    expect(read.contents.save?.erosion).toBeUndefined();
  });

  it('drops a section that does not validate and keeps the rest', () => {
    const p = profile();
    const text = encodeProfile({ ...p, save: { ...p.save!, runs: { x: { bestScore: -5 } } } as never }, 0);
    const read = readProfile(text);
    expect(read.problems).toEqual([{ section: 'save', reason: 'invalid' }]);
    expect(read.contents.save).toBeUndefined();
    expect(read.contents.history).toBeDefined();
  });

  it('drops an invalid river but keeps the valid one', () => {
    const p = profile();
    p.userLevels = [...p.userLevels!, { id: 'broken', savedAt: 1, level: { segments: 'no' } as never }];
    const read = readProfile(encodeProfile(p, 0));
    expect(read.contents.userLevels?.map((r) => r.id)).toEqual(['my-river']);
  });

  it('flags settings from a newer build and a history it cannot read', () => {
    const p = profile();
    const read = readProfile(encodeProfile({ ...p, settings: { state: {}, version: 99 }, history: { v: 99, maps: {} } as never }, 0));
    expect(read.problems).toEqual(expect.arrayContaining([
      { section: 'settings', reason: 'newer' },
      { section: 'history', reason: 'newer' },
    ]));
  });

  it('refuses what is not a profile, in words', () => {
    const code = (text: string) => { try { readProfile(text); } catch (e) { return e instanceof ProfileError ? e.code : 'other'; } return 'none'; };
    expect(code('{nope')).toBe('malformed');
    expect(code('{"wsriver":2}')).toBe('malformed');
    expect(code('{"wsprofile":2,"encoding":"deflate-base64url","data":"x"}')).toBe('version');
    expect(code('{"wsprofile":1,"encoding":"zip","data":"x"}')).toBe('malformed');
    expect(code('{"wsprofile":1,"encoding":"deflate-base64url","data":"AAAA"}')).toBe('malformed');
  });
});

describe('import plan and merge', () => {
  const local: ProfileContents = {
    save: save({ [KEY]: run({ bestTimeMs: 90_000, ghostData: 'GHOST-LOCAL' }), other: run({ bestScore: 500 }) }, { completedMaps: ['glacial'] }),
    settings: { state: { fov: 80 }, version: 4 },
    history: { v: HISTORY_VERSION, maps: { meander: [entry({ at: 9 })] } },
    userLevels: [{ id: 'mine', savedAt: 1, level: glacialLevel as unknown as LevelData }],
  };

  it('plan: replace overwrites what the device holds; merge only adds, and keeps settings and stones', () => {
    const incoming = profile();
    const replace = planProfileImport(local, incoming, 'replace');
    expect(replace.sections.find((s) => s.section === 'save')).toMatchObject({ effect: 'replace', overwrites: true, count: 1 });
    expect(replace.sections.find((s) => s.section === 'journey')).toMatchObject({ effect: 'replace', overwrites: false });
    const merge = planProfileImport(local, incoming, 'merge');
    expect(merge.sections.map((s) => [s.section, s.effect])).toEqual([
      ['save', 'add'], ['settings', 'keep'], ['history', 'add'], ['userLevels', 'add'], ['journey', 'keep'],
    ]);
    expect(merge.noop).toBe(false);
    expect(planProfileImport(local, { settings: incoming.settings! }, 'merge').noop).toBe(true);
  });

  it('merge keeps the faster best with its ghost, and unions progress, runs and rivers', () => {
    const merged = resultOfImport(local, profile(), 'merge');
    expect(merged.save?.runs[KEY]).toMatchObject({ bestTimeMs: 70_000, ghostData: 'GHOST-A' });
    expect(merged.save?.runs['other']?.bestScore).toBe(500);
    expect(merged.save?.completedMaps?.sort()).toEqual(['glacial', 'meander']);
    expect(merged.save?.launchHour).toBe(local.save?.launchHour); // the device's own choice stays
    expect(merged.history?.maps['meander']?.map((e) => e.at)).toEqual([1, 9]);
    expect(merged.userLevels?.map((r) => r.id)).toEqual(['mine', 'my-river']);
    expect(merged.settings).toEqual(local.settings);
  });

  it('merge keeps your own faster time over theirs', () => {
    const fast = save({ [KEY]: run({ bestTimeMs: 50_000, ghostData: 'GHOST-FAST' }) });
    const out = mergeSave(fast, profile().save!);
    expect(out.runs[KEY]?.ghostData).toBe('GHOST-FAST');
    expect(out.runs[KEY]?.bestTimeMs).toBe(50_000);
  });

  it('replace swaps every section the file has, leaves the rest and keeps the eroded bed', () => {
    const withBed = { ...local, save: { ...local.save!, erosion: { 'm:0': { n: 1, q: 'A', t: 1 } } } };
    const out = resultOfImport(withBed, { save: profile().save!, settings: profile().settings! }, 'replace');
    expect(out.save?.runs[KEY]?.ghostData).toBe('GHOST-A');
    expect(out.save?.runs['other']).toBeUndefined();
    expect(out.save?.erosion).toEqual({ 'm:0': { n: 1, q: 'A', t: 1 } });
    expect(out.settings).toEqual({ state: { fov: 95 }, version: 4 });
    expect(out.history).toEqual(local.history);
  });

  it('applyProfile refuses without the player’s yes', () => {
    expect(() => applyProfile(local, profile(), 'replace', false)).toThrow(ProfileNotConfirmedError);
    expect(() => applyProfile(local, profile(), 'replace', undefined as never)).toThrow(ProfileNotConfirmedError);
    expect(applyProfile(local, profile(), 'replace', true).settings).toEqual({ state: { fov: 95 }, version: 4 });
  });

  it('summarizes', () => {
    expect(summarizeProfile(profile())).toEqual({ pbs: 1, runs: 1, rivers: 1, rivals: 0, hasSettings: true, stones: 3 });
  });
});

describe('profile on the device', () => {
  it('exports what is stored and imports it elsewhere, only after a yes', async () => {
    await bootStore();
    savePersistence(save({ [KEY]: run({ bestTimeMs: 61_000, ghostData: 'G' }) }, { completedMaps: ['meander'] }));
    recordHistoryEntry('meander', entry({ at: 42 }));
    storeSet(STORE_KEYS.settings, JSON.stringify({ state: { fov: 101 }, version: 4 }));
    storeSet(STORE_KEYS.userLevels, JSON.stringify([{ id: 'mine', savedAt: 3, level: glacialLevel }]));
    await flushStore();
    const text = encodeProfile(collectProfile(), 1);

    // A different device.
    globalThis.indexedDB = new IDBFactory();
    resetStoreForTests();
    resetPersistenceForTests();
    resetHistoryStoreForTests();
    await bootStore();
    const read = readProfile(text);
    expect(read.problems).toEqual([]);

    await expect(writeImportedProfile(read.contents, 'replace', false)).rejects.toBeInstanceOf(ProfileNotConfirmedError);
    expect(Object.keys(loadPersistence().runs)).toEqual([]);
    expect(storeGet(STORE_KEYS.settings)).toBeNull();

    await writeImportedProfile(read.contents, 'replace', true);
    expect(loadPersistence().runs[KEY]).toMatchObject({ bestTimeMs: 61_000, ghostData: 'G' });
    expect(getHistory().maps['meander']?.[0]?.at).toBe(42);
    expect(JSON.parse(storeGet(STORE_KEYS.settings) ?? '{}')).toEqual({ state: { fov: 101 }, version: 4 });
    expect(JSON.parse(storeGet(STORE_KEYS.userLevels) ?? '[]')[0].id).toBe('mine');

    // …and it is in IndexedDB, not only in memory.
    resetStoreForTests();
    resetPersistenceForTests();
    resetHistoryStoreForTests();
    await bootStore();
    expect(loadPersistence().runs[KEY]?.bestTimeMs).toBe(61_000);
  });
});
