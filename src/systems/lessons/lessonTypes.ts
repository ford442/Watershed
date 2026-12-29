/**
 * lessonTypes.ts — a taught beat as data (`lessons[]` on a level, level.schema.json 1.1).
 *
 * A lesson names the segment it is taught on, the prompt it shows and what the player has to do
 * before the river lets them on: a predicate over the run's inputs, events and water. It is read
 * by the lesson machine (lessonMachine.ts, pure) on SimCore, so a tutorial replays step for step,
 * a `.wsrun` of one verifies, and the Workshop's Verify can tell whether it can be done.
 *
 * Which lessons a run takes is the vehicle's row (vehicles/registry.ts, `lessons`), matched on
 * `id`: one map teaches the runner, the raft and the kayak with no vehicle named in it.
 *
 * Types only.
 */
import type { WaterReading } from '../water/readWater';

/** Every beat the game knows how to teach (the schema's `id` and `prompt` enum). */
export const LESSON_IDS = ['look', 'jump', 'tongue', 'cold', 'wipeout', 'paddle', 'edge', 'overboard', 'roll'] as const;
export type LessonId = (typeof LESSON_IDS)[number];

/** What a prompt may name: the HUD words each with the active device's binding. */
export type LessonControl = 'look' | 'steer' | 'jump' | 'bail' | 'paddleLeft' | 'paddleRight' | 'edge' | 'stroke';

export type LessonPredicate =
  /** Every part, in any order. */
  | { all: LessonPredicate[] }
  /** Turned the view this many degrees in total. */
  | { look: number }
  /** Held the strafe (edge) axis this many seconds each way. */
  | { steer: number }
  /** Held forward this many seconds. */
  | { move: number }
  /** This many paddle strokes on each side. */
  | { strokes: number }
  /** Jumped the lesson segment's obstacle at this index. */
  | { hurdle: number }
  /** Ran this kind of water for `seconds` (the middle of the channel where there is no field). */
  | { water: WaterReading; seconds: number }
  /** Core temperature fell to this (0–1). */
  | { chill: number }
  /** Wiped out on purpose (the bail button) and got back: respawned, climbed aboard or rolled. */
  | { recover: true };

export interface LessonDefinition {
  id: LessonId;
  /** Segment index the beat is taught on. */
  segment: number;
  /** Catalog tail: `lesson.prompt.<prompt>` (i18n). */
  prompt: LessonId;
  /** Controls the prompt's text names. */
  controls?: LessonControl[];
  complete: LessonPredicate;
  /** Force the "read the water" tint on while this beat is up (not an assist: the run keys the same). */
  readWater?: boolean;
}

/** A fixed obstacle lying across the channel (`segments[].obstacles[]`). */
export interface SegmentObstacle {
  kind: 'log';
  /** Path parameter of the segment, 0 (upstream) to 1. */
  at: number;
  /** Metres right of the centreline (negative = left). */
  across?: number;
  /** Length across the channel, metres. */
  length: number;
  /** Half height, metres (default 0.3). */
  radius?: number;
}
