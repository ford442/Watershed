import { Euler, Quaternion } from 'three';
import { describe, expect, it } from 'vitest';
import { createInputFrame, InputButton, type InputFrame } from '../../input/InputFrame';
import { createRng } from '../../math/random';
import { base64UrlToBytes, bytesToBase64Url } from '../share/payloadCodec';
import { decodeRunSteps, encodeRunSteps, runStepLogBytes, runStepLogFromBytes } from './runRecordCodec';
import {
  appendRunStep,
  appendRunStepRow,
  createRunStepCursor,
  createRunStepLog,
  RUN_STEP_FIELDS,
  RunStepField,
  type RunStepLog,
  type RunStepQuaternion,
} from './runStepLog';

const IDENTITY: RunStepQuaternion = { x: 0, y: 0, z: 0, w: 1 };

/** Every step of `log`, expanded (the cursor's view). */
function expand(log: RunStepLog): number[][] {
  const out: number[][] = [];
  const cursor = createRunStepCursor(log);
  for (let at = cursor.next(); at >= 0; at = cursor.next()) out.push(Array.from(log.values.subarray(at, at + RUN_STEP_FIELDS)));
  return out;
}

const bitsOf = (rows: number[][]) => rows.map((r) => r.map((v) => (Object.is(v, -0) ? '-0' : String(v))));

/** A yaw of `a` radians: a unit quaternion about Y. */
const yaw = (a: number): RunStepQuaternion => ({ x: 0, y: Math.sin(a / 2), z: 0, w: Math.cos(a / 2) });

function frame(edit: Partial<InputFrame>): InputFrame {
  return Object.assign(createInputFrame(), edit);
}

describe('run step log (#642 A.1)', () => {
  it('holds a held key as one row, and splits on any change', () => {
    const log = createRunStepLog(2);
    const run = frame({ moveY: 1 });
    for (let i = 0; i < 300; i += 1) appendRunStep(log, run, IDENTITY);
    appendRunStep(log, frame({ moveY: 1, buttons: InputButton.JUMP }), IDENTITY);
    for (let i = 0; i < 300; i += 1) appendRunStep(log, run, IDENTITY);
    expect(log.rows).toBe(3);
    expect(log.frames).toBe(601);
    expect(Array.from(log.counts.subarray(0, 3))).toEqual([300, 1, 300]);
    const steps = expand(log);
    expect(steps).toHaveLength(601);
    expect(steps[300]![RunStepField.BUTTONS]).toBe(InputButton.JUMP);
  });

  it('tells -0 from +0: a row is the exact bits the sim read', () => {
    const log = createRunStepLog();
    appendRunStep(log, frame({ moveX: 0 }), IDENTITY);
    appendRunStep(log, frame({ moveX: -0 }), IDENTITY);
    expect(log.rows).toBe(2);
  });
});

describe('run record codec (#642 A.1)', () => {
  it('round-trips bit for bit: -0, subnormals, every field', () => {
    const log = createRunStepLog();
    const rng = createRng(7);
    for (let i = 0; i < 400; i += 1) {
      const q = yaw(rng() * 6);
      const f = frame({
        moveX: i % 7 === 0 ? -0 : rng() * 2 - 1,
        moveY: i % 11 === 0 ? Number.MIN_VALUE : rng() * 2 - 1,
        lookDX: rng() * 40 - 20,
        lookDY: -0,
        paddleL: rng(),
        paddleR: i % 3 === 0 ? 1 : 0,
        buttons: i & 0x3f,
      });
      appendRunStep(log, f, q);
      if (i % 50 === 0) for (let k = 0; k < 9; k += 1) appendRunStep(log, f, q);
    }
    const back = decodeRunSteps(encodeRunSteps(log));
    expect(back.frames).toBe(log.frames);
    expect(back.rows).toBe(log.rows);
    expect(bitsOf(expand(back))).toEqual(bitsOf(expand(log)));
  });

  it('keeps a keyboard minute under 600 characters; mouse look is the camera at full precision', () => {
    const keys = createRunStepLog();
    for (let s = 0; s < 3600; s += 1) {
      const strafe = Math.floor(s / 240) % 3 - 1; // a strafe change every 4 s
      appendRunStep(keys, frame({ moveY: 1, moveX: strafe, buttons: s % 600 === 0 ? InputButton.JUMP : 0 }), IDENTITY);
    }
    expect(encodeRunSteps(keys).length).toBeLessThan(600);

    // A minute of mouse look, yaw and pitch: the camera quaternion is new every step, at full
    // precision — the size RUN_RECORD.md quotes ("Size"), until look deltas ride the record instead.
    const look = createRunStepLog();
    const euler = new Euler(0, 0, 0, 'YXZ');
    const q = new Quaternion();
    for (let s = 0; s < 3600; s += 1) {
      euler.y -= Math.round(Math.sin(s / 37) * 6) * 0.002;
      euler.x -= Math.round(Math.cos(s / 53) * 3) * 0.002;
      appendRunStep(look, frame({ moveY: 1 }), q.setFromEuler(euler));
    }
    const chars = encodeRunSteps(look).length;
    expect(chars).toBeLessThan(160 * 1024);
  });

  it('refuses damage: bad magic, newer codec, short body, counts that do not add up', () => {
    const log = createRunStepLog();
    appendRunStep(log, frame({ moveY: 1 }), IDENTITY);
    const bytes = runStepLogBytes(log);
    expect(() => runStepLogFromBytes(bytes)).not.toThrow();

    const magic = bytes.slice();
    magic[0] = 0x58;
    expect(() => runStepLogFromBytes(magic)).toThrow(/damaged/);
    const version = bytes.slice();
    version[4] = 2;
    expect(() => runStepLogFromBytes(version)).toThrow(/step-codec v2; this build reads v1/);
    expect(() => runStepLogFromBytes(bytes.slice(0, bytes.length - 1))).toThrow(/damaged/);
    const trailing = new Uint8Array(bytes.length + 1);
    trailing.set(bytes);
    expect(() => runStepLogFromBytes(trailing)).toThrow(/damaged/);
    expect(() => decodeRunSteps('not base64!')).toThrow();
    expect(() => decodeRunSteps(bytesToBase64Url(base64UrlToBytes(encodeRunSteps(log), 'run record').slice(0, 4)))).toThrow();
  });

  it.each([
    ['a move axis past 1', RunStepField.MOVE_Y, 1.5],
    ['a paddle past 1', RunStepField.PADDLE_L, 100],
    ['a negative paddle', RunStepField.PADDLE_R, -0.5],
    ['a fractional button field', RunStepField.BUTTONS, 1.5],
    ['an infinite look delta', RunStepField.LOOK_DX, Infinity],
    ['a NaN axis', RunStepField.MOVE_X, NaN],
    ['a camera that is not a unit quaternion', RunStepField.QW, 2],
  ])('refuses an input no device produces: %s', (_name, field, value) => {
    const row = new Float64Array(RUN_STEP_FIELDS);
    row[RunStepField.QW] = 1;
    row[field] = value;
    const log = createRunStepLog();
    appendRunStepRow(log, row, 10);
    expect(() => runStepLogFromBytes(runStepLogBytes(log))).toThrow(/damaged/);
  });
});
