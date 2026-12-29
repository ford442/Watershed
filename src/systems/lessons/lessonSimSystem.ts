/**
 * lessonSimSystem — SimCore's `lessons` system: the entry-side facade.
 *
 * Order 46: after the hazards (45), before scoring (90) and the vehicle step (95), so a bail asked
 * for this step reaches the boat's own step, and a rewind moves the body before it is stepped.
 * What the vehicles report at 95 is heard at the next step, in the page and headless alike.
 *
 * Lazy per map, as the hazards are: only a map that authors `lessons[]` fetches the runtime
 * (lessonRuntime.ts), and `isLessonRuntimeSettled()` joins the harness readiness gate so a
 * scripted run's frame 0 never races the fetch.
 *
 * There is no `reset`: a respawn resets the sim, and the lessons must stand through it. They start
 * over with a new run session (lessonRuntime.ts).
 */
import type { SimSystem } from '../../sim/core/SimCore';
import { lazyModule } from '../../utils/lazyModule';
import { getRunMap } from '../journey/runSession';
import type { LessonStepper } from './lessonRuntime';

export const LESSON_SIM_ORDER = 46;

const runtimeModule = lazyModule(() => import('./lessonRuntime'));

function runMapAuthorsLessons(): boolean {
  const lessons = getRunMap().levelData.lessons;
  return Array.isArray(lessons) && lessons.length > 0;
}

/** Fetch the lesson runtime now (headless runs and tests). */
export function loadLessonRuntime(): Promise<unknown> {
  return runtimeModule.load();
}

/** True once the run map's lessons can step: it authors none, or the runtime has loaded. */
export function isLessonRuntimeSettled(): boolean {
  if (!runMapAuthorsLessons()) return true;
  if (runtimeModule.get()) return true;
  void runtimeModule.load().catch(() => {});
  return false;
}

export function createLessonSimSystem(): SimSystem {
  let stepper: LessonStepper | null = null;
  return {
    id: 'lessons',
    order: LESSON_SIM_ORDER,
    step(ctx, dt) {
      if (ctx.paused || !runMapAuthorsLessons()) return;
      if (!stepper) {
        const mod = runtimeModule.get();
        if (!mod) {
          void runtimeModule.load().catch(() => {});
          return;
        }
        stepper = mod.createLessonStepper();
      }
      stepper.step(ctx, dt);
    },
  };
}
