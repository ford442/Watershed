/**
 * restartRun.ts — the page's run, replaced (A.1).
 *
 * Drops the browser run (`restartBrowserRun`: every slot, listener and input
 * source with it) and carries over what is the player's, not the run's: the
 * graphics settings the boot negotiated and the adaptive render scale, both
 * mirrored in the run's game store.
 */
import { restartBrowserRun } from '../sim/core/browserRestart';
import { useGameStore } from '../systems/GameState';

export function restartRun(): void {
  const { settings, renderScale } = useGameStore.getState();
  restartBrowserRun();
  const next = useGameStore.getState();
  next.setSettings(settings);
  useGameStore.setState({ renderScale });
}
