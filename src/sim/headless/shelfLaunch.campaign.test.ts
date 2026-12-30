/**
 * shelfLaunch.campaign.test.ts — every authored launch shelf launches (#681).
 *
 * No pilot gets low enough on a fall to cross a shelf, so the vehicle is put in the box of the
 * segment it has entered, moving downstream, and stepped.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { VEHICLE_TUNING } from '../../constants/vehicleTuning';
import type { MapRegistryId } from '../../maps/registry';
import { useGameStore } from '../../systems/GameState';
import { getShelfTrigger } from '../../systems/map/segmentFrames';
import { createCampaignRun, enterSegment } from './walkRiver';
import type { VehicleKind } from '../../vehicles/vehicleKind';
import { createHeadlessRun, type HeadlessRun } from './createHeadlessRun';
import { centrelinePilot } from './pilots/centreline';
import { stepHeadless } from './stepHeadless';

let run: HeadlessRun | null = null;
afterEach(() => {
  run?.dispose();
  run = null;
});

/** Enters `segment`, puts the vehicle in its shelf's box moving downstream, and counts launches. */
function crossShelf(live: HeadlessRun, segment: number): number {
  for (let index = useGameStore.getState().currentSegmentIndex; index <= segment; index += 1) enterSegment(live, index);
  live.commit();
  const trigger = getShelfTrigger(segment);
  expect(trigger, `segment ${segment} has a shelf`).not.toBeNull();
  let launches = 0;
  const off = live.ctx.events.on('shelfLaunch', () => {
    launches += 1;
  });
  const speed = VEHICLE_TUNING.shelfLaunch.speedThreshold + 6;
  live.body.setTranslation(trigger!.center, true);
  live.body.setLinvel({ x: trigger!.downstream.x * speed, y: 0, z: trigger!.downstream.z * speed }, true);
  stepHeadless(live, 3, centrelinePilot(live));
  off();
  return launches;
}

const day = { launchHour: 18, conditions: { temperature: 0, snowpackIndex: 0.3 } };

describe('launch shelves', () => {
  const cases: ReadonlyArray<[MapRegistryId, number, VehicleKind]> = [
    ['glacial', 12, 'runner'],
    ['glacial', 12, 'raft'],
    ['lumber', 10, 'runner'],
    ['meander', 14, 'runner'],
  ];
  for (const [mapId, segment, vehicle] of cases) {
    it(`${mapId} ${segment} launches the ${vehicle}, once`, async () => {
      run = await createHeadlessRun({ mapId, vehicle, ...day });
      expect(crossShelf(run, segment)).toBe(1);
    });
  }

  it('the meander reached by hand-off launches at its global segment', async () => {
    run = await createCampaignRun(day);
    // The meander starts at global segment 34, so its segment 14 is 48 (handoffChain).
    expect(crossShelf(run, 48)).toBe(1);
    expect(run.activeMapId).toBe('meander');
  });

  it('no shelf launches where none is authored', async () => {
    run = await createHeadlessRun({ mapId: 'hydro', ...day });
    enterSegment(run, 7);
    run.commit();
    expect(getShelfTrigger(7)).toBeNull();
  });
});
