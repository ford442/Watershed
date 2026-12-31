/**
 * useHarnessAutostart.ts — runs that start themselves once boot is ready,
 * skipping the menu, split out of App (#521 C1): `?replay=<ghost>` (the replay
 * smoke, shared ghosts), `?river=<id>` (the level editor's Play) and the
 * benchmark (`?bench=1`, src/bench/).
 *
 * Only the flag check lives in the entry chunk; what each run does is
 * `autostartRun.ts`, fetched behind its flag.
 */
import { useEffect, useRef } from 'react';
import type { MapRegistryId } from '../maps/registry';
import { getReplayGhostUrl } from '../input/scriptedRun';
import { editQuery, queryFlags } from '../config/queryFlags';
import type { StartRun } from '../ui/useGamePhase';

interface AutostartGame {
  handleStart: StartRun;
  handleQuit: () => void;
  selectedMapId: MapRegistryId;
}

export function useHarnessAutostart(game: AutostartGame, bootReady: boolean): void {
  // The run loads asynchronously; it starts with whatever handleStart is
  // current then (it is rebuilt as the menu state settles).
  const startedRef = useRef(false);
  const gameRef = useRef(game);
  useEffect(() => {
    gameRef.current = game;
  });
  useEffect(() => {
    const replayUrl = getReplayGhostUrl();
    const { river: riverId, bench } = queryFlags();
    if ((!replayUrl && !riverId && !bench) || !bootReady || startedRef.current) return;
    startedRef.current = true;
    if (bench) {
      void import('../bench/benchmark').then(({ startBenchmark }) =>
        startBenchmark({
          start: (mapId, options) => gameRef.current.handleStart(mapId, options),
          quit: () => gameRef.current.handleQuit(),
        }),
      ).catch((error: unknown) => {
        // Not precached: offline there is no benchmark, and this page has no menu to fall back to.
        console.warn('[bench] unavailable', error);
        editQuery((params) => params.delete('bench'));
        window.location.reload();
      });
      return;
    }
    void import('./autostartRun').then(({ autostartRun }) =>
      autostartRun({
        replayUrl,
        riverId,
        start: (mapId, options) => gameRef.current.handleStart(mapId, options),
        selectedMapId: () => gameRef.current.selectedMapId,
      }),
    );
  }, [bootReady]);
}
