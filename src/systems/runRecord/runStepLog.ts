/**
 * runStepLog.ts — a run's input, one row per sim step, run-length held (#642 A.1).
 *
 * What the sim read at the top of each fixed step: the hub's merged frame (the fields
 * `fillPlayerControls` and the swimmer turn into controls) and the camera's orientation
 * (the runner moves camera-relative, so the look IS input). Eleven doubles a step:
 *
 *   0 moveX  1 moveY  2 lookDX  3 lookDY  4 paddleL  5 paddleR  6 buttons
 *   7 qx     8 qy     9 qz    10 qw      (the camera quaternion at the sample)
 *
 * The quaternion, not a yaw / pitch pair: whatever turned the camera (the mouse, a pad's
 * right stick, a replay row), the step read this quaternion, and setting it back gives the
 * same matrix bit for bit. A yaw / pitch round trip need not.
 *
 * Consecutive identical steps share one row (`counts`), compared with `Object.is` so a −0
 * never folds into a +0: a keyboard run is a row per key change however long it is (a turning
 * camera is a row a step: RUN_RECORD.md, "Size"). Storage
 * grows by doubling; the hot path (`appendRunStep`) allocates only on a growth.
 *
 * The recorder (RunRecorder.ts) appends to it; the codec (runRecordCodec.ts) writes and reads it;
 * a headless verifier replays it (sim/headless/verify/).
 */
import type { InputFrame } from '../../input/InputFrame';

/** Doubles per step. */
export const RUN_STEP_FIELDS = 11;

/** Field offsets in a row. */
export const RunStepField = {
  MOVE_X: 0,
  MOVE_Y: 1,
  LOOK_DX: 2,
  LOOK_DY: 3,
  PADDLE_L: 4,
  PADDLE_R: 5,
  BUTTONS: 6,
  QX: 7,
  QY: 8,
  QZ: 9,
  QW: 10,
} as const;

/** One hour at 60 Hz: a record stops growing past it (the page's longest map is minutes). */
export const RUN_RECORD_MAX_FRAMES = 60 * 60 * 60;

export interface RunStepLog {
  /** Distinct consecutive rows, `RUN_STEP_FIELDS` doubles each. */
  values: Float64Array;
  /** Steps each row holds (≥ 1). */
  counts: Uint32Array;
  /** Rows in use. */
  rows: number;
  /** Steps in all (the sum of `counts`). */
  frames: number;
}

/** What a step samples of the camera. */
export interface RunStepQuaternion {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

const INITIAL_ROWS = 64;

export function createRunStepLog(capacityRows: number = INITIAL_ROWS): RunStepLog {
  const rows = Math.max(1, Math.floor(capacityRows));
  return { values: new Float64Array(rows * RUN_STEP_FIELDS), counts: new Uint32Array(rows), rows: 0, frames: 0 };
}

/** Drop every step, keeping the storage. */
export function clearRunStepLog(log: RunStepLog): void {
  log.rows = 0;
  log.frames = 0;
}

function grow(log: RunStepLog): void {
  const capacity = log.counts.length * 2;
  const values = new Float64Array(capacity * RUN_STEP_FIELDS);
  values.set(log.values);
  const counts = new Uint32Array(capacity);
  counts.set(log.counts);
  log.values = values;
  log.counts = counts;
}

/** Field `f` of the step about to be written, read from its sources. */
function fieldOf(f: number, input: Readonly<InputFrame>, q: RunStepQuaternion): number {
  switch (f) {
    case 0: return input.moveX;
    case 1: return input.moveY;
    case 2: return input.lookDX;
    case 3: return input.lookDY;
    case 4: return input.paddleL;
    case 5: return input.paddleR;
    case 6: return input.buttons;
    case 7: return q.x;
    case 8: return q.y;
    case 9: return q.z;
    default: return q.w;
  }
}

/**
 * Append one step. Returns false (and writes nothing) once the log holds
 * `RUN_RECORD_MAX_FRAMES` steps.
 */
export function appendRunStep(log: RunStepLog, input: Readonly<InputFrame>, q: RunStepQuaternion): boolean {
  if (log.frames >= RUN_RECORD_MAX_FRAMES) return false;
  const last = log.rows - 1;
  if (last >= 0) {
    const base = last * RUN_STEP_FIELDS;
    let same = true;
    for (let f = 0; f < RUN_STEP_FIELDS; f += 1) {
      if (!Object.is(log.values[base + f], fieldOf(f, input, q))) {
        same = false;
        break;
      }
    }
    if (same) {
      log.counts[last] += 1;
      log.frames += 1;
      return true;
    }
  }
  if (log.rows >= log.counts.length) grow(log);
  const base = log.rows * RUN_STEP_FIELDS;
  for (let f = 0; f < RUN_STEP_FIELDS; f += 1) log.values[base + f] = fieldOf(f, input, q);
  log.counts[log.rows] = 1;
  log.rows += 1;
  log.frames += 1;
  return true;
}

/** Append `count` steps of one row (the codec's decoder; a test's hand-built log). */
export function appendRunStepRow(log: RunStepLog, row: ArrayLike<number>, count: number): void {
  if (log.rows >= log.counts.length) grow(log);
  const base = log.rows * RUN_STEP_FIELDS;
  for (let f = 0; f < RUN_STEP_FIELDS; f += 1) log.values[base + f] = row[f]!;
  log.counts[log.rows] = count;
  log.rows += 1;
  log.frames += count;
}

/** A copy that owns its storage, trimmed to the rows in use. */
export function snapshotRunStepLog(log: RunStepLog): RunStepLog {
  return {
    values: log.values.slice(0, log.rows * RUN_STEP_FIELDS),
    counts: log.counts.slice(0, log.rows),
    rows: log.rows,
    frames: log.frames,
  };
}

/** Reads a log step by step, in order. */
export interface RunStepCursor {
  /** The next step's row offset into `log.values`, or −1 past the end. Advances one step. */
  next(): number;
  /** Steps read so far. */
  readonly frame: number;
}

export function createRunStepCursor(log: RunStepLog): RunStepCursor {
  let row = 0;
  let usedInRow = 0;
  let frame = 0;
  return {
    next() {
      while (row < log.rows && usedInRow >= log.counts[row]!) {
        row += 1;
        usedInRow = 0;
      }
      if (row >= log.rows) return -1;
      usedInRow += 1;
      frame += 1;
      return row * RUN_STEP_FIELDS;
    },
    get frame() {
      return frame;
    },
  };
}
