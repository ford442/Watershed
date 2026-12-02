/**
 * SplitRecorder.ts — checkpoint split telemetry for the active timed run.
 *
 * Listens for `segment-enter` and records one split per segment (first entry
 * wins — re-entering a segment, e.g. after a checkpoint respawn, never
 * overwrites it). A split's `tMs` is read off the ghost recorder's own sample
 * clock (see GhostRecorder.getGhostElapsedMs), so it always lines up with the
 * ghost pose recorded at that instant — no separate wall-clock timer to drift.
 */

import { getGhostElapsedMs, isGhostRecording } from './GhostRecorder';
import type { RunSplitEntry } from './ghostCodec';
import { useGameStore } from '../GameState';
import { getRunBest } from '../persistence/PersistenceSystem';
import { getActiveRunKey } from '../../utils/runContext';
import { gameEvents } from '../events/GameEvents';
import { currentSweChecksum } from '../water/sweChecksum';
import { defineRunState } from '../../sim/core/runScope';

const splitRec = defineRunState('split-recorder', () => ({
  splits: [] as RunSplitEntry[],
  splitChecksums: [] as (string | null)[],
  recordedSegments: new Set<number>(),
  nextDeltaId: 0,
  listenerAttached: false,
}));
/** SWE state checksum at each split (null where the field was off) — a replay check, never persisted. */

/** Record a checkpoint split for `segmentIndex`, if one hasn't been recorded yet this run. */
export function recordSplit(segmentIndex: number, speed: number): RunSplitEntry | null {
  const rec = splitRec();
  if (!isGhostRecording()) return null;
  if (rec.recordedSegments.has(segmentIndex)) return null;

  rec.recordedSegments.add(segmentIndex);
  const entry: RunSplitEntry = {
    segmentIndex,
    tMs: getGhostElapsedMs(),
    speed,
  };
  rec.splits.push(entry);
  rec.splitChecksums.push(currentSweChecksum());
  publishSplitDelta(entry);
  return entry;
}

/** Flash the HUD delta (this split vs the PB ghost's split at the same segment). */
function publishSplitDelta(entry: RunSplitEntry): void {
  const rec = splitRec();
  const pbSplit = getRunBest(getActiveRunKey()).splits?.find(
    (s) => s.segmentIndex === entry.segmentIndex,
  );
  if (!pbSplit) return;

  rec.nextDeltaId += 1;
  useGameStore.getState().setLastSplitDelta({
    deltaSeconds: (entry.tMs - pbSplit.tMs) / 1000,
    id: rec.nextDeltaId,
  });
}

/** Splits recorded so far this run, in checkpoint order. */
export function getRecordedSplits(): RunSplitEntry[] {
  const rec = splitRec();
  return [...rec.splits];
}

/** SWE checksums taken at each recorded split, aligned with getRecordedSplits(). */
export function getRecordedSplitChecksums(): (string | null)[] {
  const rec = splitRec();
  return [...rec.splitChecksums];
}

export function resetSplitRecording(): void {
  const rec = splitRec();
  rec.splits = [];
  rec.splitChecksums = [];
  rec.recordedSegments = new Set();
}


/** Wire `segment-enter` / `watershed-run-reset` → split recording (call once at app boot). */
export function initSplitRecordingListener(): void {
  const rec = splitRec();
  if (rec.listenerAttached) return;
  rec.listenerAttached = true;

  gameEvents.on('segment-enter', (detail) => {
    recordSplit(detail.segmentIndex, useGameStore.getState().currentSpeed);
  });
  gameEvents.on('watershed-run-reset', () => {
    resetSplitRecording();
  });
}
