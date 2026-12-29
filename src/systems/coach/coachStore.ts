/**
 * coachStore.ts — what the game has already taught on this device: how often each
 * tip has been shown, whether the First Descent offer was answered, and the
 * vehicles whose lessons are done. Versioned JSON under `watershed.coach`;
 * anything unreadable reads as a fresh profile. Options → "Show tips again"
 * forgets it all.
 */
import { storeGet, storeRemove, storeSet, type LazyStoreKey } from '../persistence/store';
import { isVehicleKind, type VehicleKind } from '../../vehicles/vehicleKind';

const VERSION = 1;
const KEY: LazyStoreKey = 'watershed.coach';

export interface CoachMemory {
  /** Times each tip has been shown. */
  readonly seen: Readonly<Record<string, number>>;
  /** The first-launch offer was taken or turned down. */
  readonly offered: boolean;
  /** Vehicles whose First Descent offer was taken or turned down. */
  readonly taught: ReadonlyArray<VehicleKind>;
}

const empty = (): CoachMemory => ({ seen: {}, offered: false, taught: [] });

// run-state: session — the device's saved data, parsed once per stored string
let cache: { raw: string | null; memory: CoachMemory } | null = null;
// run-state: session — the menu's subscription
const listeners = new Set<() => void>();

function parse(raw: string | null): CoachMemory {
  if (!raw) return empty();
  try {
    const data = JSON.parse(raw) as Record<string, unknown> | null;
    if (!data || data['v'] !== VERSION) return empty();
    const seen: Record<string, number> = {};
    const stored = data['seen'];
    if (stored && typeof stored === 'object') {
      for (const [id, n] of Object.entries(stored)) {
        if (typeof n === 'number' && Number.isFinite(n) && n > 0) seen[id] = Math.floor(n);
      }
    }
    const taught = Array.isArray(data['taught']) ? data['taught'].filter(isVehicleKind) : [];
    return { seen, offered: data['offered'] === true, taught };
  } catch {
    return empty();
  }
}

export function getCoachMemory(): CoachMemory {
  const raw = storeGet(KEY);
  if (!cache || cache.raw !== raw) cache = { raw, memory: parse(raw) };
  return cache.memory;
}

function save(memory: CoachMemory): void {
  storeSet(KEY, JSON.stringify({ v: VERSION, ...memory }));
  for (const listener of listeners) listener();
}

/** One more showing of `tip`. */
export function countTipShown(tip: string): void {
  const m = getCoachMemory();
  save({ ...m, seen: { ...m.seen, [tip]: (m.seen[tip] ?? 0) + 1 } });
}

export function tipShownCount(tip: string): number {
  return getCoachMemory().seen[tip] ?? 0;
}

/** The first-launch offer (and, with `vehicle`, that vehicle's) was answered. */
export function markOfferAnswered(vehicle: VehicleKind): void {
  const m = getCoachMemory();
  save({ ...m, offered: true, taught: m.taught.includes(vehicle) ? m.taught : [...m.taught, vehicle] });
}

export function resetCoachMemory(): void {
  storeRemove(KEY);
  for (const listener of listeners) listener();
}

export function subscribeCoachMemory(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
