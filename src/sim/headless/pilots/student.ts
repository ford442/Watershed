/**
 * student.ts — a pilot doing what the lesson prompt asks (systems/lessons).
 *
 * A layer over any policy: with no prompt up it changes nothing. It reads only what the player
 * does (`view.lesson`: the prompt on the HUD, and how far off the log it points at is), so it is
 * the check that a taught reach can be finished by following its prompts — the campaign baselines
 * and the Workshop's Verify river run it.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import { InputButton } from '../../../input/InputFrame';
import type { PilotCommand, PilotLesson, PilotView } from './pilot';

/** A new prompt is read before it is acted on (1.5 s of frames): it is up long enough to be seen. */
const READ_FRAMES = 90;
/** Frames each side of a to-and-fro lasts. */
const BEAT_FRAMES = 30;
/** How far off a log the jump goes in (m). */
const JUMP_AT = 4;
/** Radians either side while looking around. */
const LOOK_SWING = 0.9;

export function createLessonFollower(): (view: PilotView, out: PilotCommand) => void {
  let current: PilotLesson['id'] = null;
  let frames = 0;
  return (view, out) => {
    const { id, ahead, bailed } = view.lesson;
    if (id !== current) {
      current = id;
      frames = 0;
    }
    if (id === null) return;
    frames += 1;
    if (frames <= READ_FRAMES) return;
    const side = Math.floor(frames / BEAT_FRAMES) % 2 === 0 ? 1 : -1;
    switch (id) {
      case 'look':
        out.yaw += LOOK_SWING * side;
        out.moveX = side;
        out.moveY = 0;
        break;
      case 'paddle':
        out.paddleL = side > 0 ? 1 : 0;
        out.paddleR = side > 0 ? 0 : 1;
        break;
      case 'edge':
        out.moveX = side;
        break;
      case 'jump':
        if (ahead !== null && ahead < JUMP_AT) out.buttons |= InputButton.JUMP;
        break;
      case 'wipeout':
      case 'overboard':
      case 'roll':
        // One press a second until it takes: the edge is what counts.
        if (!bailed && frames % 60 === 30) out.buttons |= InputButton.DODGE;
        break;
      case 'tongue':
      case 'cold':
        break;
    }
  };
}
