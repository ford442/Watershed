/**
 * cosmeticsRuntime.ts — what the player has equipped and unlocked, for the
 * scene and the menu (#611 A). The boot-path half of the Journey: it reads the
 * saved ledger's `equipped` / `unlocked` straight out of the device store and
 * nothing else, so the ledger's rules (journeyLedger.ts, journeyStore.ts) stay in
 * the lazy Journey chunks. journeyStore calls `refreshCosmetics()` after every
 * change; readers poll (`getEquippedCosmetic` per frame is a map read) or
 * subscribe.
 *
 * Never read by the sim: a cosmetic must not reach a balance baseline
 * (scripts/check-dependency-direction.mjs keeps this module out of the headless closure).
 */
import { STORE_KEYS, storeGet } from '../persistence/store';

export type EquipSlot = 'raftSkin' | 'paddle' | 'sky';

interface CosmeticsSnapshot {
  equipped: Partial<Record<EquipSlot, string>>;
  unlocked: ReadonlySet<string>;
}

// run-state: session — the device's saved cosmetics outlive every run
let snapshot: CosmeticsSnapshot | null = null;
// run-state: session — menu / scene subscribers
const listeners = new Set<() => void>();

function readSnapshot(): CosmeticsSnapshot {
  const out: CosmeticsSnapshot = { equipped: {}, unlocked: new Set() };
  const raw = storeGet(STORE_KEYS.journey);
  if (!raw) return out;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return out;
    const { equipped, unlocked } = parsed as { equipped?: unknown; unlocked?: unknown };
    const owned = new Set(Array.isArray(unlocked) ? unlocked.filter((id): id is string => typeof id === 'string') : []);
    out.unlocked = owned;
    if (equipped && typeof equipped === 'object') {
      for (const slot of ['raftSkin', 'paddle', 'sky'] as const) {
        const id = (equipped as Record<string, unknown>)[slot];
        // Only an owned cosmetic of that slot's family counts.
        if (typeof id === 'string' && id.startsWith(`${slot}.`) && owned.has(id)) out.equipped[slot] = id;
      }
    }
  } catch {
    // A ledger that does not parse equips nothing (journeyStore rebuilds it on the next open).
  }
  return out;
}

function current(): CosmeticsSnapshot {
  snapshot ??= readSnapshot();
  return snapshot;
}

/** The equipped unlock id for `slot`, or null for the slot's default look. */
export function getEquippedCosmetic(slot: EquipSlot): string | null {
  return current().equipped[slot] ?? null;
}

/** Whether `id` (an unlocks.ts id) is owned on this device. */
export function hasUnlock(id: string): boolean {
  return current().unlocked.has(id);
}

/** Re-read the saved ledger (journeyStore, after a change) and tell the readers. */
export function refreshCosmetics(): void {
  snapshot = readSnapshot();
  for (const listener of listeners) listener();
}

export function subscribeCosmetics(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test seam: forget the cached snapshot. */
export function resetCosmeticsForTests(): void {
  snapshot = null;
  listeners.clear();
}
