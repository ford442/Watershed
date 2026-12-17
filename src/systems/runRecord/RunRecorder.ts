/**
 * RunRecorder.ts — the run's step log, recorded where the sim reads its input (#642 A.1).
 *
 * `sampleSimContext` (experience/simContextSample.ts) is the one function the page's
 * `<SimCoreTick />` and a headless step both call to hand SimCore its frame; it hands the same
 * frame and the camera's quaternion here, through runRecordTap.ts. So a page recording and a
 * headless recording are the same code reading the same values, which is what makes a page's
 * record re-runnable in Node.
 *
 * Not in the entry chunk: `installRunRecorder()` plugs it into the tap. A headless run installs
 * it (createHeadlessRun; `recordRun` arms it); on a page, the `?screenshot=1` harness does
 * (harness/runRecordHarness.ts), as the world mounts. A player's page never loads it.
 *
 * One record per run, on the fixed clock only. A record is a step log, and a step log is only
 * the run when one frame is one SimCore step, the SWE field steps on the main thread in frame
 * order, and the bed starts as built: a scripted or replay page (`stepScripted`, sweBackend's
 * `scripted-run`, no erosion store) and a headless run. A real-time page frame runs 0..5 steps
 * on a variable delta, its water on a worker, its bed carrying this device's erosion: it is not
 * armed (RUN_RECORD.md, "What a record cannot hold yet").
 *
 * Lifecycle, on the run's own calls (through the tap):
 *   - `initRunSession` → `beginRunRecordSession()`: the next reset starts a record, if armed
 *     (`armRunRecording`, default: the page is on the fixed clock — `isScriptedInputMode()`).
 *   - `resetScoreSystemState` → `noteRunReset()`: the first after a session start begins the
 *     record; a later one is the wipeout screen's respawn (the same call), kept as a mark at the
 *     step it came before so the verifier respawns there too. A reset before any step (a React
 *     strict-mode double effect) just restarts the empty record.
 *   - every sim frame → `recordRunFrame(...)`.
 *
 * The finish is the first frame that samples `isJourneyComplete`: the steps taken before it.
 */
import type { InputFrame } from '../../input/InputFrame';
import { isScriptedInputMode } from '../../input/scriptedRun';
import { runSimCore } from '../../sim/core/SimCore';
import { defineRunState } from '../../sim/core/runScope';
import { useGameStore } from '../GameState';
import { getRunSession } from '../journey/runSession';
import { setRunRecordHooks } from './runRecordTap';
import {
  appendRunStep,
  clearRunStepLog,
  createRunStepLog,
  snapshotRunStepLog,
  type RunStepLog,
  type RunStepQuaternion,
} from './runStepLog';

const runRecord = defineRunState('run-record', () => ({
  /** null: the page's default (record on the fixed clock); a headless run arms itself. */
  armed: null as boolean | null,
  /** A session started and its first reset has not come yet. */
  pendingStart: false,
  recording: false,
  log: createRunStepLog(),
  /** Steps recorded when each respawn ran. */
  respawns: [] as number[],
  /** Steps recorded when the finish was first sampled. */
  finishStep: null as number | null,
  /** The log hit RUN_RECORD_MAX_FRAMES and stopped. */
  truncated: false,
}));

/** What a record holds right now (a copy: the run keeps recording into its own). */
export interface RunRecording {
  steps: RunStepLog;
  respawns: number[];
  finishStep: number | null;
  truncated: boolean;
}

/**
 * Plug the recorder into the run's tap (runRecordTap.ts); every run in this realm feeds it from
 * now. The finish flag is the active run's store, read at the sample as SimCoreTick reads it.
 *
 * Installed into a run already under way: a page's harness loads as the world mounts, after
 * Start ran `initRunSession`. If that run has not taken a step, it is still at its start, and
 * its record starts here (a reset still to come only restarts the empty record). Once it has
 * stepped, it is too late: that run records nothing, and the next one records whole.
 */
export function installRunRecorder(): void {
  setRunRecordHooks({
    begin: beginRunRecordSession,
    reset: noteRunReset,
    frame: (input, camera) => recordRunFrame(input, camera, useGameStore.getState().isJourneyComplete),
  });
  if (getRunSession() !== null && runSimCore().ctx.stepIndex === 0) {
    beginRunRecordSession();
    noteRunReset();
  }
}

/** Arm (or disarm) recording for this run's next session; null restores the page default. */
export function armRunRecording(on: boolean | null): void {
  runRecord().armed = on;
}

/** `initRunSession`: a new run. Its first reset starts the record when recording is armed. */
export function beginRunRecordSession(): void {
  const rec = runRecord();
  rec.recording = false;
  clearRunStepLog(rec.log);
  rec.respawns = [];
  rec.finishStep = null;
  rec.truncated = false;
  rec.pendingStart = rec.armed ?? isScriptedInputMode();
}

/** `resetScoreSystemState`: the run's start, or (mid-record) a respawn. */
export function noteRunReset(): void {
  const rec = runRecord();
  if (rec.pendingStart || (rec.recording && rec.log.frames === 0)) {
    rec.pendingStart = false;
    rec.recording = true;
    clearRunStepLog(rec.log);
    rec.respawns = [];
    rec.finishStep = null;
    rec.truncated = false;
    return;
  }
  if (rec.recording) rec.respawns.push(rec.log.frames);
}

/** Every sim frame, at the sample: the frame SimCore is about to step on. */
export function recordRunFrame(input: Readonly<InputFrame>, camera: RunStepQuaternion, journeyComplete: boolean): void {
  const rec = runRecord();
  if (!rec.recording) return;
  if (journeyComplete && rec.finishStep === null) rec.finishStep = rec.log.frames;
  if (!appendRunStep(rec.log, input, camera)) {
    rec.recording = false;
    rec.truncated = true;
  }
}

/**
 * The record so far, or null when this run has none. `journeyCompleteNow`: the store's flag at
 * the call, for a finish in the last frame stepped (no later frame sampled it yet).
 */
export function getRunRecording(journeyCompleteNow: boolean): RunRecording | null {
  const rec = runRecord();
  if (!rec.recording && rec.log.frames === 0) return null;
  return {
    steps: snapshotRunStepLog(rec.log),
    respawns: [...rec.respawns],
    finishStep: rec.finishStep ?? (journeyCompleteNow ? rec.log.frames : null),
    truncated: rec.truncated,
  };
}
