/**
 * levelLessons.ts — what the schema cannot say about `lessons[]` (1.1): each id once, a segment the
 * map authors, one kind per predicate, and a hurdle that names an obstacle of that segment.
 */
import type { LevelData } from '../systems/map/MapSystem.types';
import type { LessonPredicate } from '../systems/lessons/lessonTypes';
import type { ValidationError } from './validationReport';

/** Why a predicate cannot be read, or null. */
function predicateFault(spec: LessonPredicate, obstacles: number): string | null {
  const keys = Object.keys(spec).filter((key) => key !== 'seconds');
  if (keys.length !== 1) return 'a predicate has exactly one kind';
  if (('water' in spec) !== ('seconds' in spec)) return '"seconds" goes with "water", and "water" needs it';
  if ('hurdle' in spec && spec.hurdle >= obstacles) return `hurdle ${spec.hurdle} names no obstacle on the lesson's segment`;
  if ('all' in spec) {
    for (const part of spec.all) {
      const fault = predicateFault(part, obstacles);
      if (fault) return fault;
    }
  }
  return null;
}

export function validateLessons(level: LevelData, errors: ValidationError[]): void {
  const seen = new Set<string>();
  (level.lessons ?? []).forEach((lesson, i) => {
    const fail = (error: string, suggestion: string) => errors.push({ field: `lessons[${i}]`, error, suggestion });
    if (seen.has(lesson.id)) fail(`Duplicate lesson id: ${lesson.id}`, 'Teach each beat once per map');
    seen.add(lesson.id);
    const segment = level.segments.find((seg) => seg.index === lesson.segment);
    if (!segment) {
      fail(`Lesson segment ${lesson.segment} does not name a segment in this map`, 'Use an authored segment index');
      return;
    }
    const fault = predicateFault(lesson.complete, segment.obstacles?.length ?? 0);
    if (fault) fail(fault, 'See systems/lessons/lessonTypes.ts');
  });
}
