/**
 * lessonSight.ts — how far off the log a jump prompt points at is, for a pilot's view: what a
 * player judges by eye.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import { getRunMap } from '../../systems/journey/runSession';
import { obstacleStation } from '../../systems/lessons/lessonRuntime';
import type { LessonDefinition } from '../../systems/lessons/lessonTypes';
import { getSegmentFrame } from '../../systems/map/segmentFrames';

/** Metres downstream to the nearest obstacle still ahead on a jump lesson's segment. */
export function distanceToHurdle(lesson: LessonDefinition, at: { x: number; z: number }): number | null {
  if (lesson.id !== 'jump') return null;
  const frame = getSegmentFrame(lesson.segment);
  const obstacles = getRunMap().levelData.segments.find((seg) => seg.index === lesson.segment)?.obstacles;
  if (!frame || !obstacles) return null;
  let nearest: number | null = null;
  for (const obstacle of obstacles) {
    const { along } = obstacleStation(frame, obstacle, at.x, at.z);
    if (along < 0 && (nearest === null || -along < nearest)) nearest = -along;
  }
  return nearest;
}
