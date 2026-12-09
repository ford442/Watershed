/**
 * glslEscapeHatch.ts — the counter behind the one-release GLSL escape hatch (#609).
 *
 * TSL is the default material backend. The legacy GLSL path stays reachable for
 * one release (`?material=glsl`, the debug panel's GLSL button) and as the last
 * fallback when no node renderer starts. Deleting it is only safe once nobody
 * needs it, so every boot that ends up on GLSL is counted here, by reason, on
 * the device (the game has no remote telemetry). The debug panel shows the
 * tally and `window.__watershed.glslEscapeHatch()` returns it.
 *
 * A session counts once: a Canvas remount (context loss, quality-key change)
 * of a GLSL session is the same use of the hatch.
 */
import type { MaterialBackendReason } from './materialBackend';
import { STORE_KEYS, storeGet, storeSet } from '../systems/persistence/store';
import { wallClockEpochMs } from '../utils/wallClock';

/** Why a boot ended up on GLSL: the reasons `resolveMaterialBackend` gives a glsl decision. */
export type GlslBootReason = Extract<
  MaterialBackendReason,
  'query-glsl' | 'stored-glsl' | 'unsupported' | 'renderer-fallback'
>;

export interface GlslEscapeHatchTally {
  /** GLSL sessions on this device since the counter shipped. */
  total: number;
  byReason: Partial<Record<GlslBootReason, number>>;
  /** Epoch ms and reason of the most recent GLSL session, or null. */
  lastAt: number | null;
  lastReason: GlslBootReason | null;
}

const EMPTY: GlslEscapeHatchTally = { total: 0, byReason: {}, lastAt: null, lastReason: null };
const REASONS: ReadonlySet<string> = new Set<GlslBootReason>([
  'query-glsl',
  'stored-glsl',
  'unsupported',
  'renderer-fallback',
]);

export function isGlslBootReason(reason: string): reason is GlslBootReason {
  return REASONS.has(reason);
}

let countedThisSession = false;

/** The stored tally (an empty one when absent or unreadable). */
export function readGlslEscapeHatch(): GlslEscapeHatchTally {
  const raw = storeGet(STORE_KEYS.glslEscapeHatch);
  if (!raw) return { ...EMPTY, byReason: {} };
  try {
    const parsed = JSON.parse(raw) as Partial<GlslEscapeHatchTally>;
    const byReason: Partial<Record<GlslBootReason, number>> = {};
    for (const [reason, count] of Object.entries(parsed.byReason ?? {})) {
      if (isGlslBootReason(reason) && typeof count === 'number' && count > 0) byReason[reason] = count;
    }
    return {
      total: typeof parsed.total === 'number' && parsed.total > 0 ? parsed.total : 0,
      byReason,
      lastAt: typeof parsed.lastAt === 'number' ? parsed.lastAt : null,
      lastReason: parsed.lastReason && isGlslBootReason(parsed.lastReason) ? parsed.lastReason : null,
    };
  } catch {
    return { ...EMPTY, byReason: {} };
  }
}

/**
 * Count this session's GLSL boot. Idempotent per page load; never throws (the
 * store keeps a refused write in memory).
 */
export function recordGlslBoot(reason: GlslBootReason): GlslEscapeHatchTally {
  const tally = readGlslEscapeHatch();
  if (countedThisSession) return tally;
  countedThisSession = true;
  const next: GlslEscapeHatchTally = {
    total: tally.total + 1,
    byReason: { ...tally.byReason, [reason]: (tally.byReason[reason] ?? 0) + 1 },
    lastAt: wallClockEpochMs(),
    lastReason: reason,
  };
  storeSet(STORE_KEYS.glslEscapeHatch, JSON.stringify(next));
  return next;
}

/** Test seam: count the next call again. */
export function resetGlslEscapeHatchSession(): void {
  countedThisSession = false;
}
