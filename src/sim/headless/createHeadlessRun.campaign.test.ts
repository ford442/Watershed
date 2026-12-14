/**
 * createHeadlessRun.campaign.test.ts — what a headless run is built of (#556 B.1).
 *
 * Structure only; the run's numbers are pinned to the browser's in headless.campaign.test.ts.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { PLAYER_SPAWN } from '../../constants/game';
import { getRegisteredBathymetryCount } from '../../systems/water/bathymetrySampler';
import { createHeadlessRun, type HeadlessRun } from './createHeadlessRun';

let live: HeadlessRun | null = null;
afterEach(() => {
  live?.dispose();
  live = null;
});

describe('createHeadlessRun', () => {
  it('registers the page\'s systems, the world step, the runner and the tuner, in the page\'s order', async () => {
    live = await createHeadlessRun({ mapId: 'meander' });
    expect(live.ctx.sim.getSystemIds()).toEqual([
      'weather-director',
      'sky-clock',
      'chunk-biome',
      'gameplay-profile',
      'survival',
      'hazards',
      'pillars',
      'score',
      'physics-world',
      'vehicle-runner',
      'vehicle-tuner',
    ]);
  });

  it('builds the treadmill\'s seven live segments as colliders and SWE beds, the runner at its spawn', async () => {
    live = await createHeadlessRun({ mapId: 'meander' });
    // The meander starts at segment -3 (a glacial lead-in); the pool holds MAX_ACTIVE_SEGMENTS = 7.
    expect(live.segmentWorld.ids()).toEqual([-3, -2, -1, 0, 1, 2, 3]);
    // Seven hulls and the runner's capsule. No pool floor boxes: a flooded segment (`typeOverride:
    // 'pond'`) used to mount a safety floor at an absolute y = -8, which on a descending river was
    // a shelf under whatever passed (it grounded the delta's raft); #617 A took it off the page too.
    expect(live.world.colliders.len()).toBe(7 + 1);
    const p = live.body.translation();
    expect([p.x, p.y, p.z]).toEqual([...PLAYER_SPAWN.position]);
    // Every live segment has its bed: segment 0 too, since the spare pool slots stopped withdrawing it (#577 A.3).
    expect(getRegisteredBathymetryCount()).toBe(7);
  });

  it('runs the shipped WASM field at the preset\'s budget, and none at low', async () => {
    live = await createHeadlessRun({ mapId: 'meander', quality: 'medium' });
    expect(live.water.grid).not.toBeNull();
    expect(live.water.budget.enabled).toBe(true);
    live.dispose();
    live = await createHeadlessRun({ mapId: 'meander', quality: 'low' });
    expect(live.water.grid).toBeNull();
  });

  it('drops its run on dispose: the context is gone, and the process holds nothing of it', async () => {
    const run = await createHeadlessRun({ mapId: 'meander' });
    expect(getRegisteredBathymetryCount()).toBe(7);
    run.dispose();
    expect(run.ctx.run.disposed).toBe(true);
    // The active run is the browser's again, and it never saw the headless run's beds.
    expect(getRegisteredBathymetryCount()).toBe(0);
  });
});
