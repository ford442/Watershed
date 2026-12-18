/**
 * recordedInput.ts — a `.wsrun` step log as a headless input (#642 A.2).
 *
 * Each hub tick reports the next recorded step's merged frame (axes, paddles, buttons, look
 * deltas) as the only source, and `pose()` hands `stepHeadless` the camera quaternion that
 * step read. With one source the hub's merge is the identity, and a `scripted` source skips
 * hold / toggle (the recorded frame is the result of it already), so SimCore reads the frame
 * the recording run read.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import type { InputDeviceScratch, InputSource } from '../../../input/InputHub';
import { createRunStepCursor, RunStepField as F, type RunStepLog } from '../../../systems/runRecord/runStepLog';
import type { HeadlessInput } from '../stepHeadless';

export interface RecordedInput extends HeadlessInput {
  /** Steps handed out so far. */
  readonly consumed: number;
}

export function recordedHeadlessInput(steps: RunStepLog): RecordedInput {
  const cursor = createRunStepCursor(steps);
  const pose = { x: 0, y: 0, z: 0, w: 1 };
  let live = false;
  const source: InputSource = {
    id: 'scripted',
    poll(out: InputDeviceScratch) {
      const at = cursor.next();
      live = at >= 0;
      // Past the record's end: neutral input, the camera left where it is.
      if (!live) return;
      const v = steps.values;
      out.moveX = v[at + F.MOVE_X]!;
      out.moveY = v[at + F.MOVE_Y]!;
      out.lookDX = v[at + F.LOOK_DX]!;
      out.lookDY = v[at + F.LOOK_DY]!;
      out.paddleL = v[at + F.PADDLE_L]!;
      out.paddleR = v[at + F.PADDLE_R]!;
      out.buttons = v[at + F.BUTTONS]!;
      pose.x = v[at + F.QX]!;
      pose.y = v[at + F.QY]!;
      pose.z = v[at + F.QZ]!;
      pose.w = v[at + F.QW]!;
    },
    dispose() {},
  };
  return {
    source,
    look: () => null,
    pose: () => (live ? pose : null),
    get consumed() {
      return cursor.frame;
    },
  };
}
