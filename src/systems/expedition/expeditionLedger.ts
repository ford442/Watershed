/**
 * expeditionLedger.ts — how deep this device has been (#684 B). Versioned JSON under
 * `watershed.expedition`, by run key (`expedition~v1:<seed>`): a new generator, an assisted run and
 * a vehicle with a class of its own each keep their own depths, as every other best does, and none
 * of them is in the campaign's save. Anything unreadable reads as a player who has not been.
 */
import { storeGet, storeSet, type LazyStoreKey } from '../persistence/store';

const VERSION = 1;
const KEY: LazyStoreKey = 'watershed.expedition';
/** Rivers remembered one by one; the oldest are forgotten, the best depth never is. */
const RIVERS_KEPT = 40;

export interface DepthRecord {
  depth: number;
  seed: number;
}

interface Ledger {
  /** The deepest run of each class (a run key without its seed). */
  best: Record<string, DepthRecord>;
  /** The deepest run of each river, latest last. */
  rivers: Array<{ key: string; depth: number }>;
}

const empty = (): Ledger => ({ best: {}, rivers: [] });
const isDepth = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0;

function read(): Ledger {
  const raw = storeGet(KEY);
  if (!raw) return empty();
  try {
    const data = JSON.parse(raw) as { v?: unknown; best?: Record<string, Partial<DepthRecord>>; rivers?: unknown };
    if (data?.v !== VERSION) return empty();
    const ledger = empty();
    for (const [key, record] of Object.entries(data.best ?? {})) {
      if (isDepth(record?.depth) && Number.isInteger(record.seed)) ledger.best[key] = { depth: record.depth, seed: record.seed as number };
    }
    for (const river of Array.isArray(data.rivers) ? (data.rivers as Array<Partial<Ledger['rivers'][number]>>) : []) {
      if (typeof river?.key === 'string' && isDepth(river.depth)) ledger.rivers.push({ key: river.key, depth: river.depth });
    }
    return ledger;
  } catch {
    return empty();
  }
}

/** `expedition~v1:12345` → its class and its seed. */
function split(runKey: string): { of: string; seed: number } {
  const at = runKey.lastIndexOf(':');
  return { of: runKey.slice(0, at), seed: Number(runKey.slice(at + 1)) };
}

/** The deepest run of `runKey`'s class on any river, or null. */
export function getBestDepth(runKey: string): DepthRecord | null {
  return read().best[split(runKey).of] ?? null;
}

/** The deepest run of this very river, or null. */
export function getRiverDepth(runKey: string): number | null {
  return read().rivers.find((river) => river.key === runKey)?.depth ?? null;
}

/** A run of `runKey` is `depth` deep. Written as it gets there, so a run left early counts. */
export function recordDepth(runKey: string, depth: number): void {
  const ledger = read();
  const { of, seed } = split(runKey);
  const known = ledger.rivers.find((river) => river.key === runKey)?.depth ?? 0;
  ledger.rivers = [...ledger.rivers.filter((river) => river.key !== runKey), { key: runKey, depth: Math.max(known, depth) }].slice(-RIVERS_KEPT);
  if (depth > (ledger.best[of]?.depth ?? 0)) ledger.best[of] = { depth, seed };
  storeSet(KEY, JSON.stringify({ v: VERSION, ...ledger }));
}
