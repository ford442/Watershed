/**
 * Verify river (#611 B), in Node: what the worker runs — the novice pilot over
 * a Workshop river on its backing map — finishes a river built from the
 * timeline, and marks its finish on the river's own last segment.
 */
import { describe, expect, it } from 'vitest';
import { runReport } from '../../sim/headless/report/runReport';
import { createUserRiver } from '../../systems/map/userRiverSession';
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
