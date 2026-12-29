/**
 * lessonMachine.ts — the beats of a taught reach, as a state machine on the sim clock.
 *
 * Pure: no store, no Rapier, no three, no events. The lesson stepper (lessonRuntime.ts) hands it
 * one step's observations and acts on what it returns.
 *
 *   waiting ──player reaches the segment──▶ active ──predicate met──▶ done ──▶ next beat
 *                                             │
 *                                             └─ left the segment without it ─▶ rewind (up to
 *                                                REWIND_LIMIT times), then skipped
 *
 * Gating: a runner that never stops cannot be held at a line, so a beat that is left behind carries
 * the player back to the start of its segment. A beat that cannot be done must not trap anyone:
 * after `REWIND_LIMIT` rewinds it is passed as skipped, and the run earns no "learned" stone.
 *
 * A bail (`recover`) beat is never rewound while the player is out: swimming past the end of the
 * segment is part of getting back.
 */
import type { LessonDefinition, LessonPredicate } from './lessonTypes';
import type { WaterReading } from '../water/readWater';

/** The beats' numbers. Plain (not `as const`) so a balance run can `--set` them; in the run record's fingerprint. */
export const LESSON_TUNING = {
  /** Rewinds before a beat is skipped. */
  REWIND_LIMIT: 3,
  /** Stick or key deflection that counts as held. */
  AXIS: 0.35,
  /** A jump counts for an obstacle crossed within this long of it (s). */
  JUMP_WINDOW_SEC: 1.6,
  /** After the last beat, this long before the run is finished (s). */
  FINISH_DELAY_SEC: 2.5,
};

/** One step's observations (the stepper fills one object per step). */
export interface LessonInputs {
  dt: number;
  segmentIndex: number;
  /** |change of view yaw| this step, radians. */
  turned: number;
  moveX: number;
  moveY: number;
  /** Paddle strokes made since the last step. */
  strokesLeft: number;
  strokesRight: number;
  /** Obstacle index of the active lesson's segment jumped since the last step; -1 = none. */
  cleared: number;
  /** What the water under the vehicle reads as. */
  reading: WaterReading | null;
  /** No surface field here (Low quality): `centred` stands in for a reading. */
  fieldless: boolean;
  /** Near the channel's middle. */
  centred: boolean;
  coreTemp: number;
  /** The bail button went down this step. */
  bail: boolean;
  /** Back from a bail: respawned, climbed aboard, or rolled upright. */
  recovered: boolean;
}

export function createLessonInputs(): LessonInputs {
  return {
    dt: 0,
    segmentIndex: 0,
    turned: 0,
    moveX: 0,
    moveY: 0,
    strokesLeft: 0,
    strokesRight: 0,
    cleared: -1,
    reading: null,
    fieldless: false,
    centred: false,
    coreTemp: 1,
    bail: false,
    recovered: false,
  };
}

/** What one step did; every field is reset by the next step. */
export interface LessonStepResult {
  /** The beat that just went up. */
  started: LessonDefinition | null;
  /** The beat that was just passed. */
  done: LessonDefinition | null;
  /** …without being done (the rewind limit). */
  skipped: boolean;
  /** Carry the player back to this segment's start; -1 = no. */
  rewindTo: number;
  /** Wipe the player out now (the bail button on a `recover` beat). */
  bail: boolean;
  /** Every beat is passed and the pause after the last is over (once). */
  finished: boolean;
}

export function createLessonStepResult(): LessonStepResult {
  return { started: null, done: null, skipped: false, rewindTo: -1, bail: false, finished: false };
}

/** Accumulators of one condition of the active beat: one or two numbers, by kind. */
interface Condition {
  readonly spec: LessonPredicate;
  a: number;
  b: number;
}

export interface LessonState {
  readonly lessons: readonly LessonDefinition[];
  /** The next beat to pass. */
  index: number;
  active: boolean;
  /** Rewinds of the active beat. */
  attempts: number;
  /** Out on purpose, not yet back. */
  bailed: boolean;
  /** A rewind was asked for and the player is not back on the segment yet. */
  returning: boolean;
  conditions: Condition[];
  doneIds: string[];
  skippedIds: string[];
  finishTime: number;
  finished: boolean;
}

function flatten(spec: LessonPredicate, into: Condition[]): Condition[] {
  if ('all' in spec) {
    for (const part of spec.all) flatten(part, into);
  } else {
    into.push({ spec, a: 0, b: 0 });
  }
  return into;
}

export function createLessonState(lessons: readonly LessonDefinition[]): LessonState {
  // Stable by segment, so the map may list its beats in any order.
  const sorted = [...lessons].sort((x, y) => x.segment - y.segment);
  return {
    lessons: sorted,
    index: 0,
    active: false,
    attempts: 0,
    bailed: false,
    returning: false,
    conditions: [],
    doneIds: [],
    skippedIds: [],
    finishTime: 0,
    finished: false,
  };
}

/** The beat that is up, or null (waiting for its segment, or all passed). */
export function activeLesson(s: LessonState): LessonDefinition | null {
  return s.active ? s.lessons[s.index] ?? null : null;
}

/** True when the active beat asks for a bail. */
export function wantsBail(s: LessonState): boolean {
  return s.active && s.conditions.some((c) => 'recover' in c.spec);
}

const share = (value: number, target: number): number => (target > 0 ? Math.min(1, value / target) : 1);

/** How far one condition is, 0–1. */
function fraction(c: Condition): number {
  const spec = c.spec;
  if ('look' in spec) return share(c.a, spec.look);
  if ('steer' in spec) return (share(c.a, spec.steer) + share(c.b, spec.steer)) / 2;
  if ('move' in spec) return share(c.a, spec.move);
  if ('strokes' in spec) return (share(c.a, spec.strokes) + share(c.b, spec.strokes)) / 2;
  if ('water' in spec) return share(c.a, spec.seconds);
  return c.a > 0 ? 1 : 0;
}

/** The active beat's progress, 0–1 (0 with none up). */
export function lessonProgress(s: LessonState): number {
  if (!s.active || s.conditions.length === 0) return 0;
  let sum = 0;
  for (const c of s.conditions) sum += fraction(c);
  return sum / s.conditions.length;
}

function observe(c: Condition, i: Readonly<LessonInputs>, bailed: boolean): void {
  const spec = c.spec;
  const axis = LESSON_TUNING.AXIS;
  if ('look' in spec) {
    c.a += (i.turned * 180) / Math.PI;
  } else if ('steer' in spec) {
    if (i.moveX < -axis) c.a += i.dt;
    else if (i.moveX > axis) c.b += i.dt;
  } else if ('move' in spec) {
    if (i.moveY > axis) c.a += i.dt;
  } else if ('strokes' in spec) {
    c.a += i.strokesLeft;
    c.b += i.strokesRight;
  } else if ('hurdle' in spec) {
    if (i.cleared === spec.hurdle) c.a = 1;
  } else if ('water' in spec) {
    if (i.fieldless ? i.centred && i.moveY > axis : i.reading === spec.water) c.a += i.dt;
  } else if ('chill' in spec) {
    if (i.coreTemp <= spec.chill) c.a = 1;
  } else if ('recover' in spec) {
    if (bailed && i.recovered) c.a = 1;
  }
}

function pass(s: LessonState, lesson: LessonDefinition, skipped: boolean, out: LessonStepResult): void {
  (skipped ? s.skippedIds : s.doneIds).push(lesson.id);
  s.index += 1;
  s.active = false;
  s.attempts = 0;
  s.bailed = false;
  s.returning = false;
  s.conditions = [];
  out.done = lesson;
  out.skipped = skipped;
}

/** Advance one step. Writes `out` (reused by the caller) and returns it. */
export function stepLessons(s: LessonState, i: Readonly<LessonInputs>, out: LessonStepResult): LessonStepResult {
  out.started = null;
  out.done = null;
  out.skipped = false;
  out.rewindTo = -1;
  out.bail = false;
  out.finished = false;

  const lesson = s.lessons[s.index];
  if (!lesson) {
    if (s.lessons.length === 0 || s.finished) return out;
    s.finishTime += i.dt;
    if (s.finishTime >= LESSON_TUNING.FINISH_DELAY_SEC) {
      s.finished = true;
      out.finished = true;
    }
    return out;
  }

  if (!s.active) {
    if (i.segmentIndex < lesson.segment) return out;
    s.active = true;
    s.conditions = flatten(lesson.complete, []);
    out.started = lesson;
  }

  if (s.returning && i.segmentIndex <= lesson.segment) s.returning = false;

  if (i.bail && !s.bailed && wantsBail(s)) {
    s.bailed = true;
    out.bail = true;
  }

  let met = true;
  for (const c of s.conditions) {
    observe(c, i, s.bailed);
    if (fraction(c) < 1) met = false;
  }
  if (met) {
    pass(s, lesson, false, out);
    return out;
  }

  if (i.segmentIndex > lesson.segment && !s.bailed && !s.returning) {
    if (s.attempts >= LESSON_TUNING.REWIND_LIMIT) {
      pass(s, lesson, true, out);
    } else {
      s.attempts += 1;
      s.returning = true;
      out.rewindTo = lesson.segment;
    }
  }
  return out;
}
