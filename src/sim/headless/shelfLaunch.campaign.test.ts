/**
 * shelfLaunch.campaign.test.ts — the authored launch shelf fires wherever it is
 * authored: glacial 12, lumber 10, and the Meander's when the run reaches it by
 * seamless hand-off (its global index is not 14).
 *
 * The vehicle is put in the shelf's trigger box at speed and stepped once: the
 * test is that the run's own shelf is there, and that the vehicle step reads it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { MapRegistryId } from '../../maps/registry';
import { performSeamlessMapHandoff } from '../../experience/hooks/seamlessMapHandoff';
import type { TrackManagerRef } from '../../components/TrackManager';
import { runEvents } from '../../systems/events/GameEvents';
import { getSegmentShelf } from '../../systems/map/segmentFrames';
import { createHeadlessRun, type HeadlessRun } from './createHeadlessRun';
import { stepHeadless } from './stepHeadless';
import { centrelinePilot } from './pilots/centreline';
import { createNamedPilot } from './pilots/registry';
import { runUntil } from './pilots/runUntil';
import { REPORT_DEFAULTS } from './report/runReport';

let run: HeadlessRun | null = null;
afterEach(() => {
  run?.dispose();
  run = null;
});

async function start(mapId: MapRegistryId, vehicle: 'runner' | 'raft' = 'runner') {
  const trackManagerRef = { current: null as TrackManagerRef | null };
  const seamlessHandoffRef = { current: false };
  run = await createHeadlessRun({
    mapId,
    vehicle,
    launchHour: REPORT_DEFAULTS.launchHour,
    conditions: REPORT_DEFAULTS.conditions,
    onSeamlessHandoff: ({ segmentIndex, fromMapId }) => {
      performSeamlessMapHandoff(
        {
          trackManagerRef,
          seamlessHandoffRef,
          resetDefaultMapRun: () => {},
          setBiomeContext: () => {},
          setActiveDefaultMapId: () => {},
        },
        fromMapId,
        segmentIndex,
      );
    },
  });
  trackManagerRef.current = run as unknown as TrackManagerRef;
  // Past the boot hold, which keeps the vehicle at spawn until there is ground under it.
  runUntil(run, createNamedPilot('cautious', run, 0), { maxFrames: 180, batch: 30 });
  return run;
}

/** Walk the treadmill to segment `index`, then cross its shelf; how many times it launched. */
function crossShelf(live: HeadlessRun, index: number): number {
  while (live.chunk.getNextSegmentId() <= index + 1) expect(live.chunk.appendForHarness()).toBe(true);
  live.chunk.synthesizeSegmentEnter(index);
  live.commit();
  const shelf = getSegmentShelf(index);
  expect(shelf, `segment ${index} has a shelf`).not.toBeNull();

  let launches = 0;
  const off = runEvents(live.ctx.run).on('shelfLaunch', () => {
    launches += 1;
  });
  const { center, downstream } = shelf!;
  live.body.setTranslation(center, true);
  live.body.setLinvel({ x: downstream.x * 16, y: 0, z: downstream.z * 16 }, true);
  stepHeadless(live, 3, centrelinePilot(live));
  off();
  return launches;
}

describe('the launch shelf, on the segment that authors it', () => {
  it.each<[MapRegistryId, number]>([
    ['glacial', 12],
    ['lumber', 10],
    ['meander', 14],
  ])('%s segment %i', async (mapId, index) => {
    expect(crossShelf(await start(mapId), index)).toBe(1);
  });

  it('fires under the raft too', async () => {
    expect(crossShelf(await start('glacial', 'raft'), 12)).toBe(1);
  });

  it("the Meander's box is where it was before #681, from the segment's start", async () => {
    const live = await start('meander');
    while (live.chunk.getNextSegmentId() <= 14) expect(live.chunk.appendForHarness()).toBe(true);
    live.commit();
    const spawn = live.chunk.getSegmentSpawnPoint(14)!;
    const { center, downstream } = getSegmentShelf(14)!;
    expect(center.x - spawn.x).toBeCloseTo(-13, 4);
    expect(center.y - spawn.y).toBeCloseTo(-19.3278, 3);
    expect(center.z - spawn.z).toBeCloseTo(-2.6515, 3);
    expect(downstream).toEqual({ x: 0, y: 0, z: -1 });
  });

  it('the Meander reached by hand-off: its fall is not segment 14 there', async () => {
    const live = await start('lumber');
    // Lumber's 16 segments, then the Meander's from its segment 0: its 14 is global 30.
    expect(crossShelf(live, 30)).toBe(1);
    expect(live.activeMapId).toBe('meander');
    expect(getSegmentShelf(14)).toBeNull();
  });
});
