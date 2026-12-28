/**
 * riverLayout.campaign.test.ts — the Workshop draws the river the treadmill builds (#668 D).
 *
 * A player river is run headless, and the treadmill walked past its last authored segment; every
 * authored segment's control points must be the ones the Workshop's frames (`segmentFrame`, what
 * the viewport, the gizmo, Verify's line and the live preview draw from) stand on.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { layoutRiver } from '../../systems/map/riverLayout';
import { hashUserRiverLevel } from '../../systems/map/userRiverSession';
import { levelToEditorSegments } from '../../workshop/editorSegments';
import { segmentFrame } from '../../workshop/placement/segmentFrame';
import { levelFromCampaignMap } from '../../workshop/workshopTemplates';
import { createHeadlessRun, type HeadlessRun } from './createHeadlessRun';
import { withRun } from '../core/runScope';

const points = (vs: ReadonlyArray<{ x: number; y: number; z: number }>) => vs.map((v) => [v.x, v.y, v.z]);

let run: HeadlessRun | null = null;
afterEach(() => {
  run?.dispose();
  run = null;
});

describe('one river layout', () => {
  it('puts every authored segment where the treadmill puts it, whatever the waypoints say', async () => {
    // The meander: 23 segments past its pre-roll, ponds, a waterfall, and more than one pool full.
    const level = levelFromCampaignMap('meander');
    level.world.track.waypoints = level.world.track.waypoints.map(([x, y, z]) => [x! + 500, y! + 40, z!]);
    const last = Math.max(...level.segments.map((s) => s.index));
    run = await createHeadlessRun({
      mapId: 'meander',
      river: { id: 'layout-test', label: 'layout', level, hash: hashUserRiverLevel(level) },
    });

    const built = new Map<number, number[][]>();
    const collect = () => {
      for (const segment of run!.chunk.getActiveSegments()) built.set(segment.id, points(segment.points!));
    };
    collect();
    while (run.chunk.getNextSegmentId() <= last) {
      withRun(run.ctx.run, () => expect(run!.chunk.appendForHarness()).toBe(true));
      collect();
    }

    const rows = levelToEditorSegments(level);
    const played = level.segments.map((s) => s.index).filter((i) => i >= 0);
    expect(played.length).toBeGreaterThan(14);
    for (const index of played) {
      const frame = segmentFrame(level, index)!;
      expect(points(frame.path.points), `segment ${index}`).toEqual(built.get(index));
      expect(rows.find((r) => r.index === index)!.length).toBe(frame.pathLength);
    }

    // The copied pre-roll (never built for a player river) ends where segment 0 begins.
    const layout = layoutRiver(level);
    const [end, begin] = [layout.get(-1)!.pathPoints.at(-1)!, layout.get(0)!.pathPoints[0]!];
    expect(end.distanceTo(begin)).toBeLessThan(1e-9);
  });
});
