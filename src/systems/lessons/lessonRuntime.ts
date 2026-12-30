/**
 * lessonRuntime.ts — the lazy half of the `lessons` system: the machine (lessonMachine.ts) bound
 * to a run. It reads the step's input, the vehicle, the water and the events the vehicles emit,
 * and acts on what the machine says: a rewind, a bail, a passed beat, the finish.
 *
 * Everything it keeps is in the run's slots, so a respawn's sim reset (`watershed-run-reset`)
 * leaves the lessons where they were; a new run (`runId`) starts them over.
 */
import { InputButton } from '../../input/InputFrame';
import type { SimContext } from '../../sim/core/SimCore';
import { defineRunState, type Run } from '../../sim/core/runScope';
import { VEHICLES } from '../../vehicles/registry';
import type { VehicleKind } from '../../vehicles/vehicleKind';
import { gameEvents, runEvents } from '../events/GameEvents';
import { getActiveSurvivalState, getRunMap, getRunSession } from '../journey/runSession';
import { findSegmentFrameAt, getSegmentFrame, getSegmentFrames, resolveSegmentAnchor, type SegmentFrame } from '../map/segmentFrames';
import { readWaterAt } from '../water/readWater';
import {
  LESSON_TUNING,
  activeLesson,
  createLessonInputs,
  createLessonState,
  createLessonStepResult,
  lessonProgress,
  stepLessons,
  type LessonState,
} from './lessonMachine';
import { requestLessonBail, writableLessonView } from './lessonRun';
import type { LessonDefinition, SegmentObstacle } from './lessonTypes';

/** Half the channel's middle (m): what "centred" means where there is no water field. */
const CENTRE_HALF_WIDTH = 3;

const slot = defineRunState('lesson-machine', () => ({
  runId: null as number | null,
  machine: null as LessonState | null,
  prevButtons: 0,
  prevWipeout: false,
  prevYaw: null as number | null,
  sinceJump: Number.POSITIVE_INFINITY,
  /** Signed distance past each obstacle of the active segment at the last step. */
  along: [] as Array<number | undefined>,
  /** A paddle was held at the last step (left, right). */
  heldLeft: false,
  heldRight: false,
  // What the vehicles said since the last step.
  jumps: 0,
  returned: false,
  listening: false,
}));

/** The vehicles report through the bus; heard once per run, read at the next step. */
function listen(run: Run): void {
  const s = slot(run);
  if (s.listening) return;
  s.listening = true;
  const bus = runEvents(run);
  bus.on('vehicle-jump', () => {
    slot(run).jumps += 1;
  });
  bus.on('vehicle-mode', ({ from, to }) => {
    if (to === 'raft' && from !== 'raft') slot(run).returned = true;
  });
  bus.on('kayak-roll', ({ phase }) => {
    if (phase === 'rolled') slot(run).returned = true;
  });
}

/** The run map's lessons the vehicle takes (its registry row names them). */
export function lessonsFor(vehicle: VehicleKind, lessons: readonly LessonDefinition[] | undefined): LessonDefinition[] {
  const taught: readonly string[] = VEHICLES[vehicle].lessons;
  return (lessons ?? []).filter((lesson) => taught.includes(lesson.id));
}

/** Obstacles authored on segment `index` of the run map. */
function obstaclesOn(index: number): readonly SegmentObstacle[] {
  return getRunMap().levelData.segments.find((seg) => seg.index === index)?.obstacles ?? [];
}

/** How far past `obstacle` (m, downstream) a point is, and whether it is within its length. */
export function obstacleStation(frame: SegmentFrame, obstacle: SegmentObstacle, x: number, z: number): { along: number; within: boolean } {
  const across = obstacle.across ?? 0;
  const [px, , pz] = resolveSegmentAnchor(frame, { t: obstacle.at, lateral: across });
  const [ax, , az] = resolveSegmentAnchor(frame, { t: obstacle.at, lateral: across + 1 });
  const rx = ax - px;
  const rz = az - pz;
  const dx = x - px;
  const dz = z - pz;
  // Downstream is the right vector turned a quarter turn.
  return { along: dx * rz - dz * rx, within: Math.abs(dx * rx + dz * rz) <= obstacle.length / 2 + 0.6 };
}

/** Whether (x, z) is near the middle of the channel on `frame`. */
function isCentred(frame: SegmentFrame | null, x: number, z: number): boolean {
  if (!frame) return false;
  const { samples } = frame;
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < samples.length; i += 1) {
    const d = Math.hypot(x - samples[i]![0], z - samples[i]![2]);
    if (d < best) best = d;
  }
  return best <= CENTRE_HALF_WIDTH;
}

const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export interface LessonStepper {
  step(ctx: SimContext, dt: number): void;
}

export function createLessonStepper(): LessonStepper {
  const inputs = createLessonInputs();
  const result = createLessonStepResult();
  const flow = { u: 0, w: 0 };

  const begin = (ctx: SimContext, runId: number | null) => {
    const s = slot(ctx.run);
    s.runId = runId;
    s.machine = createLessonState(lessonsFor(ctx.game.state().vehicleType, getRunMap().levelData.lessons));
    s.prevButtons = ctx.input.buttons;
    s.prevWipeout = false;
    s.prevYaw = null;
    s.sinceJump = Number.POSITIVE_INFINITY;
    s.along.length = 0;
    s.heldLeft = false;
    s.heldRight = false;
    s.jumps = 0;
    s.returned = false;
    const view = writableLessonView(ctx.run);
    view.runId = runId;
    view.lesson = null;
    view.index = 0;
    view.total = s.machine.lessons.length;
    view.skipped = 0;
    view.progress = 0;
    view.attempts = 0;
    view.bailed = false;
    view.complete = false;
    view.version += 1;
    gameEvents.emit('lesson-view', undefined);
  };

  const publish = (run: Run, machine: LessonState) => {
    const view = writableLessonView(run);
    const lesson = activeLesson(machine);
    const complete = machine.lessons.length > 0 && machine.index >= machine.lessons.length;
    view.progress = lessonProgress(machine);
    if (
      view.lesson === lesson &&
      view.index === machine.index &&
      view.attempts === machine.attempts &&
      view.bailed === machine.bailed &&
      view.complete === complete
    ) {
      return;
    }
    view.lesson = lesson;
    view.index = machine.index;
    view.skipped = machine.skippedIds.length;
    view.attempts = machine.attempts;
    view.bailed = machine.bailed;
    view.complete = complete;
    view.version += 1;
    gameEvents.emit('lesson-view', undefined);
  };

  /** The obstacle of the active segment jumped this step, or -1. */
  const clearedObstacle = (ctx: SimContext, lesson: LessonDefinition | null): number => {
    const s = slot(ctx.run);
    if (!lesson) {
      s.along.length = 0;
      return -1;
    }
    const obstacles = obstaclesOn(lesson.segment);
    if (obstacles.length === 0) return -1;
    const frame = getSegmentFrame(lesson.segment);
    if (!frame || !ctx.vehicle.posOk) return -1;
    let cleared = -1;
    for (let i = 0; i < obstacles.length; i += 1) {
      const at = obstacleStation(frame, obstacles[i]!, ctx.vehicle.x, ctx.vehicle.z);
      const before = s.along[i];
      if (before !== undefined && before < 0 && at.along >= 0 && at.within && s.sinceJump <= LESSON_TUNING.JUMP_WINDOW_SEC) {
        cleared = i;
      }
      s.along[i] = at.along;
    }
    return cleared;
  };

  const observe = (ctx: SimContext, dt: number, lesson: LessonDefinition | null) => {
    const s = slot(ctx.run);
    const v = ctx.vehicle;
    const game = ctx.game.state();
    const yaw = ctx.camera.yaw;
    s.sinceJump += dt;
    if (s.jumps > 0) s.sinceJump = 0;

    inputs.dt = dt;
    // The segment under the player: the treadmill only reports entries forwards, and a rewind goes back.
    const under = v.posOk ? findSegmentFrameAt(getSegmentFrames(), v) : null;
    inputs.segmentIndex = under?.index ?? ctx.segmentIndex;
    inputs.turned = s.prevYaw === null ? 0 : Math.abs(wrapAngle(yaw - s.prevYaw));
    inputs.moveX = ctx.input.moveX;
    inputs.moveY = ctx.input.moveY;
    // A stroke is a paddle going down (Q / E, a trigger, a touch paddle).
    const left = ctx.input.paddleL > LESSON_TUNING.AXIS;
    const right = ctx.input.paddleR > LESSON_TUNING.AXIS;
    inputs.strokesLeft = left && !s.heldLeft ? 1 : 0;
    inputs.strokesRight = right && !s.heldRight ? 1 : 0;
    s.heldLeft = left;
    s.heldRight = right;
    inputs.cleared = clearedObstacle(ctx, lesson);
    inputs.coreTemp = getActiveSurvivalState()?.coreTemp ?? 1;
    inputs.bail = (ctx.input.buttons & InputButton.DODGE) !== 0 && (s.prevButtons & InputButton.DODGE) === 0;
    inputs.recovered = s.returned || (s.prevWipeout && !game.isWipeout);
    const wet = v.posOk && ctx.water.flowAt(v.x, v.z, flow);
    inputs.fieldless = !wet;
    inputs.reading = wet ? readWaterAt(v.x, v.z) : null;
    inputs.centred = v.posOk && isCentred(under, v.x, v.z);

    s.prevYaw = yaw;
    s.prevButtons = ctx.input.buttons;
    s.prevWipeout = game.isWipeout;
    s.jumps = 0;
    s.returned = false;
  };

  return {
    step(ctx, dt) {
      listen(ctx.run);
      const runId = getRunSession()?.runId ?? null;
      if (slot(ctx.run).runId !== runId || !slot(ctx.run).machine) begin(ctx, runId);
      const machine = slot(ctx.run).machine!;
      if (machine.lessons.length === 0 || machine.finished) return;

      observe(ctx, dt, activeLesson(machine));
      stepLessons(machine, inputs, result);
      publish(ctx.run, machine);

      if (result.bail && result.done === null) {
        const lesson = activeLesson(machine)!;
        // A boat puts its paddler out (the kayak capsizes, the raft throws them); on foot, a wipeout.
        if (VEHICLES[ctx.game.state().vehicleType].swims) {
          requestLessonBail(ctx.run);
        } else {
          ctx.game.state().setRespawnSegmentIndex(lesson.segment);
          ctx.game.state().setIsWipeout(true);
        }
      }
      if (result.done) {
        slot(ctx.run).along.length = 0;
        gameEvents.emit('lesson-done', { id: result.done.id, skipped: result.skipped });
      }
      if (result.rewindTo >= 0) {
        slot(ctx.run).along.length = 0;
        slot(ctx.run).prevYaw = null;
        gameEvents.emit('lesson-rewind', { segmentIndex: result.rewindTo });
      }
      if (result.finished) {
        gameEvents.emit('lessons-finished', {
          total: machine.lessons.length,
          skipped: machine.skippedIds.length,
        });
      }
    },
  };
}
