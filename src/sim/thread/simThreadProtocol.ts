/**
 * simThreadProtocol — the channel of the one-sim-thread spike (`?simThread=1`, #661 A).
 *
 * The page and the sim worker share a MessagePort of their own, apart from the worker's
 * other commands. One row of doubles goes round it per render frame: the page writes the
 * input half and transfers it, the worker steps that much time, writes the reply half over
 * the same buffer and transfers it back. Nothing is allocated per frame, and a reply names
 * the input it answers.
 *
 * The first eleven fields are `RunStepField`, the row a `.wsrun` holds per step
 * (systems/runRecord/runStepLog.ts): what the sim thread is told is what a run records.
 *
 * Why (and what Phase B keeps of it): docs/reference/ADR_SIM_THREAD.md.
 */
import type { WatershedNativeModule } from '../../systems/water/wasmAbi';
import type { HeadlessRunOptions } from '../headless/headlessRunOptions';
import { RUN_STEP_FIELDS } from '../../systems/runRecord/runStepLog';

export const SimThreadField = {
  // Page → sim, after the RunStepField block.
  /** Which send this is, counting from 1. */
  SEQ: RUN_STEP_FIELDS,
  /** Seconds this row adds to the sim clock. */
  DT: RUN_STEP_FIELDS + 1,
  /** Every second sent so far, this row included. The sim leaves it alone. */
  CLOCK: RUN_STEP_FIELDS + 2,
  // Sim → page.
  /** `ctx.stepIndex` after the row. */
  STEP: RUN_STEP_FIELDS + 3,
  /** Fixed steps the row ran (0 on a display faster than 60 Hz). */
  STEPS: RUN_STEP_FIELDS + 4,
  /** Seconds received and not yet stepped. */
  AHEAD: RUN_STEP_FIELDS + 5,
  PX: RUN_STEP_FIELDS + 6,
  PY: RUN_STEP_FIELDS + 7,
  PZ: RUN_STEP_FIELDS + 8,
  VX: RUN_STEP_FIELDS + 9,
  VY: RUN_STEP_FIELDS + 10,
  VZ: RUN_STEP_FIELDS + 11,
  /** The position one step earlier (what an interpolating page blends from). */
  PREV_X: RUN_STEP_FIELDS + 12,
  PREV_Y: RUN_STEP_FIELDS + 13,
  PREV_Z: RUN_STEP_FIELDS + 14,
  /**
   * The newest SEQ whose input is in the velocity, in the position, and in the earlier
   * position. They differ because the vehicle steps after the world does (SimCore order 95
   * after 92): an input sets the velocity on its own step and moves the body on the next.
   */
  VELOCITY_SEQ: RUN_STEP_FIELDS + 15,
  POSITION_SEQ: RUN_STEP_FIELDS + 16,
  PREV_SEQ: RUN_STEP_FIELDS + 17,
  /** `SimThreadFlag` bits. */
  FLAGS: RUN_STEP_FIELDS + 18,
} as const;

export const SIM_THREAD_ROW = RUN_STEP_FIELDS + 19;

export const SimThreadFlag = {
  /** The step reached its camera stage (runnerCameraSync.ts `followCamera`). */
  FOLLOW: 1,
  /** The run wiped out in the sim. */
  WIPEOUT: 2,
} as const;

/** What the page tells the sim about the run it started (the headless entry's own options). */
export type SimThreadConfig = Omit<HeadlessRunOptions, 'native' | 'vehicle'>;

export type SimThreadCommand =
  /** The first message: build the run. Answered by READY or ERROR. */
  | { type: 'START'; config: SimThreadConfig }
  | { type: 'STEP'; row: Float64Array }
  /** The page moved the body (a respawn, a harness teleport): stand it there, still. */
  | { type: 'TELEPORT'; x: number; y: number; z: number }
  | { type: 'SNAPSHOT'; id: number }
  /** One end of a trace channel (debug/trace/traceWorkerSide.ts): the host's spans are a track of their own. */
  | { type: 'TRACE_CONNECT'; port: MessagePort }
  | { type: 'CLOSE' };

/** The run as the sim thread has it, for a harness to compare with a pinned one. */
export interface SimThreadSnapshot {
  stepIndex: number;
  /** `[segmentIndex, tMs]` per split. */
  splits: Array<[number, number]>;
  /** The SWE field's checksum at each split. */
  checksums: Array<string | null>;
  position: [number, number, number];
}

export type SimThreadReply =
  /** The run is built; `row` holds its spawn pose. */
  | { type: 'READY'; row: Float64Array }
  | { type: 'FRAME'; row: Float64Array }
  | { type: 'SNAPSHOT'; id: number; snapshot: SimThreadSnapshot }
  | { type: 'ERROR'; error: string };

/**
 * Where the host's bundle leaves its one entry point for the sim worker that imported it: Vite
 * builds a worker bundle for its side effects and keeps no exports.
 */
export interface SimThreadRealm {
  serveSimThread?: (port: MessagePort, native: WatershedNativeModule | null) => void;
}
