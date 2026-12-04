/**
 * swStatus.ts — what the service worker has to tell the player (#597 E.2). Part of the
 * lazy registration chunk: serviceWorker.ts writes it, the update toast reads it.
 *
 *   needRefresh  — a new version installed and waits; the toast offers a reload.
 *   offlineReady — the first install finished: the game now boots offline.
 */
import { useSyncExternalStore } from 'react';

export interface SwStatus {
  needRefresh: boolean;
  offlineReady: boolean;
}

const IDLE: SwStatus = Object.freeze({ needRefresh: false, offlineReady: false });

// run-state: session — one page, one service worker
let status: SwStatus = IDLE;
// run-state: session — subscribers of the toast
const listeners = new Set<() => void>();
// run-state: session — set by the registration chunk once it has an update to apply
let applyUpdate: (() => Promise<void>) | null = null;

export function getSwStatus(): SwStatus {
  return status;
}

export function setSwStatus(patch: Partial<SwStatus>): void {
  status = { ...status, ...patch };
  for (const listener of listeners) listener();
}

export function subscribeSwStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSwStatus(): SwStatus {
  return useSyncExternalStore(subscribeSwStatus, getSwStatus, getSwStatus);
}

export function setSwUpdater(update: (() => Promise<void>) | null): void {
  applyUpdate = update;
}

/** Activate the waiting worker and reload onto it. */
export function applySwUpdate(): Promise<void> {
  return applyUpdate ? applyUpdate() : Promise.resolve();
}

/** Test helper. */
export function resetSwStatusForTests(): void {
  status = IDLE;
  applyUpdate = null;
  listeners.clear();
}
