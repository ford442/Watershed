/**
 * PersistenceSystem.ts — Versioned, schema-validated saves for Watershed.
 *
 * Stores per-map/seed bests, ghost payloads, graphics settings, vehicle preference,
 * ghost visibility, campaign progress (last map + completed maps), and the
 * river bed the runs have eroded (per map segment).
 * Hydrates Zustand on boot; debounced subscribe for writes. The bytes live in the
 * device store (`store.ts`: IndexedDB, read once at boot, #597 E.1).
 */

import type { GameSettings } from '../session/sessionStore';
import type { RunSplitEntry } from '../ghost/ghostCodec';
import type { WsGhostFile } from '../ghost/ghostExport';
import { launchHourOverride } from '../../utils/launchHourOverride';
import { launchWeatherOverride } from '../../utils/launchWeatherOverride';
import { DEFAULT_WEATHER_INTENSITY, type RunWeather } from '../map/weatherInflow';
import type { WeatherType } from '../../constants/weather';
import { decodeErosionPlane, encodeErosionPlane } from '../../terrain/erosionCodec';
import { STORE_KEYS, storeGet, storeRemove, storeSet } from './store';
import { PERSISTENCE_VERSION, isPersistencePayload } from './persistenceShape';
import type { VehicleKind } from '../../vehicles/vehicleKind';

// =============================================================================
// TYPES
// =============================================================================

export const STORAGE_KEY = STORE_KEYS.save;
const LEGACY_HIGH_SCORE_KEY = STORE_KEYS.legacyHighScore;
const PERSIST_DEBOUNCE_MS = 400;

export interface RunBest {
  bestScore: number;
  bestAirTime: number;
  /** Fastest completion time in milliseconds (lower = better). Absent until first timed finish. */
  bestTimeMs?: number | undefined;
  ghostData?: string | undefined;
  /** Checkpoint splits from the run that set bestTimeMs. Absent until a timed PB exists. */
  splits?: RunSplitEntry[] | undefined;
  /** Launch hour of the run that set bestTimeMs — PB ghost hides at other hours (#438). */
  launchHour?: number;
  /** hydroEvents hash of the run that set bestTimeMs. */
  hydroEventHash?: string;
}

export interface PersistencePayload {
  version: typeof PERSISTENCE_VERSION;
  settings: GameSettings;
  vehicleType: VehicleKind;
  ghostEnabled: boolean;
  /** Last map selected or completed — used by StartMenu / map resolver. */
  lastMapId?: string | undefined;
  /** Soft-lock progress for campaign maps. */
  completedMaps?: string[];
  /** Last selected pre-run launch hour (0–23). */
  launchHour?: number;
  /** Last selected pre-run weather (#464). Absent = clear. */
  launchWeather?: WeatherType;
  runs: Record<string, RunBest>;
  /** Last imported rival `.wsghost` per map id — offline-only, no accounts/server. */
  rivals?: Record<string, WsGhostFile>;
  /** Eroded bed per map segment (`mapId:segmentIndex`, #487 E). */
  erosion?: Record<string, ErosionRecord>;
}

/** One segment's erosion plane as saved (terrain/erosionCodec.ts). */
export interface ErosionRecord {
  /** Plane length (hull vertices); a mount whose grid differs starts fresh. */
  n: number;
  /** Quantized, run-length coded plane (base64). */
  q: string;
  /** When it was last written (ms since epoch) — the oldest go first past the cap. */
  t: number;
}

// =============================================================================
// IN-MEMORY CACHE (single source between reads/writes)
// =============================================================================

// run-state: session — the player's saved data (bests, ghosts) outlives every run
let cache: PersistencePayload | null = null;
// run-state: session — the debounced write of the saved data
let persistTimer: ReturnType<typeof setTimeout> | null = null;

const DEFAULT_SETTINGS: GameSettings = {
  quality: 'high',
  soundVolume: 0.8,
};

export function getDefaultPersistence(): PersistencePayload {
  return {
    version: PERSISTENCE_VERSION,
    settings: { ...DEFAULT_SETTINGS },
    vehicleType: 'runner',
    ghostEnabled: true,
    lastMapId: undefined,
    completedMaps: [],
    launchHour: 6,
    runs: {},
  };
}

// =============================================================================
// RUN KEYS
// =============================================================================

/** Stable key for map + procedural seed bests (`meander:12345`). */
export function buildRunKey(mapId: string, seed: number): string {
  return `${mapId}:${Math.floor(seed)}`;
}

// =============================================================================
// LOAD / SAVE
// =============================================================================

function normalizePayload(raw: unknown): PersistencePayload | null {
  if (!isPersistencePayload(raw)) return null;
  const payload = raw as unknown as PersistencePayload;
  if (!Array.isArray(payload.completedMaps)) {
    payload.completedMaps = [];
  }
  if (payload.launchHour === undefined) {
    payload.launchHour = 6;
  } else {
    payload.launchHour = Math.max(0, Math.min(23, Math.floor(payload.launchHour)));
  }
  return payload;
}

export function loadPersistence(): PersistencePayload {
  if (cache) return cache;

  if (typeof window === 'undefined') {
    cache = getDefaultPersistence();
    return cache;
  }

  try {
    const stored = storeGet(STORAGE_KEY);
    if (stored) {
      const parsed = normalizePayload(JSON.parse(stored));
      if (parsed) {
        cache = parsed;
        return cache;
      }
      console.warn('[Persistence] Discarding invalid or outdated save payload');
    }
  } catch (error) {
    console.warn('[Persistence] Failed to read save data', error);
  }

  cache = migrateLegacyHighScore(getDefaultPersistence());
  flushPersistence();
  return cache;
}

function flushPersistence(): void {
  if (typeof window === 'undefined' || !cache) return;
  try {
    storeSet(STORAGE_KEY, JSON.stringify(cache));
  } catch (error) {
    console.warn('[Persistence] Failed to write save data', error);
  }
}

function schedulePersist(): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    flushPersistence();
  }, PERSIST_DEBOUNCE_MS);
}

export function savePersistence(next: PersistencePayload): void {
  if (!isPersistencePayload(next)) {
    console.warn('[Persistence] Refusing to save invalid payload');
    return;
  }
  cache = next;
  flushPersistence();
}

/** Write through the validated cache (used by bootstrap debounce). */
export function initPersistenceStore(next: PersistencePayload): void {
  savePersistence(next);
}

function touchCache(mutator: (data: PersistencePayload) => void): PersistencePayload {
  const data = loadPersistence();
  mutator(data);
  cache = data;
  schedulePersist();
  return data;
}

// =============================================================================
// LEGACY MIGRATION
// =============================================================================

function migrateLegacyHighScore(data: PersistencePayload): PersistencePayload {
  if (typeof window === 'undefined') return data;

  try {
    const raw = storeGet(LEGACY_HIGH_SCORE_KEY);
    if (!raw) return data;

    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return data;

    const legacyKey = buildRunKey('meander', 12345);
    const existing = data.runs[legacyKey]?.bestScore ?? 0;
    if (parsed > existing) {
      data.runs[legacyKey] = {
        bestScore: parsed,
        bestAirTime: data.runs[legacyKey]?.bestAirTime ?? 0,
        ghostData: data.runs[legacyKey]?.ghostData,
      };
    }

    storeRemove(LEGACY_HIGH_SCORE_KEY);
  } catch {
    // ignore migration errors
  }

  return data;
}

// =============================================================================
// RUN BEST HELPERS
// =============================================================================

export function getRunBest(runKey: string): RunBest {
  const data = loadPersistence();
  return data.runs[runKey] ?? { bestScore: 0, bestAirTime: 0 };
}

export function updateRunBest(runKey: string, patch: Partial<RunBest>): RunBest {
  const current = getRunBest(runKey);

  let bestTimeMs: number | undefined;
  if (patch.bestTimeMs !== undefined && current.bestTimeMs !== undefined) {
    bestTimeMs = Math.min(current.bestTimeMs, patch.bestTimeMs);
  } else {
    bestTimeMs = patch.bestTimeMs ?? current.bestTimeMs;
  }

  const next: RunBest = {
    bestScore: Math.max(current.bestScore, patch.bestScore ?? current.bestScore),
    bestAirTime: Math.max(current.bestAirTime, patch.bestAirTime ?? current.bestAirTime),
    bestTimeMs,
    ghostData: patch.ghostData ?? current.ghostData,
  };

  touchCache((data) => {
    data.runs[runKey] = next;
  });
  flushPersistence();

  return next;
}

/**
 * Persist a ghost payload (and its checkpoint splits) only when the new run
 * time is a personal best (lower is better).
 * Returns true when the ghost was updated, false when the existing PB is retained.
 *
 * `splits` is optional so existing 3-arg call sites keep compiling; omitting it
 * leaves any previously-stored splits untouched instead of clearing them.
 */
export function updatePBGhost(
  runKey: string,
  timeMs: number,
  ghostData: string,
  splits?: RunSplitEntry[],
  fairness?: { launchHour?: number | undefined; hydroEventHash?: string | undefined },
): boolean {
  const current = getRunBest(runKey);
  if (current.bestTimeMs !== undefined && current.bestTimeMs <= timeMs) {
    return false;
  }
  touchCache((data) => {
    const run = data.runs[runKey] ?? { bestScore: 0, bestAirTime: 0 };
    const next: RunBest = {
      ...run,
      bestTimeMs: timeMs,
      ghostData,
      splits: splits ?? run.splits,
    };
    // A new PB replaces the old one's river: never keep a stale hour/hash.
    delete next.launchHour;
    delete next.hydroEventHash;
    if (fairness?.launchHour !== undefined) next.launchHour = fairness.launchHour;
    if (fairness?.hydroEventHash) next.hydroEventHash = fairness.hydroEventHash;
    data.runs[runKey] = next;
  });
  flushPersistence();
  return true;
}

export function setRunGhostData(runKey: string, ghostData: string): void {
  touchCache((data) => {
    const current = data.runs[runKey] ?? { bestScore: 0, bestAirTime: 0 };
    data.runs[runKey] = { ...current, ghostData };
  });
  flushPersistence();
}

export function getRunGhostData(runKey: string): string | undefined {
  return getRunBest(runKey).ghostData;
}

// =============================================================================
// CAMPAIGN PROGRESS
// =============================================================================

export function getLastMapId(): string | undefined {
  return loadPersistence().lastMapId;
}

export function setLastMapId(mapId: string): void {
  touchCache((data) => {
    data.lastMapId = mapId;
  });
  flushPersistence();
}

export function getCompletedMaps(): string[] {
  return [...(loadPersistence().completedMaps ?? [])];
}

/** Marks a map complete (idempotent) and remembers it as last played. */
export function markMapCompleted(mapId: string): string[] {
  let next: string[] = [];
  touchCache((data) => {
    const current = data.completedMaps ?? [];
    next = current.includes(mapId) ? [...current] : [...current, mapId];
    data.completedMaps = next;
    data.lastMapId = mapId;
  });
  flushPersistence();
  return next;
}

export function getLaunchHour(): number {
  // `?hour=` wins for this page load only — scouting / visual smoke (#398).
  const override = launchHourOverride();
  if (override !== null) return override;
  return loadPersistence().launchHour ?? 6;
}

export function setLaunchHour(hour: number): number {
  const normalized = Math.max(0, Math.min(23, Math.floor(hour)));
  touchCache((data) => {
    data.launchHour = normalized;
  });
  flushPersistence();
  return normalized;
}

export function getLaunchWeather(): RunWeather {
  // `?weather=` wins for this page load only — scouting / smoke (#464).
  const override = launchWeatherOverride();
  if (override !== null) return override;
  const type = loadPersistence().launchWeather ?? 'clear';
  return { type, intensity: DEFAULT_WEATHER_INTENSITY[type] };
}

export function setLaunchWeather(type: WeatherType): WeatherType {
  touchCache((data) => {
    if (type === 'clear') delete data.launchWeather;
    else data.launchWeather = type;
  });
  flushPersistence();
  return type;
}

// =============================================================================
// DAILY RIVER (one river per UTC day; its runs key as `mapId@YYYY-MM-DD:seed`)
// =============================================================================

/** Days of Daily River records kept on the device (today included). */
export const DAILY_KEEP_DAYS = 7;
const DAILY_RUN_KEY = /@(\d{4}-\d{2}-\d{2}):/;

/** The UTC date `days` before `dateKey` (`YYYY-MM-DD`). */
function dateKeyMinus(dateKey: string, days: number): string {
  return new Date(Date.parse(`${dateKey}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Drop Daily River records older than the last `keepDays` days (counting
 * `todayKey`). Returns how many run entries went. Free-run bests never match.
 */
export function pruneDailyRecords(todayKey: string, keepDays: number = DAILY_KEEP_DAYS): number {
  const cutoff = dateKeyMinus(todayKey, keepDays - 1);
  let removed = 0;
  touchCache((data) => {
    for (const key of Object.keys(data.runs)) {
      const day = DAILY_RUN_KEY.exec(key)?.[1];
      if (day && day < cutoff) {
        delete data.runs[key];
        removed += 1;
      }
    }
  });
  if (removed > 0) flushPersistence();
  return removed;
}

/** Best score across all seeds for a map id (`mapId:*` run keys). */
export function getBestScoreForMap(mapId: string): number {
  const data = loadPersistence();
  const prefix = `${mapId}:`;
  let best = 0;
  for (const [key, run] of Object.entries(data.runs)) {
    if (key.startsWith(prefix)) {
      best = Math.max(best, run.bestScore ?? 0);
    }
  }
  return best;
}

/** Whether any ghost payload exists for this map (any seed). */
export function getGhostBestScoreForMap(mapId: string): number {
  const data = loadPersistence();
  const prefix = `${mapId}:`;
  let best = 0;
  for (const [key, run] of Object.entries(data.runs)) {
    if (key.startsWith(prefix) && run.ghostData) {
      best = Math.max(best, run.bestScore ?? 0);
    }
  }
  return best;
}

// =============================================================================
// RIVAL GHOST (Phase C — offline, one imported rival per map, no server)
// =============================================================================

/** Last imported rival ghost for a map, or undefined when none was loaded. */
export function getRivalGhost(mapId: string): WsGhostFile | undefined {
  return loadPersistence().rivals?.[mapId];
}

/** Remember an imported `.wsghost` as the rival to race for its map. */
export function setRivalGhost(mapId: string, file: WsGhostFile): void {
  touchCache((data) => {
    data.rivals = { ...(data.rivals ?? {}), [mapId]: file };
  });
  flushPersistence();
}

/** Drop the rival ghost for a map (e.g. after it's beaten, or on request). */
export function clearRivalGhost(mapId: string): void {
  touchCache((data) => {
    if (!data.rivals || !(mapId in data.rivals)) return;
    const next = { ...data.rivals };
    delete next[mapId];
    data.rivals = next;
  });
  flushPersistence();
}

// =============================================================================
// ERODED BED (#487 E — the river remembers what earlier runs dug)
// =============================================================================

/** Characters of coded planes kept on the device; the least recently written go first. */
export const EROSION_STORE_CAP = 200_000;

/** The saved plane for `key` (`mapId:segmentIndex`) if it has `size` values. */
export function loadErosionPlane(key: string, size: number): Float32Array | null {
  const record = loadPersistence().erosion?.[key];
  if (!record || record.n !== size) return null;
  return decodeErosionPlane(record.q, size);
}

/**
 * Save `plane` under `key`; an untouched (all-zero) plane removes the record.
 * Past EROSION_STORE_CAP the oldest records are dropped.
 */
export function saveErosionPlane(key: string, plane: Float32Array, now: number = Date.now()): void {
  const q = encodeErosionPlane(plane);
  const untouched = decodeErosionPlane(q, plane.length)?.every((v) => v === 0) ?? true;
  touchCache((data) => {
    const next = { ...(data.erosion ?? {}) };
    if (untouched) delete next[key];
    else next[key] = { n: plane.length, q, t: now };
    let total = 0;
    for (const record of Object.values(next)) total += record.q.length;
    const oldest = Object.entries(next).sort((a, b) => a[1].t - b[1].t);
    for (const [k, record] of oldest) {
      if (total <= EROSION_STORE_CAP) break;
      delete next[k];
      total -= record.q.length;
    }
    if (Object.keys(next).length === 0) delete data.erosion;
    else data.erosion = next;
  });
  schedulePersist();
}

/** Test helper — reset module cache between unit tests. */
export function resetPersistenceForTests(): void {
  cache = null;
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}
