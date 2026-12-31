/**
 * expeditionRules.ts — what a wipeout costs on an expedition (#684 B). Registered with the run by
 * the page and by a headless run alike, as portageRules.ts is.
 */
import type { Run } from '../sim/core/runScope';
import { chargeWipeout } from '../systems/expedition/expeditionSimSystem';
import { runGameStore } from '../systems/GameState';

/** Listen on `run`; returns what stops it. */
export function listenForExpedition(run: Run): () => void {
  return runGameStore(run).hook.subscribe((state, before) => {
    if (state.isWipeout && !before.isWipeout) chargeWipeout(run);
  });
}
