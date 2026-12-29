/**
 * lessonRun.ts — the run's lesson, as the rest of the game sees it.
 *
 * The stepper (lessonRuntime.ts, lazy) writes this slot; the HUD reads the view, the water material
 * the forced tint, the kayak and swimmer systems take a bail, and the finish reads the tally. On
 * the boot path, so it holds no logic.
 */
import { defineRunState, type Run } from '../../sim/core/runScope';
import type { LessonDefinition } from './lessonTypes';

export interface LessonView {
  /** The beat that is up; null while waiting for its segment, and after the last. */
  lesson: LessonDefinition | null;
  /** Beats passed (done or skipped). */
  index: number;
  total: number;
  skipped: number;
  /** The active beat's progress, 0–1. */
  progress: number;
  /** Times the player has been carried back on this beat. */
  attempts: number;
  /** Out on purpose, not yet back. */
  bailed: boolean;
  /** Every beat is passed. */
  complete: boolean;
  /** Bumps when anything above but `progress` changes. */
  version: number;
  /** The run the view belongs to (RunSessionSnapshot.runId). */
  runId: number | null;
}

const slot = defineRunState('lessons', () => ({
  view: {
    lesson: null,
    index: 0,
    total: 0,
    skipped: 0,
    progress: 0,
    attempts: 0,
    bailed: false,
    complete: false,
    version: 0,
    runId: null,
  } as LessonView,
  bailRequested: false,
}));

/** The live view (one object per run; poll it, never keep a copy of its fields across frames). */
export function getLessonView(run?: Run): Readonly<LessonView> {
  return slot(run).view;
}

/** The stepper's write access. */
export function writableLessonView(run?: Run): LessonView {
  return slot(run).view;
}

/** Whether the beat that is up forces the "read the water" tint on. */
export function isLessonReadWater(run?: Run): boolean {
  return slot(run).view.lesson?.readWater === true;
}

/** Ask a floating vehicle to put the player out (the stepper, on a bail beat). */
export function requestLessonBail(run?: Run): void {
  slot(run).bailRequested = true;
}

/** Take the pending bail: the vehicle that can act on it calls this in its step. */
export function takeLessonBail(run?: Run): boolean {
  const s = slot(run);
  const requested = s.bailRequested;
  s.bailRequested = false;
  return requested;
}

/** How the run's lessons stand, for the finish (null = the run had none). */
export function getLessonTally(run?: Run): { total: number; skipped: number; learned: boolean } | null {
  const v = slot(run).view;
  if (v.total === 0) return null;
  return { total: v.total, skipped: v.skipped, learned: v.complete && v.skipped === 0 };
}
