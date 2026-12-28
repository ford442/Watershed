/**
 * Verify river (#611 B), in Node: what the worker runs — the novice pilot over
 * a Workshop river on its backing map — finishes a river built from the
 * timeline, and marks its finish on the river's own last segment.
 */
import { describe, expect, it } from 'vitest';
import { runReport } from '../../sim/headless/report/runReport';
import { createUserRiver } from '../../systems/map/userRiverSession';
import { segmentFrame } from '../placement/segmentFrame';
import { createBlankRiver } from '../workshopTemplates';
import { duplicateSegment, insertSegment, moveSegment } from '../timeline/timelineOps';

const verify = (level: ReturnType<typeof createBlankRiver>) =>
  runReport({ map: 'meander', pilot: 'novice', river: createUserRiver('verify-test', level), maxFrames: 24_000 });

describe('Verify river (headless novice)', () => {
  it('finishes the blank river at its last segment', async () => {
    const report = await verify(createBlankRiver());
    expect(report.finished).toBe(true);
    expect(report.finishSegment).toBe(4);
    expect(report.furthestSegment).toBeGreaterThanOrEqual(4);
  }, 120_000);

  it('traces the line it took on the river as drawn, and changes nothing else by it', async () => {
    const level = createBlankRiver();
    const plain = await verify(level);
    const traced = await runReport({
      map: 'meander',
      pilot: 'novice',
      river: createUserRiver('verify-test', level),
      maxFrames: 24_000,
      tracePath: true,
    });
    const { trace, ...rest } = traced;
    expect({ ...rest, wallMs: 0, simPerWall: 0 }).toEqual({ ...plain, wallMs: 0, simPerWall: 0 });
    expect(trace!.legs).toHaveLength(traced.deaths.length + 1);
    expect(trace!.deaths).toHaveLength(traced.deaths.length);
    // Down the whole river, inside the canyon and above its floor.
    const line = trace!.legs.flat();
    expect(line.length).toBeGreaterThan(50);
    expect(new Set(line.map(([segment]) => segment)).size).toBe(level.segments.length);
    for (const [segment, t, lateral, rise] of line) {
      const { canyonWidth } = segmentFrame(level, segment)!;
      expect(t).toBeGreaterThanOrEqual(0);
      expect(t).toBeLessThanOrEqual(1);
      expect(Math.abs(lateral)).toBeLessThan(canyonWidth / 2 + 1);
      expect(rise).toBeGreaterThan(-5);
      expect(rise).toBeLessThan(15);
    }
    expect(trace!.end[0]).toBe(traced.finishSegment);
  }, 120_000);

  it('finishes a river reshaped on the timeline (added, duplicated, moved), at its new end', async () => {
    let level = createBlankRiver();
    level = insertSegment(level, 5);
    level = duplicateSegment(level, 2);
    level = moveSegment(level, 0, 3);
    expect(level.segments).toHaveLength(7);
    const report = await verify(level);
    expect(report.finished).toBe(true);
    expect(report.finishSegment).toBe(6);
  }, 120_000);
});
