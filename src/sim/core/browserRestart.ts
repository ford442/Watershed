/**
 * browserRestart.ts — restart the page's run (#593, A.1).
 *
 * A restart used to be `location.reload()`. The run is a value now: drop the
 * browser run (every slot disposed, its input sources and event listeners with
 * it) and make a fresh one. The host re-attaches what it attached at mount
 * (`Experience`'s listener inits) by remounting under a new key — `useGamePhase`
 * owns that sequence; what outlives the scene follows the run by itself
 * (`systems/session/RunStoreBridge.ts`).
 */
import { getBrowserRun, liveRunCount, replaceBrowserRun, type Run } from './runScope';
import { runEvents } from '../../systems/events/GameEvents';

export interface RunFootprint {
  /** Runs alive in the process: a restart must leave it where it was. */
  liveRuns: number;
  /** Slots the browser run has made. */
  slots: number;
  /** Event listeners on the browser run's bus. */
  listeners: number;
}

export function runFootprint(run: Run = getBrowserRun()): RunFootprint {
  return {
    liveRuns: liveRunCount(),
    slots: run.slots.reduce<number>((n, v) => (v === undefined ? n : n + 1), 0),
    listeners: runEvents.peek(run)?.listenerCount() ?? 0,
  };
}

/** Dispose the browser run and make its replacement; returns the new run. */
export function restartBrowserRun(): Run {
  return replaceBrowserRun();
}

