/**
 * runRecordTap.ts — where a run's record is fed, with no recorder in the entry chunk (#642 A).
 *
 * The run calls these three at the moments a record needs (`initRunSession`, the score reset,
 * every sim sample). Each is a null check until a recorder installs itself
 * (`installRunRecorder` in RunRecorder.ts): a headless run that records, or the `?screenshot=1`
 * harness on the fixed clock (harness/runRecordHarness.ts). A player's page never loads one,
 * so it carries this file and nothing else of the run record.
 *
 * A recorder installed after a run began but before its first step starts that run's record
 * itself (RunRecorder.ts, `installRunRecorder`); one installed after the first step records
 * nothing for that run. A record never starts mid-run.
 */
import type { InputFrame } from '../../input/InputFrame';
import type { RunStepQuaternion } from './runStepLog';

export interface RunRecordHooks {
  /** `initRunSession`: a new run. */
  begin(): void;
  /** `resetScoreSystemState`: the run's start, or a respawn. */
  reset(): void;
  /** Every sim sample: the frame SimCore is about to step on, and the camera it will read. */
  frame(input: Readonly<InputFrame>, camera: RunStepQuaternion): void;
}

// run-state: session — the recorder's code, installed once by whoever loads it; each run's record lives in its own RunContext (RunRecorder.ts)
let hooks: RunRecordHooks | null = null;

export function setRunRecordHooks(next: RunRecordHooks | null): void {
  hooks = next;
}

export function tapRunBegin(): void {
  hooks?.begin();
}

export function tapRunReset(): void {
  hooks?.reset();
}

export function tapRunFrame(input: Readonly<InputFrame>, camera: RunStepQuaternion): void {
  hooks?.frame(input, camera);
}
