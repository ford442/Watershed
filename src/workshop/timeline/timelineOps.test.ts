/**
 * Timeline edits (#611 B): every segment reference follows its segment, the
 * finish stays at the end, the spline grows and shrinks with the river, and
 * the result is still a level the schema accepts.
 */
import { describe, expect, it } from 'vitest';
import { validate } from '../../formats/level.validate';
import { createBlankRiver } from '../workshopTemplates';
import type { LevelData } from '../../systems/map/MapSystem.types';
import { MAX_SEGMENTS, duplicateSegment, extendTrack, insertSegment, moveSegment, removeSegment, trimTrack } from './timelineOps';

/** A blank river with a hazard on 1, a water event on 3, a respawn pointing at 1 and a checkpoint on 3. */
function river(): LevelData {
  const level = createBlankRiver();
  level.segments[1] = { ...level.segments[1]!, name: 'Jam' };
  level.segments[3] = { ...level.segments[3]!, name: 'Pulse', safeZone: { yMin: -20, yMax: 20, respawnAt: 1 } };
  level.hazards = [{ id: 'logJam-1', kind: 'logJam', segmentIndex: 1, trigger: { type: 'proximity', distance: 120 } }];
  level.hydroEvents = [{ id: 'inflowPulse-3', kind: 'inflowPulse', segmentIndex: 3 }];
  level.spawns = { ...level.spawns, checkpoints: [{ segment: 3, position: [0, 0, -100] }] };
  return level;
}

const names = (l: LevelData) => l.segments.map((s) => s.name);

describe('timeline ops', () => {
  it('moves a segment and renumbers everything that points at it', () => {
    const level = moveSegment(river(), 1, 3);
    expect(names(level)).toEqual(['Segment 1', 'Segment 3', 'Pulse', 'Jam', 'Segment 5']);
    expect(level.segments.map((s) => s.index)).toEqual([0, 1, 2, 3, 4]);
    expect(level.hazards?.map((h) => [h.id, h.segmentIndex])).toEqual([['logJam-1', 3]]);
    expect(level.hydroEvents?.[0]?.segmentIndex).toBe(2);
    expect(level.segments[2]?.safeZone?.respawnAt).toBe(3);
    expect(level.spawns.checkpoints?.[0]?.segment).toBe(2);
    expect(level.world.track.waypoints).toEqual(createBlankRiver().world.track.waypoints);
    expect(validate(level)).toBe(true);
  });

  it('carries a lesson with its segment, never copies it, and drops it with the segment', () => {
    const taught = river();
    taught.lessons = [{ id: 'jump', segment: 1, prompt: 'jump', complete: { look: 90 } }];
    expect(moveSegment(taught, 1, 3).lessons?.map((l) => l.segment)).toEqual([3]);
    const copied = duplicateSegment(taught, 1);
    expect(copied.lessons?.map((l) => l.segment)).toEqual([1]);
    expect(validate(copied)).toBe(true);
    expect(removeSegment(taught, 1).lessons).toBeUndefined();
  });

  it('keeps the finish on the last segment', () => {
    const level = moveSegment(river(), 4, 0);
    expect(level.segments.filter((s) => s.journeyComplete).map((s) => s.index)).toEqual([4]);
    expect(level.segments[0]?.name).toBe('Segment 5');
  });

  it('adds a segment: one more in the track, one segment length more spline', () => {
    const before = river();
    const level = insertSegment(before, 5);
    expect(level.segments).toHaveLength(6);
    expect(level.world.track.totalSegments).toBe(before.world.track.totalSegments + 1);
    expect(level.world.track.waypoints).toHaveLength(before.world.track.waypoints.length + 1);
    expect(level.segments[5]?.journeyComplete).toBe(true);
    expect(level.segments[4]?.journeyComplete).toBeUndefined();
    expect(validate(level)).toBe(true);
  });

  it('duplicates a segment with its hazard under a fresh id', () => {
    const level = duplicateSegment(river(), 1);
    expect(names(level).slice(0, 3)).toEqual(['Segment 1', 'Jam', 'Jam (copy)']);
    expect(level.hazards?.map((h) => [h.id, h.segmentIndex])).toEqual([
      ['logJam-1', 1],
      ['logJam-1-2', 2],
    ]);
    expect(level.hydroEvents?.[0]?.segmentIndex).toBe(4);
    expect(validate(level)).toBe(true);
  });

  it('deletes a segment with its hazard; a respawn that pointed at it falls back upstream', () => {
    const level = removeSegment(river(), 1);
    expect(names(level)).toEqual(['Segment 1', 'Segment 3', 'Pulse', 'Segment 5']);
    expect(level.hazards).toBeUndefined();
    expect(level.segments[2]?.safeZone?.respawnAt).toBe(0);
    expect(level.world.track.totalSegments).toBe(river().world.track.totalSegments - 1);
    expect(validate(level)).toBe(true);
    expect(removeSegment(removeSegment(removeSegment(removeSegment(level, 0), 0), 0), 0).segments).toHaveLength(1);
  });

  it('refuses what it cannot do, returning the level itself (no undo step)', () => {
    const level = river();
    expect(moveSegment(level, 0, 9)).toBe(level);
    expect(removeSegment({ ...level, segments: level.segments.slice(0, 1) }, 0).segments).toHaveLength(1);
    let full = level;
    while (full.segments.length < MAX_SEGMENTS) full = insertSegment(full, full.segments.length);
    expect(insertSegment(full, 0)).toBe(full);
    expect(validate(full)).toBe(true);
  });

  it('keeps a campaign map’s negative pre-roll base', () => {
    const level = createBlankRiver();
    level.segments = level.segments.map((s, i) => ({ ...s, index: i - 2 }));
    level.hazards = [{ id: 'h', kind: 'iceBridge', segmentIndex: -2, trigger: { type: 'proximity', distance: 120 } }];
    const moved = moveSegment(level, 0, 4);
    expect(moved.segments.map((s) => s.index)).toEqual([-2, -1, 0, 1, 2]);
    expect(moved.hazards?.[0]?.segmentIndex).toBe(2);
  });

  it('extends the spline along its end and trims it back', () => {
    const line = [
      [0, 0, 0],
      [0, 0, -10],
    ];
    expect(extendTrack(line, 5)).toEqual([...line, [0, 0, -15]]);
    expect(trimTrack([...line, [0, 0, -15]], 5)).toEqual(line);
    expect(trimTrack(line, 4)).toEqual([
      [0, 0, 0],
      [0, 0, -6],
    ]);
    expect(trimTrack(line, 50)).toHaveLength(2);
  });
});
