/**
 * runHistory.ts — the last N runs per map, and what a History screen reads off them.
 *
 * Pure rules (no React, no store): the entry shape, a tolerant parser for the saved
 * file, the trim, and the three aggregates the screen draws — the time trend, the
 * deaths-by-segment heat strip and the best split per launch hour. `historyStore.ts`
 * holds the device's copy (`STORE_KEYS.history`); `historyTally.ts` is the boot-path
 * recorder that feeds it.
 *
 * Versioned: `HISTORY_VERSION` is the file's `v`. A file written by a newer build is
 * read as empty and never overwritten (a rollback must not eat the player's history);
 * an entry that does not parse is dropped on its own, the rest survive.
 */
import { isVehicleKind, type VehicleKind } from '../../vehicles/vehicleKind';

export const HISTORY_VERSION = 1 as const;
/** Runs kept per map; the oldest fall off. */
export const HISTORY_MAX_PER_MAP = 40;
/** Maps kept: a device with more than this many keeps the most recently played. */
export const HISTORY_MAX_MAPS = 24;

export type HistoryOutcome = 'finish' | 'dnf';

export interface HistoryEntry {
  /** Epoch ms the run ended (metadata only). */
  at: number;
  outcome: HistoryOutcome;
  vehicle: VehicleKind;
  /** A finish's time; a DNF's furthest life (0 when unknown). */
  timeMs: number;
  /** The hour the run launched at, 0..23. */
  launchHour: number;
  /** Assist bits that were on at any point (0 = unassisted). */
  assists: number;
  /** A finish's checkpoint splits: `[segmentIndex, tMs]`, in order. */
  splits: Array<[number, number]>;
  /** Wipeouts by segment: `[segmentIndex, count]`, ascending. */
  deaths: Array<[number, number]>;
  hazardHits: number;
  hazardsSurvived: number;
  /** Today's River date key, when the run was one. */
  daily?: string;
}

export interface HistoryFile {
  v: typeof HISTORY_VERSION;
  /** Newest last. */
  maps: Record<string, HistoryEntry[]>;
}

export function emptyHistory(): HistoryFile {
  return { v: HISTORY_VERSION, maps: {} };
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function pairs(v: unknown, maxLen: number): Array<[number, number]> | null {
  if (!Array.isArray(v) || v.length > maxLen) return null;
  const out: Array<[number, number]> = [];
  for (const p of v) {
    if (!Array.isArray(p) || p.length !== 2 || !isNum(p[0]) || !isNum(p[1]) || p[0] < 0 || p[1] < 0) return null;
    out.push([Math.floor(p[0]), p[1]]);
  }
  return out;
}

/** One entry as a value, or null when it is not one the game wrote. */
export function parseHistoryEntry(raw: unknown): HistoryEntry | null {
  if (!isObj(raw)) return null;
  const { at, outcome, vehicle, timeMs, launchHour, assists, hazardHits, hazardsSurvived, daily } = raw;
  if (!isNum(at) || !isNum(timeMs) || timeMs < 0 || !isNum(launchHour) || !isNum(assists)) return null;
  if (outcome !== 'finish' && outcome !== 'dnf') return null;
  if (!isVehicleKind(vehicle)) return null;
  const splits = pairs(raw['splits'], 512);
  const deaths = pairs(raw['deaths'], 512);
  if (!splits || !deaths) return null;
  const entry: HistoryEntry = {
    at,
    outcome,
    vehicle,
    timeMs,
    launchHour: Math.min(23, Math.max(0, Math.floor(launchHour))),
    assists: Math.max(0, Math.floor(assists)),
    splits,
    deaths,
    hazardHits: isNum(hazardHits) ? Math.max(0, Math.floor(hazardHits)) : 0,
    hazardsSurvived: isNum(hazardsSurvived) ? Math.max(0, Math.floor(hazardsSurvived)) : 0,
  };
  if (typeof daily === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(daily)) entry.daily = daily;
  return entry;
}

export type HistoryParse =
  | { ok: true; file: HistoryFile }
  /** A newer build's file: readable as empty, never to be written over. */
  | { ok: false; reason: 'newer' | 'malformed'; file: HistoryFile };

/** The saved text as a history. Never throws: a bad file is an empty history. */
export function parseHistory(text: string | null | undefined): HistoryParse {
  if (!text) return { ok: true, file: emptyHistory() };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'malformed', file: emptyHistory() };
  }
  return migrateHistory(value);
}

/** An already-parsed value (a `.wsprofile` carries one) as a history. */
export function migrateHistory(value: unknown): HistoryParse {
  const version = isObj(value) ? value['v'] : undefined;
  const rawMaps = isObj(value) ? value['maps'] : undefined;
  if (!isNum(version) || !isObj(rawMaps)) {
    return { ok: false, reason: 'malformed', file: emptyHistory() };
  }
  if (version > HISTORY_VERSION) return { ok: false, reason: 'newer', file: emptyHistory() };
  const maps: Record<string, HistoryEntry[]> = {};
  for (const [mapId, list] of Object.entries(rawMaps)) {
    if (!Array.isArray(list) || mapId.length === 0 || mapId.length > 64) continue;
    const entries = list.map(parseHistoryEntry).filter((e): e is HistoryEntry => e !== null);
    if (entries.length > 0) maps[mapId] = entries.slice(-HISTORY_MAX_PER_MAP);
  }
  return { ok: true, file: { v: HISTORY_VERSION, maps } };
}

/** `entry` appended to `mapId`'s runs; the oldest trimmed. Returns a new file. */
export function addHistoryEntry(file: HistoryFile, mapId: string, entry: HistoryEntry): HistoryFile {
  const maps: Record<string, HistoryEntry[]> = { ...file.maps, [mapId]: [...(file.maps[mapId] ?? []), entry].slice(-HISTORY_MAX_PER_MAP) };
  const ids = Object.keys(maps);
  if (ids.length > HISTORY_MAX_MAPS) {
    const lastAt = (id: string) => maps[id]![maps[id]!.length - 1]!.at;
    ids.sort((a, b) => lastAt(a) - lastAt(b));
    for (const id of ids.slice(0, ids.length - HISTORY_MAX_MAPS)) delete maps[id];
  }
  return { v: HISTORY_VERSION, maps };
}

/** Merge `incoming` under `base`: per map, entries de-duplicated by `at`, oldest first, trimmed. */
export function mergeHistory(base: HistoryFile, incoming: HistoryFile): HistoryFile {
  const maps: Record<string, HistoryEntry[]> = {};
  for (const id of new Set([...Object.keys(base.maps), ...Object.keys(incoming.maps)])) {
    const seen = new Set<string>();
    const merged: HistoryEntry[] = [];
    for (const e of [...(base.maps[id] ?? []), ...(incoming.maps[id] ?? [])]) {
      const key = `${e.at}|${e.outcome}|${e.timeMs}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(e);
    }
    merged.sort((a, b) => a.at - b.at);
    maps[id] = merged.slice(-HISTORY_MAX_PER_MAP);
  }
  return { v: HISTORY_VERSION, maps };
}

// --- aggregates the History screen draws ---------------------------------------

export interface TrendPoint {
  at: number;
  timeMs: number;
  /** Ran with an assist: drawn apart from the unassisted line. */
  assisted: boolean;
}

/** Finish times in play order. */
export function timeTrend(entries: ReadonlyArray<HistoryEntry>): TrendPoint[] {
  return entries
    .filter((e) => e.outcome === 'finish' && e.timeMs > 0)
    .map((e) => ({ at: e.at, timeMs: e.timeMs, assisted: e.assists !== 0 }));
}

export interface DeathStrip {
  /** Deaths per segment index, `0..length-1`. */
  counts: number[];
  total: number;
  /** The segment with the most deaths (-1 when there are none; the lowest on a tie). */
  worst: number;
  worstCount: number;
}

/** Wipeouts per segment across `entries`. The strip spans every segment a run reached or died in. */
export function deathsBySegment(entries: ReadonlyArray<HistoryEntry>): DeathStrip {
  let length = 0;
  for (const e of entries) {
    for (const [s] of e.deaths) length = Math.max(length, s + 1);
    for (const [s] of e.splits) length = Math.max(length, s + 1);
  }
  const counts = new Array<number>(length).fill(0);
  let total = 0;
  for (const e of entries) {
    for (const [s, n] of e.deaths) {
      counts[s] = (counts[s] ?? 0) + n;
      total += n;
    }
  }
  let worst = -1;
  let worstCount = 0;
  counts.forEach((n, i) => {
    if (n > worstCount) {
      worst = i;
      worstCount = n;
    }
  });
  return { counts, total, worst, worstCount };
}

export interface HourBest {
  hour: number;
  /** Finished runs launched at this hour. */
  runs: number;
  bestTimeMs: number;
  /** The fastest single segment at this hour: its index and duration. */
  bestSegment: { index: number; ms: number } | null;
}

/** Segment durations from a finish's cumulative splits (the first is from the start). */
export function segmentDurations(splits: ReadonlyArray<[number, number]>): Array<{ index: number; ms: number }> {
  const out: Array<{ index: number; ms: number }> = [];
  let prev = 0;
  for (const [index, tMs] of splits) {
    const ms = tMs - prev;
    if (ms > 0) out.push({ index, ms });
    prev = tMs;
  }
  return out;
}

/**
 * Per launch hour that has a finish: the best time and the fastest segment. Assisted
 * runs are left out — a number on this strip is one the player could race.
 */
export function bestByHour(entries: ReadonlyArray<HistoryEntry>): HourBest[] {
  const byHour = new Map<number, HourBest>();
  for (const e of entries) {
    if (e.outcome !== 'finish' || e.assists !== 0 || e.timeMs <= 0) continue;
    const cur = byHour.get(e.launchHour) ?? { hour: e.launchHour, runs: 0, bestTimeMs: Infinity, bestSegment: null };
    cur.runs += 1;
    cur.bestTimeMs = Math.min(cur.bestTimeMs, e.timeMs);
    for (const d of segmentDurations(e.splits)) {
      if (!cur.bestSegment || d.ms < cur.bestSegment.ms) cur.bestSegment = d;
    }
    byHour.set(e.launchHour, cur);
  }
  return [...byHour.values()].sort((a, b) => a.hour - b.hour);
}
