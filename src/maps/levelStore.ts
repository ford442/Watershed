/**
 * levelStore — the bundled levels, out of the entry chunk (#680 D). ~45 kB of JSON that only a run
 * and three menu chunks read; the registry keeps what the menu needs and answers `levelData` from
 * here.
 *
 * On the page, `index.tsx` starts the load, App holds `bootReady` until it is in, and a menu chunk
 * that reads levels waits for it (`withLevels`), so every reader is synchronous. Node entries (the
 * headless harness, tests) and the Workshop import `levelsSync.ts` instead.
 *
 * One chunk, not one per map: the river router reads the whole campaign chain at a run's first step
 * (routingReach.ts), so the other maps' chunks would be fetched at the same moment anyway.
 */
import type { LevelData } from '../systems/map/MapSystem.types';
import type { MapRegistryId } from './registry';

/** An expedition's level is drawn as it is run (systems/expedition/): it ships with no file. */
export type BundledMapId = Exclude<MapRegistryId, 'expedition'>;
export type BundledLevels = Readonly<Record<BundledMapId, LevelData>>;

// run-state: cache — how to ask for the active run's own level, set once by the module that draws it
const liveLevels = new Map<MapRegistryId, () => LevelData>();

/** `mapId` has no shipped level: `read` answers with the active run's. */
export function provideLiveLevel(mapId: Exclude<MapRegistryId, BundledMapId>, read: () => LevelData): void {
  liveLevels.set(mapId, read);
}

// run-state: cache — the shipped data, the same for every run
let levels: BundledLevels | null = null;
// run-state: cache — the one fetch in flight
let pending: Promise<void> | null = null;
// run-state: cache — who is waiting for it
const listeners = new Set<() => void>();

export function provideLevels(next: BundledLevels): void {
  levels = next;
  for (const listener of listeners) listener();
}

export const levelsReady = (): boolean => levels !== null;

export function subscribeLevels(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Start (or join) the fetch. A failed one is forgotten, so the next call asks again. */
export function loadLevels(): Promise<void> {
  if (levels) return Promise.resolve();
  pending ??= import('./levels').then(
    (mod) => provideLevels(mod.BUNDLED_LEVELS),
    (error: unknown) => {
      pending = null;
      throw error;
    },
  );
  return pending;
}

/** A lazy chunk that reads levels as it renders: resolves once both are in. */
export const withLevels = <T,>(chunk: Promise<T>): Promise<T> => Promise.all([chunk, loadLevels()]).then(([mod]) => mod);

export function bundledLevel(mapId: MapRegistryId): LevelData {
  if (mapId === 'expedition') {
    const live = liveLevels.get(mapId);
    if (!live) throw new Error(`[levelStore] ${mapId}'s level was read before its runtime loaded`);
    return live();
  }
  if (!levels) throw new Error(`[levelStore] ${mapId}'s level was read before loadLevels() resolved`);
  return levels[mapId];
}
