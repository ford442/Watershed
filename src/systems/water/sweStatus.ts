/**
 * sweStatus.ts — whether the SWE field runs and on which grid, for the debug panel.
 *
 * WaterForceSystem publishes it when it installs or drops a grid (never per frame).
 */

export interface SWEStatus {
  /** The field currently runs (quality-gated, and off when its stepper failed). */
  readonly enabled: boolean;
  /** Active grid and backend, e.g. '48x32 wasm-worker'; null when it is off. */
  readonly grid: string | null;
}

const OFF: SWEStatus = { enabled: false, grid: null };

// run-state: session — the page's live water grid, for the debug panel
let status: SWEStatus = OFF;
// run-state: session — the page's live water grid, for the debug panel
const listeners = new Set<() => void>();

export function setSWEStatus(enabled: boolean, grid: string | null): void {
  const next = enabled ? { enabled, grid } : OFF;
  // Reference equality drives useSyncExternalStore.
  if (next.enabled === status.enabled && next.grid === status.grid) return;
  status = next;
  for (const listener of listeners) listener();
}

export function getSWEStatus(): SWEStatus {
  return status;
}

export function subscribeSWEStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
