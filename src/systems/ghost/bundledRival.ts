/**
 * bundledRival.ts — the racer pilot's ghost, shipped with the build (B.1).
 *
 * `pnpm campaign` runs the racer pilot over every map × vehicle at the default
 * launch hour; `node scripts/pack-rivals.mjs` deflates those `.wsghost` files
 * into `public/rivals/<map>-<vehicle>.wsghost.z` (precached, a few tens of kB each).
 * With no personal best and no rival the player picked, that ghost is the rival —
 * judged by the same fairness comparison as any other (hour, hydro hash,
 * conditions, assists), so a different launch hour withholds it with the usual
 * banner. It is never written to the save: the player's own rival always wins.
 */

import { importGhostFromJson, type WsGhostFile } from './ghostExport';
import type { VehicleKind } from '../../vehicles/vehicleKind';


/** Launch hour the bundled ghosts were recorded at (the default launch hour). */
export const BUNDLED_RIVAL_HOUR = 6;

export function bundledRivalUrl(mapId: string, vehicle: VehicleKind, base = '/'): string {
  return `${base}rivals/${mapId}-${vehicle}.wsghost.z`;
}

// run-state: cache — the shipped files, immutable per build; shared by every run on the page
const cache = new Map<string, WsGhostFile | null>();
// run-state: cache — fetches in flight for that cache
const inflight = new Map<string, Promise<void>>();
// run-state: session — the page's ghost replayers
const listeners = new Set<() => void>();
// run-state: session — bumps when the cache changes
let version = 0;

const keyOf = (mapId: string, vehicle: VehicleKind) => `${mapId}/${vehicle}`;

/** The loaded bundled rival, or null (not loaded yet, absent, or not a fair racer file). */
export function getBundledRival(mapId: string, vehicle: VehicleKind): WsGhostFile | null {
  return cache.get(keyOf(mapId, vehicle)) ?? null;
}

export function subscribeBundledRival(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function bundledRivalVersion(): number {
  return version;
}

/** A bundled rival must be this map's, unassisted, and carry the hour it was recorded at. */
export function isUsableBundledRival(file: WsGhostFile, mapId: string): boolean {
  return file.mapId === mapId && !file.assists && file.launchHour === BUNDLED_RIVAL_HOUR && file.timeMs > 0;
}

/** Fetch + inflate + validate once per map × vehicle. Never throws; absence is fine. */
export function ensureBundledRival(
  mapId: string,
  vehicle: VehicleKind,
  fetchImpl: typeof fetch = fetch,
  base: string = import.meta.env.BASE_URL,
): Promise<void> {
  const key = keyOf(mapId, vehicle);
  if (cache.has(key)) return Promise.resolve();
  const running = inflight.get(key);
  if (running) return running;
  const job = (async () => {
    let file: WsGhostFile | null = null;
    try {
      const res = await fetchImpl(bundledRivalUrl(mapId, vehicle, base));
      if (res.ok) {
        const { inflateSync, strFromU8 } = await import('fflate');
        const json = strFromU8(inflateSync(new Uint8Array(await res.arrayBuffer())));
        const parsed = importGhostFromJson(json, mapId);
        if (parsed.ok && isUsableBundledRival(parsed.file, mapId)) file = parsed.file;
      }
    } catch {
      file = null;
    }
    cache.set(key, file);
    inflight.delete(key);
    version += 1;
    for (const fn of [...listeners]) fn();
  })();
  inflight.set(key, job);
  return job;
}

export function resetBundledRivalsForTests(): void {
  cache.clear();
  inflight.clear();
  listeners.clear();
  version = 0;
}
