/**
 * runFinish.ts — commit the timed PB (ghost + splits) when a run finishes,
 * and snapshot enough of the "before" state for the results screen to diff
 * this run's splits against the PB that stood *before* this run.
 *
 * "Finish" means the journey-complete transition (setJourneyComplete()),
 * which only fires once per run — either a single map's finish line or a
 * campaign's final map (see TrackManager / useExperienceWorld). Wipeout never
 * calls this: a DNF never sets a time PB, though its splits recorded so far
 * are still readable from SplitRecorder for the results screen's DNF row.
 *
 * commitTimedFinish() is called synchronously at the setJourneyComplete()
 * call sites — before the Zustand flip — not from a useEffect reacting to it.
 * PersistenceSystem's cache isn't observed by React, so a component that
 * renders on isJourneyComplete=true and reads getRunBest() would otherwise
 * race an effect-based commit and could see stale (pre-commit) data on its
 * first paint. Committing before the flip removes the race entirely.
 */

import { getGhostElapsedMs, persistGhostRecording } from './GhostRecorder';
import { getRecordedSplits } from './SplitRecorder';
import { getRunBest } from '../persistence/PersistenceSystem';
import type { RunSplitEntry } from './ghostCodec';
import { currentRunFairness } from './raceFairness';
import { gameEvents } from '../events/GameEvents';
import { defineRunState } from '../../sim/core/runScope';
import { queueFinishStones } from '../journey/finishStones';
import { queueFinishHistory } from '../history/historyBoot';

export interface RunFinishSummary {
  runKey: string;
  timeMs: number;
  splits: RunSplitEntry[];
  isNewPB: boolean;
  /** PB time/splits as they stood immediately before this run's commit. */
  previousBestTimeMs?: number | undefined;
  previousSplits?: RunSplitEntry[] | undefined;
}

const finishState = defineRunState('run-finish', () => ({
  lastFinishSummary: null as RunFinishSummary | null,
  committedForRun: false,
  listenerAttached: false,
}));

/**
 * Idempotent per run — safe to call more than once (e.g. re-entrant callers).
 * `mapId`: the map that finished, for its River Stones (#611; absent = none banked).
 */
export function commitTimedFinish(runKey: string, mapId?: string): RunFinishSummary | null {
  const rf = finishState();
  if (rf.committedForRun) return rf.lastFinishSummary;
  rf.committedForRun = true;

  const splits = getRecordedSplits();
  const before = getRunBest(runKey);
  // Captured before the PB commit below, so a gold split is against the PB that stood.
  if (mapId) queueFinishStones(mapId, splits, before.splits ?? null);

  const timeMs = getGhostElapsedMs();
  if (timeMs <= 0) {
    rf.lastFinishSummary = null;
    return null;
  }

  // A finish is a history entry whether or not it is a PB (mapId absent: nothing to file it under).
  if (mapId) queueFinishHistory(mapId, timeMs, splits);

  const { launchHour, hydroEventHash } = currentRunFairness();
  const isNewPB = persistGhostRecording(runKey, timeMs, splits, { launchHour, hydroEventHash });

  rf.lastFinishSummary = {
    runKey,
    timeMs,
    splits,
    isNewPB,
    previousBestTimeMs: before.bestTimeMs,
    previousSplits: before.splits,
  };
  return rf.lastFinishSummary;
}

/** The most recent commit's snapshot, for the results screen. Null before any finish. */
export function getLastFinishSummary(): RunFinishSummary | null {
  const rf = finishState();
  return rf.lastFinishSummary;
}


/** Wire `watershed-run-reset` → re-arm commitTimedFinish (call once at app boot). */
export function initRunFinishListener(): void {
  const rf = finishState();
  if (rf.listenerAttached) return;
  rf.listenerAttached = true;
  gameEvents.on('watershed-run-reset', () => {
    rf.committedForRun = false;
    rf.lastFinishSummary = null;
  });
}
