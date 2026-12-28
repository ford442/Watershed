/**
 * RunStoreBridge.ts — what joins the page, which outlives every run, to the run
 * it is on (#658 A).
 *
 * A run is a value and a restart replaces it, so anything on the page that
 * subscribed to a run's store or bus would go on listening to the disposed one.
 * Two ways across, both over `onRunReplaced` (runScope):
 *
 *   - React: `useActiveRun()`. `useGameStore(selector)` is built on it, so every
 *     subscriber re-renders when the run is replaced and binds to the new store;
 *   - everything else that lives as long as the page: `followRun(bind)`.
 *
 * A subscriber mounted under `runEpoch` (the scene) needs neither: it unmounts
 * with its run.
 */
import { useSyncExternalStore } from 'react';
import { activeRun, onRunReplaced, type Run } from '../../sim/core/runScope';

/** The run the page is on. Re-renders the caller when it is replaced. */
export function useActiveRun(): Run {
  return useSyncExternalStore(onRunReplaced, activeRun, activeRun);
}

/**
 * Bind to the active run now, and again to every run that replaces it. `bind`
 * subscribes on the run it is handed and returns its unsubscribe.
 */
export function followRun(bind: (run: Run) => () => void): () => void {
  let off = bind(activeRun());
  const stop = onRunReplaced((run) => {
    off();
    off = bind(run);
  });
  return () => {
    stop();
    off();
  };
}
