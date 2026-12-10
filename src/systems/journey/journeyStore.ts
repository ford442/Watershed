/**
 * journeyStore.ts — the live River Stones ledger (#611 A).
 *
 * Module state over the device store (`STORE_KEYS.journey`), loaded on first
 * read: a device with no ledger is migrated from its save (journeyLedger.ts).
 * Every change saves at once (the ledger is a few hundred bytes) and tells the
 * scene's cosmetics reader and the screens subscribed here.
 *
 * Lazy: only the Journey screen and the finish award import it, so the ledger's
 * rules never ride the entry (cosmeticsRuntime.ts is the boot-path reader).
 */
import { dailyDateKey } from '../daily/dailyRiver';
import { getCompletedMaps } from '../persistence/PersistenceSystem';
import { STORE_KEYS, storeGet, storeSet } from '../persistence/store';
import { refreshCosmetics } from './cosmeticsRuntime';
import {
  applyAward,
  equip,
  loadLedger,
  purchase,
  type AwardMeta,
  type JourneyLedger,
  type UnlockRefusal,
} from './journeyLedger';
import type { StoneAward } from './stones';
import type { UnlockId } from './unlocks';

/** The award a finish just banked, for the results screen. */
export interface BankedAward {
  readonly map: string;
  readonly award: StoneAward;
  readonly balance: number;
}

// run-state: session — the device's ledger outlives every run
let ledger: JourneyLedger | null = null;
// run-state: session — screens subscribed to the ledger
const listeners = new Set<() => void>();

export function getLedger(): JourneyLedger {
  if (!ledger) {
    const loaded = loadLedger(storeGet(STORE_KEYS.journey), getCompletedMaps(), dailyDateKey());
    ledger = loaded.ledger;
    if (loaded.migrated) save(ledger);
  }
  return ledger;
}

function save(next: JourneyLedger): void {
  storeSet(STORE_KEYS.journey, JSON.stringify(next));
}

function commit(next: JourneyLedger): void {
  ledger = next;
  save(next);
  refreshCosmetics();
  for (const listener of listeners) listener();
}

export function subscribeLedger(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Bank a run's award. */
export function bankAward(award: StoneAward, meta: AwardMeta): BankedAward {
  const next = applyAward(getLedger(), award, meta);
  commit(next);
  return { map: meta.map, award, balance: next.balance };
}

/** Buy `id`; the refusal when it cannot be bought. */
export function buyUnlock(id: UnlockId): UnlockRefusal | null {
  const result = purchase(getLedger(), id);
  if (typeof result === 'string') return result;
  commit(result);
  return null;
}

export function equipCosmetic(id: UnlockId): void {
  const before = getLedger();
  const next = equip(before, id);
  if (next !== before) commit(next);
}

/** Test seam: forget the loaded ledger. */
export function resetJourneyStoreForTests(): void {
  ledger = null;
  listeners.clear();
}
