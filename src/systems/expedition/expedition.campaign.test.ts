/**
 * expedition.campaign.test.ts — an expedition run end to end with no browser (#684 B): the river
 * goes on past a fork without the treadmill ever reaching its end, the side the vehicle crosses on
 * is the channel it gets, what a run has spent comes with it, and running out ends it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GENERATION } from '../../constants/game';
import { createHeadlessRun, type HeadlessRun, type HeadlessRunOptions } from '../../sim/headless/createHeadlessRun';
import { createNamedPilot } from '../../sim/headless/pilots/registry';
import { runUntil } from '../../sim/headless/pilots/runUntil';
import { respawnHeadless } from '../../sim/headless/respawnHeadless';
import { readHeadless, scriptedHeadlessInput, stepHeadless } from '../../sim/headless/stepHeadless';
import { VEHICLE_KINDS } from '../../vehicles/vehicleKind';
import { runGameStore } from '../GameState';
import { getSegmentFrame, resolveSegmentAnchor } from '../map/segmentFrames';
import { NO_ASSISTS } from '../settings/access';
import { setLiveAssists } from '../settings/accessRuntime';
import { depthDifficulty, expeditionLaunch } from './channelPlan';
import { getExpeditionView, writableExpedition } from './expeditionRun';
import { RESERVES } from './expeditionTables';
import { reachAllowance } from './reserves';

let live: HeadlessRun | null = null;
beforeEach(() => setLiveAssists({ ...NO_ASSISTS }));
afterEach(() => {
  live?.dispose();
  live = null;
  setLiveAssists({ ...NO_ASSISTS });
});

const start = async (seed: number, options: Partial<HeadlessRunOptions> = {}): Promise<HeadlessRun> => {
  live?.dispose();
  live = await createHeadlessRun({ mapId: 'expedition', seed, ...expeditionLaunch(seed), vehicle: 'runner', ...options });
  return live;
};

interface Crossing {
  channel: number;
  /** Metres right of the gates' line's middle (looking downstream), a tenth of a second after it. */
  side: number;
}

/** Drive with the racer, respawning as a player does, until `until`. */
function drive(run: HeadlessRun, until: () => boolean, maxFrames: number): { held: number; crossings: Crossing[] } {
  const view = () => getExpeditionView(run.ctx.run);
  const pilot = createNamedPilot('racer', run, 0);
  const crossings: Crossing[] = [];
  let held = 0;
  let gateX = 0;
  let taken = view().reaches.length;
  while (run.clock.frame < maxFrames && !until() && !game(run).isJourneyComplete) {
    const result = runUntil(run, pilot, {
      maxFrames: maxFrames - run.clock.frame,
      batch: 6,
      until,
      onBatch: () => {
        // The treadmill wanted a segment and the river had none: it would be waiting at the fork.
        const newest = run.chunk.getActiveSegments().at(-1)!;
        const ahead = run.camera.position.z - newest.segmentPath.getPoint(1).z;
        if (ahead < GENERATION.THRESHOLD && !run.chunk.getMapManager().hasChunk!(run.chunk.getNextSegmentId())) held += 1;

        const { reaches, fork } = view();
        if (reaches.length > taken) {
          taken = reaches.length;
          crossings.push({ channel: reaches.at(-1)!.channel, side: run.body.translation().x - gateX });
        }
        const frame = readHeadless(run, () => getSegmentFrame(fork!.segment));
        if (frame) gateX = resolveSegmentAnchor(frame, { t: fork!.t, lateral: 0 })[0];
      },
    });
    if (result.stop === 'wipeout') respawnHeadless(run);
  }
  return { held, crossings };
}

const game = (run: HeadlessRun) => runGameStore(run.ctx.run).hook.getState();
const still = scriptedHeadlessInput({ version: 1, dtMs: 1000 / 60, frames: [[0, 0, 0, 0, 0, 0]] });

describe('the fork (#684 B)', () => {
  it('gives the side the vehicle crossed on, and the river goes on without the treadmill waiting', async () => {
    setLiveAssists({ ...NO_ASSISTS, nonLethal: true });
    const run = await start(7);
    const view = () => getExpeditionView(run.ctx.run);
    const { held, crossings } = drive(run, () => view().reaches.length > 3, 60 * 60 * 8);
    expect(view().depth).toBe(4);
    expect(crossings).toHaveLength(3);
    for (const { channel, side } of crossings) expect(side > 0 ? 1 : 0, `side ${side}`).toBe(channel);
    // Both ways were taken, or the line above proves half of what it says.
    expect(new Set(crossings.map((c) => c.channel)).size).toBe(2);
    expect(held).toBe(0);
    // Behind the vehicle the river is dropped, so an endless one is no longer than a long one.
    readHeadless(run, () => expect(run.map.levelData.segments.length).toBeLessThan(40));
  });

  it('carries what is left of warmth and time into the next reach', async () => {
    const run = await start(4, { expedition: { depth: 2, channel: 0 } });
    const live = readHeadless(run, () => writableExpedition().view);
    live.warmth = 0.5;
    let before = { warmth: 0, time: 0 };
    drive(run, () => {
      if (live.reaches.length === 1) before = { warmth: live.warmth, time: live.time };
      return live.reaches.length > 1;
    }, 60 * 180);
    const [, next] = live.reaches;
    expect(before.warmth).toBeLessThanOrEqual(0.5);
    expect(live.warmth).toBeCloseTo(before.warmth + RESERVES.warmth.pool, 1);
    expect(live.time - before.time).toBeCloseTo(reachAllowance(next!.length, depthDifficulty(next!.depth), 'runner'), -0.5);
  });
});

describe('the reserves (#684 B)', () => {
  it('a wipeout costs warmth and time and goes back to the pool; running out ends the run there', async () => {
    const run = await start(4, { expedition: { depth: 2, channel: 0 } });
    const live = readHeadless(run, () => writableExpedition().view);
    stepHeadless(run, 60, still);
    const { time } = live;
    readHeadless(run, () => game(run).setIsWipeout(true));
    expect(live).toMatchObject({ warmth: 1 - RESERVES.warmth.wipeout, wipeouts: 1, charged: 'reserves', over: null });
    expect(live.time).toBeCloseTo(time - RESERVES.time.wipeout, 5);
    respawnHeadless(run);

    live.time = 0.5;
    stepHeadless(run, 20, still);
    expect(game(run).isJourneyComplete).toBe(false);
    stepHeadless(run, 20, still);
    expect(live.over).toBe('time');
    expect(game(run).isJourneyComplete).toBe(true);
  });

  it('a non-lethal run spends nothing', async () => {
    setLiveAssists({ ...NO_ASSISTS, nonLethal: true });
    const run = await start(4);
    const { warmth, time } = getExpeditionView(run.ctx.run);
    stepHeadless(run, 60, still);
    readHeadless(run, () => game(run).setIsWipeout(true));
    expect(getExpeditionView(run.ctx.run)).toMatchObject({ warmth, time, charged: null });
  });
});

describe('the launch', () => {
  // The seeds whose first pool was gentlest: its bed came up through the player's spawn
  // (`launchDrop`, maps/registry.ts), and the vehicle was wedged between the two.
  it.each([2, 6])('seed %i: every vehicle gets away from the spawn', async (seed) => {
    for (const vehicle of VEHICLE_KINDS) {
      const run = await start(seed, { vehicle });
      const from = run.body.translation().z;
      stepHeadless(run, 60 * 12, createNamedPilot('novice', run, 0));
      expect(from - run.body.translation().z, vehicle).toBeGreaterThan(15);
    }
  });
});
