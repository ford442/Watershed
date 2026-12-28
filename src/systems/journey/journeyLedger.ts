/**
 * journeyLedger.ts — the player's River Stones on this device, as a value (#611 A).
 *
 * Pure: the shape, its parse / migration, and every change to it as a function
 * from one ledger to the next. journeyStore.ts keeps the live one and saves it
 * through persistence/store.ts (`STORE_KEYS.journey`).
 *
 * MIGRATION. A device with no ledger yet (every player before #611) starts from
 * the save it already has: each campaign map in `completedMaps` is banked as the
 * finish and first-finish stones it would have earned, so a returning player
 * opens the Journey screen with stones for the rivers they already ran, and those
 * maps never pay a first-finish bonus twice. A ledger that does not parse (a
 * hand-edited store, a later build's shape) is replaced the same way.
 */
import { STONE_RULES, type StoneAward, type StoneLine } from './stones';
import {
  COSMETIC_SLOTS,
  DEFAULT_EQUIPPED,
  FREE_UNLOCKS,
  isCosmeticSlot,
  isUnlockId,
  unlockDef,
  type CosmeticSlot,
  type UnlockId,
} from './unlocks';

export const JOURNEY_LEDGER_VERSION = 1;
/** Awards kept for the Journey screen's history (newest first). */
export const JOURNEY_HISTORY_LIMIT = 12;

export interface JourneyAwardRecord {
  /** Map id, `river` never (player rivers earn nothing), or `carriedOver` for the migration's credit. */
  readonly map: string;
  /** UTC date key, `YYYY-MM-DD`. */
  readonly date: string;
  readonly total: number;
  readonly lines: ReadonlyArray<StoneLine>;
}

export interface JourneyLedger {
  readonly version: typeof JOURNEY_LEDGER_VERSION;
  /** Stones to spend. */
  readonly balance: number;
  /** Stones ever earned. */
  readonly lifetime: number;
  readonly unlocked: ReadonlyArray<UnlockId>;
  readonly equipped: Readonly<Record<CosmeticSlot, UnlockId>>;
  /** Maps with a finish recorded here (first-finish bonus paid). */
  readonly finishedMaps: ReadonlyArray<string>;
  /** Today's River: the last date with a finish and the run of days ending there. */
  readonly daily: { readonly lastDate: string | null; readonly streak: number };
  readonly history: ReadonlyArray<JourneyAwardRecord>;
}

export function createLedger(): JourneyLedger {
  return {
    version: JOURNEY_LEDGER_VERSION,
    balance: 0,
    lifetime: 0,
    unlocked: [...FREE_UNLOCKS],
    equipped: { ...DEFAULT_EQUIPPED },
    finishedMaps: [],
    daily: { lastDate: null, streak: 0 },
    history: [],
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseLines(raw: unknown): StoneLine[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(isRecord)
    .filter((l) => typeof l['reason'] === 'string')
    .map((l) => ({ reason: l['reason'] as StoneLine['reason'], count: count(l['count']), stones: count(l['stones']) }));
}

/** A stored ledger, checked field by field; null when it is not one this build reads. */
export function parseLedger(raw: unknown): JourneyLedger | null {
  if (!isRecord(raw) || raw['version'] !== JOURNEY_LEDGER_VERSION) return null;
  const unlocked = new Set<UnlockId>(FREE_UNLOCKS);
  if (Array.isArray(raw['unlocked'])) for (const id of raw['unlocked']) if (isUnlockId(id)) unlocked.add(id);
  const equippedRaw = isRecord(raw['equipped']) ? raw['equipped'] : {};
  const equipped = { ...DEFAULT_EQUIPPED };
  for (const slot of COSMETIC_SLOTS) {
    const id = equippedRaw[slot];
    if (isUnlockId(id) && unlocked.has(id) && unlockDef(id).kind === slot) equipped[slot] = id;
  }
  const dailyRaw = isRecord(raw['daily']) ? raw['daily'] : {};
  const lastDate = typeof dailyRaw['lastDate'] === 'string' && DATE_RE.test(dailyRaw['lastDate']) ? dailyRaw['lastDate'] : null;
  const history = (Array.isArray(raw['history']) ? raw['history'] : [])
    .filter(isRecord)
    .filter((h) => typeof h['map'] === 'string' && typeof h['date'] === 'string')
    .slice(0, JOURNEY_HISTORY_LIMIT)
    .map((h) => ({ map: h['map'] as string, date: h['date'] as string, total: count(h['total']), lines: parseLines(h['lines']) }));
  return {
    version: JOURNEY_LEDGER_VERSION,
    balance: count(raw['balance']),
    lifetime: count(raw['lifetime']),
    unlocked: [...unlocked],
    equipped,
    finishedMaps: Array.isArray(raw['finishedMaps'])
      ? [...new Set(raw['finishedMaps'].filter((m): m is string => typeof m === 'string'))]
      : [],
    daily: { lastDate, streak: lastDate ? count(dailyRaw['streak']) : 0 },
    history,
  };
}

/**
 * The first ledger on a device that already has a save: each completed campaign
 * map banked as its finish + first-finish stones (see the header).
 */
export function migrateFromSave(completedMaps: ReadonlyArray<string>, date: string): JourneyLedger {
  const fresh = createLedger();
  const maps = [...new Set(completedMaps)];
  if (maps.length === 0) return fresh;
  const lines: StoneLine[] = [
    { reason: 'finish', count: maps.length, stones: maps.length * STONE_RULES.finish },
    { reason: 'firstFinish', count: maps.length, stones: maps.length * STONE_RULES.firstFinish },
  ];
  const total = lines.reduce((n, l) => n + l.stones, 0);
  return {
    ...fresh,
    balance: total,
    lifetime: total,
    finishedMaps: maps,
    history: [{ map: 'carriedOver', date, total, lines }],
  };
}

/** Read a stored ledger, migrating from the save when there is none (or it does not parse). */
export function loadLedger(stored: string | null, completedMaps: ReadonlyArray<string>, date: string): {
  ledger: JourneyLedger;
  migrated: boolean;
} {
  if (stored !== null) {
    try {
      const parsed = parseLedger(JSON.parse(stored));
      if (parsed) return { ledger: parsed, migrated: false };
    } catch {
      // fall through: a ledger that does not parse is rebuilt from the save
    }
  }
  return { ledger: migrateFromSave(completedMaps, date), migrated: true };
}

/** The day before `date` (`YYYY-MM-DD`, UTC). */
export function previousDateKey(date: string): string {
  const t = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(t) ? new Date(t - 86_400_000).toISOString().slice(0, 10) : '';
}

/**
 * The streak a Today's River finish on `date` makes, and whether it is the day's
 * first (only the first pays the streak; a second finish the same day keeps it).
 */
export function nextDailyStreak(
  daily: JourneyLedger['daily'],
  date: string,
): { streak: number; firstToday: boolean } {
  if (daily.lastDate === date) return { streak: daily.streak, firstToday: false };
  if (daily.lastDate && daily.lastDate === previousDateKey(date)) return { streak: daily.streak + 1, firstToday: true };
  return { streak: 1, firstToday: true };
}

export interface AwardMeta {
  readonly map: string;
  readonly date: string;
  /** A finish: the map joins `finishedMaps`. */
  readonly finished: boolean;
  /** Today's River finish: the daily streak moves to `date`. */
  readonly daily?: boolean;
}

/** Bank `award` (an empty award still records a finish and the daily day). */
export function applyAward(ledger: JourneyLedger, award: StoneAward, meta: AwardMeta): JourneyLedger {
  const finishedMaps =
    meta.finished && !ledger.finishedMaps.includes(meta.map) ? [...ledger.finishedMaps, meta.map] : ledger.finishedMaps;
  const daily = meta.finished && meta.daily
    ? { lastDate: meta.date, streak: nextDailyStreak(ledger.daily, meta.date).streak }
    : ledger.daily;
  const history =
    award.total > 0
      ? [{ map: meta.map, date: meta.date, total: award.total, lines: award.lines }, ...ledger.history].slice(
          0,
          JOURNEY_HISTORY_LIMIT,
        )
      : ledger.history;
  return {
    ...ledger,
    balance: ledger.balance + award.total,
    lifetime: ledger.lifetime + award.total,
    finishedMaps,
    daily,
    history,
  };
}

export type UnlockRefusal = 'owned' | 'short' | 'locked';

/** Spend stones on `id`; the reason it cannot be bought otherwise. Equips a cosmetic it buys. */
export function purchase(ledger: JourneyLedger, id: UnlockId): JourneyLedger | UnlockRefusal {
  if (ledger.unlocked.includes(id)) return 'owned';
  const item = unlockDef(id);
  if (item.requiresFinish && !ledger.finishedMaps.includes(item.requiresFinish)) return 'locked';
  if (ledger.balance < item.cost) return 'short';
  const next: JourneyLedger = { ...ledger, balance: ledger.balance - item.cost, unlocked: [...ledger.unlocked, id] };
  return isCosmeticSlot(item.kind) ? equip(next, id) : next;
}

/** Put on an owned cosmetic (a no-op for anything else). */
export function equip(ledger: JourneyLedger, id: UnlockId): JourneyLedger {
  const item = unlockDef(id);
  if (!isCosmeticSlot(item.kind) || !ledger.unlocked.includes(id) || ledger.equipped[item.kind] === id) return ledger;
  return { ...ledger, equipped: { ...ledger.equipped, [item.kind]: id } };
}
