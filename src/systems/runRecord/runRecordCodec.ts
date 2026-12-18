/**
 * runRecordCodec.ts — a run's step log as base64url(deflate(bytes)) (#642 A.1).
 *
 * Byte layout, version 1 (all integers little-endian):
 *
 *   'W' 'S' 'R' 'N'            magic
 *   u8   codec version (1)
 *   u8   fields per step (RUN_STEP_FIELDS, 11)
 *   var  rows
 *   var  frames                (the sum of every row's count)
 *   per row:
 *     var  count               steps the row holds (≥ 1)
 *     u16  mask                bit f set: field f changed since the previous row
 *     per set bit, in field order:
 *       u32 lo, u32 hi         the field's float64 bits XOR the previous row's
 *
 * `var` is an unsigned LEB128. The "previous row" before the first is all +0 bits. A held key
 * is one row however long it is held, so a keyboard or scripted minute is tens of bytes. A
 * turning camera is not: its quaternion is new every step, and XOR with the last value only
 * zeroes the sign, exponent and leading mantissa bits — the low mantissa is noise deflate cannot
 * fold. A minute of mouse look (yaw and pitch) is ~140 KB of base64 (RUN_RECORD.md, "Size").
 *
 * Decoding checks structure (magic, version, counts adding up, every byte consumed) and range:
 * axes in −1..1, paddles in 0..1, buttons an integer bitfield, look deltas finite, the camera a
 * unit quaternion. An input no device can produce is refused as damage, not verified — a raft
 * paddle of 100 would be a hundred strokes in one.
 *
 * fflate rides this module, so only lazy chunks (the harness, the verifier) import it.
 */
import { deflateSync } from 'fflate';
import { INPUT_BUTTON_SLOT_MAX } from '../../input/InputFrame';
import { base64UrlToBytes, bytesToBase64Url, inflateBounded } from '../share/payloadCodec';
import {
  appendRunStepRow,
  createRunStepLog,
  RUN_RECORD_MAX_FRAMES,
  RUN_STEP_FIELDS,
  RunStepField,
  type RunStepLog,
} from './runStepLog';

export const RUN_STEP_CODEC_VERSION = 1;

const MAGIC = [0x57, 0x53, 0x52, 0x4e]; // 'WSRN'
const NOUN = 'run record';
/** Worst row: a 5-byte count, the mask, every field: 95 bytes; times the frame cap, with room. */
const MAX_INFLATED_BYTES = 24 * 1024 * 1024;
/** base64 of a deflate that can inflate to the above is far shorter; this only stops a silly paste. */
export const RUN_STEP_MAX_CHARS = 32 * 1024 * 1024;
/** How far from 1 a recorded camera quaternion's length may be. */
const UNIT_TOLERANCE = 1e-6;

// run-state: scratch — the float64 ↔ two-u32 view, written before every read
const bitsView = new DataView(new ArrayBuffer(8));

/** A double's bits as [lo, hi] u32 words, into `out` at `i`. */
function splitBits(v: number, lo: Uint32Array, hi: Uint32Array, i: number): void {
  bitsView.setFloat64(0, v, true);
  lo[i] = bitsView.getUint32(0, true);
  hi[i] = bitsView.getUint32(4, true);
}

/** The double whose bits are [lo, hi]. */
function joinBits(lo: number, hi: number): number {
  bitsView.setUint32(0, lo, true);
  bitsView.setUint32(4, hi, true);
  return bitsView.getFloat64(0, true);
}

class ByteWriter {
  private bytes = new Uint8Array(1024);
  length = 0;

  private ensure(n: number): void {
    if (this.length + n <= this.bytes.length) return;
    let cap = this.bytes.length * 2;
    while (cap < this.length + n) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.bytes.subarray(0, this.length));
    this.bytes = next;
  }

  u8(v: number): void {
    this.ensure(1);
    this.bytes[this.length++] = v & 0xff;
  }

  u16(v: number): void {
    this.u8(v);
    this.u8(v >>> 8);
  }

  u32(v: number): void {
    this.u16(v & 0xffff);
    this.u16(v >>> 16);
  }

  varuint(v: number): void {
    let n = v;
    while (n >= 0x80) {
      this.u8((n & 0x7f) | 0x80);
      n = Math.floor(n / 128);
    }
    this.u8(n);
  }

  result(): Uint8Array {
    return this.bytes.slice(0, this.length);
  }
}

class ByteReader {
  at = 0;
  constructor(private readonly bytes: Uint8Array) {}

  get done(): boolean {
    return this.at >= this.bytes.length;
  }

  u8(): number {
    if (this.at >= this.bytes.length) throw damaged('it ends early');
    return this.bytes[this.at++]!;
  }

  u16(): number {
    return this.u8() | (this.u8() << 8);
  }

  u32(): number {
    return (this.u16() | (this.u16() << 16)) >>> 0;
  }

  varuint(): number {
    let value = 0;
    let scale = 1;
    for (let i = 0; i < 6; i += 1) {
      const b = this.u8();
      value += (b & 0x7f) * scale;
      if ((b & 0x80) === 0) return value;
      scale *= 128;
    }
    throw damaged('a length is out of range');
  }
}

function damaged(why: string): Error {
  return new Error(`That ${NOUN} is damaged (${why}).`);
}

/** The log's bytes, before deflate (exported for the tests' size and tamper checks). */
export function runStepLogBytes(log: RunStepLog): Uint8Array {
  const w = new ByteWriter();
  for (const b of MAGIC) w.u8(b);
  w.u8(RUN_STEP_CODEC_VERSION);
  w.u8(RUN_STEP_FIELDS);
  w.varuint(log.rows);
  w.varuint(log.frames);
  const prevLo = new Uint32Array(RUN_STEP_FIELDS);
  const prevHi = new Uint32Array(RUN_STEP_FIELDS);
  const lo = new Uint32Array(RUN_STEP_FIELDS);
  const hi = new Uint32Array(RUN_STEP_FIELDS);
  for (let r = 0; r < log.rows; r += 1) {
    w.varuint(log.counts[r]!);
    let mask = 0;
    for (let f = 0; f < RUN_STEP_FIELDS; f += 1) {
      splitBits(log.values[r * RUN_STEP_FIELDS + f]!, lo, hi, f);
      if (lo[f] !== prevLo[f] || hi[f] !== prevHi[f]) mask |= 1 << f;
    }
    w.u16(mask);
    for (let f = 0; f < RUN_STEP_FIELDS; f += 1) {
      if ((mask & (1 << f)) === 0) continue;
      w.u32((lo[f]! ^ prevLo[f]!) >>> 0);
      w.u32((hi[f]! ^ prevHi[f]!) >>> 0);
      prevLo[f] = lo[f]!;
      prevHi[f] = hi[f]!;
    }
  }
  return w.result();
}

/** The log as the `.wsrun` file carries it: base64url(deflate(bytes)). */
export function encodeRunSteps(log: RunStepLog): string {
  return bytesToBase64Url(deflateSync(runStepLogBytes(log), { level: 9 }));
}

/** Why a row is not one a device produces, or null. */
function rangeProblem(row: ArrayLike<number>): string | null {
  for (let f = 0; f < RUN_STEP_FIELDS; f += 1) if (!Number.isFinite(row[f]!)) return 'a step holds a non-finite number';
  const axis = (v: number) => v >= -1 && v <= 1;
  const unit = (v: number) => v >= 0 && v <= 1;
  if (!axis(row[RunStepField.MOVE_X]!) || !axis(row[RunStepField.MOVE_Y]!)) return 'a move axis is outside −1..1';
  if (!unit(row[RunStepField.PADDLE_L]!) || !unit(row[RunStepField.PADDLE_R]!)) return 'a paddle is outside 0..1';
  const buttons = row[RunStepField.BUTTONS]!;
  if (!Number.isInteger(buttons) || buttons < 0 || buttons > INPUT_BUTTON_SLOT_MAX) return 'a button bitfield is not one';
  const qx = row[RunStepField.QX]!;
  const qy = row[RunStepField.QY]!;
  const qz = row[RunStepField.QZ]!;
  const qw = row[RunStepField.QW]!;
  if (Math.abs(Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw) - 1) > UNIT_TOLERANCE) return 'a camera orientation is not a rotation';
  return null;
}

/** Parse the bytes `runStepLogBytes` wrote. Throws an Error fit for a log line on anything else. */
export function runStepLogFromBytes(bytes: Uint8Array): RunStepLog {
  const r = new ByteReader(bytes);
  for (const b of MAGIC) if (r.u8() !== b) throw damaged('it is not a run record');
  const version = r.u8();
  if (version !== RUN_STEP_CODEC_VERSION) throw new Error(`That ${NOUN} is step-codec v${version}; this build reads v${RUN_STEP_CODEC_VERSION}.`);
  if (r.u8() !== RUN_STEP_FIELDS) throw damaged('its steps have the wrong width');
  const rows = r.varuint();
  const frames = r.varuint();
  if (frames > RUN_RECORD_MAX_FRAMES || rows > frames) throw damaged('its step count is out of range');
  const log = createRunStepLog(Math.max(1, rows));
  const prevLo = new Uint32Array(RUN_STEP_FIELDS);
  const prevHi = new Uint32Array(RUN_STEP_FIELDS);
  const row = new Float64Array(RUN_STEP_FIELDS);
  for (let i = 0; i < rows; i += 1) {
    const count = r.varuint();
    if (count < 1 || log.frames + count > frames) throw damaged('a row holds no steps, or too many');
    const mask = r.u16();
    if (mask >>> RUN_STEP_FIELDS !== 0) throw damaged('a row names a field that does not exist');
    for (let f = 0; f < RUN_STEP_FIELDS; f += 1) {
      if ((mask & (1 << f)) !== 0) {
        prevLo[f] = (prevLo[f]! ^ r.u32()) >>> 0;
        prevHi[f] = (prevHi[f]! ^ r.u32()) >>> 0;
      }
      row[f] = joinBits(prevLo[f]!, prevHi[f]!);
    }
    const problem = rangeProblem(row);
    if (problem) throw damaged(`${problem}, row ${i}`);
    appendRunStepRow(log, row, count);
  }
  if (log.frames !== frames) throw damaged('its rows do not add up to its steps');
  if (!r.done) throw damaged('it has bytes after its last step');
  return log;
}

/** Decode `encodeRunSteps` output. Throws an Error fit for a log line on a damaged or foreign payload. */
export function decodeRunSteps(payload: string): RunStepLog {
  if (payload.length > RUN_STEP_MAX_CHARS) throw damaged('it is far longer than any run');
  return runStepLogFromBytes(inflateBounded(base64UrlToBytes(payload.trim(), NOUN), MAX_INFLATED_BYTES, NOUN));
}
