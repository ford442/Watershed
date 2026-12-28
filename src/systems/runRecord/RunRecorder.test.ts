import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createInputFrame, InputButton } from '../../input/InputFrame';
import { freshRun } from '../../sim/core/runScope';
import { armRunRecording, beginRunRecordSession, getRunRecording, noteRunReset, recordRunFrame } from './RunRecorder';

const CAMERA = { x: 0, y: 0, z: 0, w: 1 };
const run = Object.assign(createInputFrame(), { moveY: 1 });
const jump = Object.assign(createInputFrame(), { moveY: 1, buttons: InputButton.JUMP });

const step = (n: number, journeyComplete = false, frame = run) => {
  for (let i = 0; i < n; i += 1) recordRunFrame(frame, CAMERA, journeyComplete);
};

beforeEach(() => {
  freshRun('run-recorder');
});
afterEach(() => {
  freshRun('run-recorder-after');
});

describe('RunRecorder (#642 A.1)', () => {
  it('records nothing unless armed: a real-time page keeps no record', () => {
    armRunRecording(false);
    beginRunRecordSession();
    noteRunReset();
    step(30);
    expect(getRunRecording(false)).toBeNull();
  });

  it('starts with the session and counts every step, whenever the score was reset', () => {
    armRunRecording(true);
    // The page resets the score as the menu's scene mounts: a recorder loaded in the menu hears
    // the session start and no reset after it (it once waited for one, and recorded nothing).
    noteRunReset();
    beginRunRecordSession();
    step(10);
    step(1, false, jump);
    step(10);
    const rec = getRunRecording(false)!;
    expect(rec.steps.frames).toBe(21);
    expect(rec.steps.rows).toBe(3);
    expect(rec.respawns).toEqual([]);
    expect(rec.finishStep).toBeNull();
  });

  it('keeps a later reset as a respawn mark at the step it came before', () => {
    armRunRecording(true);
    beginRunRecordSession();
    noteRunReset();
    noteRunReset(); // a strict-mode double effect before any step: still the start
    step(40);
    noteRunReset(); // the wipeout screen's respawn
    step(20);
    noteRunReset();
    expect(getRunRecording(false)!.respawns).toEqual([40, 60]);
  });

  it('latches the finish at the first frame that samples it, or at the read', () => {
    armRunRecording(true);
    beginRunRecordSession();
    noteRunReset();
    step(50);
    // The finish fired during step 50; nothing has sampled it yet.
    expect(getRunRecording(true)!.finishStep).toBe(50);
    expect(getRunRecording(false)!.finishStep).toBeNull();
    step(3, true);
    expect(getRunRecording(false)!.finishStep).toBe(50);
  });

  it('a new session forgets the last run', () => {
    armRunRecording(true);
    beginRunRecordSession();
    noteRunReset();
    step(10);
    noteRunReset();
    step(10, true);
    beginRunRecordSession();
    expect(getRunRecording(false)!.steps.frames).toBe(0);
    noteRunReset();
    step(4);
    const rec = getRunRecording(false)!;
    expect([rec.steps.frames, rec.respawns, rec.finishStep]).toEqual([4, [], null]);
  });

  it('hands out a copy: the run keeps recording into its own', () => {
    armRunRecording(true);
    beginRunRecordSession();
    noteRunReset();
    step(10);
    const rec = getRunRecording(false)!;
    step(10, false, jump);
    expect(rec.steps.frames).toBe(10);
    expect(rec.steps.rows).toBe(1);
  });
});
