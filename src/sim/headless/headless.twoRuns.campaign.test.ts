/**
 * headless.twoRuns.campaign.test.ts — two runs alive, no cross-talk (#658 A).
 *
 * `headless.interleave` compares what two runs report; this compares what they
 * hold: run A is stepped into the river, frozen, and every slot it has made is
 * hashed (`runDigest`), its SWE field's cells with it. Run B then takes
 * 600 steps on another map. A's hashes must not move, in any slot.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { runDigest } from '../core/runDigest';
import { activeRun, disposeRun, getBrowserRun, withRun } from '../core/runScope';
import { useGameStore } from '../../systems/GameState';
import { runEvents } from '../../systems/events/GameEvents';
import { useSessionStore } from '../../systems/session/sessionStore';
import { createHeadlessRun, type HeadlessRun, type HeadlessRunOptions } from './createHeadlessRun';
import { stepHeadless } from './stepHeadless';
import { centrelinePilot } from './pilots/centreline';

const A: HeadlessRunOptions = { mapId: 'meander', launchHour: 18, conditions: { temperature: 0, snowpackIndex: 0.3 }, quality: 'medium' };
/** The dam at 14:00: hazards, a release and the router all have work to do. */
const B: HeadlessRunOptions = { ...A, mapId: 'hydro', launchHour: 14, quality: 'high' };

const runs: HeadlessRun[] = [];
afterEach(() => {
  for (const run of runs.splice(0)) run.dispose();
});

async function start(options: HeadlessRunOptions): Promise<HeadlessRun> {
  const run = await createHeadlessRun(options);
  runs.push(run);
  return run;
}

describe('two runs alive in one process (#658 A)', () => {
  it('600 steps of run B leave every slot of run A byte-identical', async () => {
    const a = await start(A);
    stepHeadless(a, 600, centrelinePilot(a), { commitEvery: 60 });
    const before = runDigest(a.ctx.run);
    // It is a run worth freezing: the slots that carry a run are made and it has moved.
    for (const slot of ['sim-core', 'game-store', 'run-session', 'segment-frames', 'swe-height-field', 'swe-stage-window', 'swe-checksum', 'split-recorder']) {
      expect(before).toHaveProperty(slot);
    }

    const b = await start(B);
    const bStart = runDigest(b.ctx.run);
    stepHeadless(b, 600, centrelinePilot(b), { commitEvery: 60 });

    expect(runDigest(a.ctx.run)).toEqual(before);
    // The digest sees movement: B's did.
    const bEnd = runDigest(b.ctx.run);
    for (const slot of ['sim-core', 'game-store', 'swe-stage-window']) expect(bEnd[slot]).not.toBe(bStart[slot]);

    // And A steps on from where it was.
    stepHeadless(a, 60, centrelinePilot(a), { commitEvery: 60 });
    const after = runDigest(a.ctx.run);
    for (const slot of ['sim-core', 'game-store', 'swe-stage-window', 'swe-checksum']) expect(after[slot]).not.toBe(before[slot]);
  });

  it("a run in the page leaves the page's own run, its listeners and the player's session alone", async () => {
    // The page's run, as the Workshop finds it: made, with a listener and some state.
    const page = getBrowserRun();
    withRun(page, () => {
      useGameStore.setState({ score: 41, currentSegmentIndex: 3 });
      runEvents(page).on('segment-enter', () => useGameStore.setState({ score: 0 }));
    });
    const before = runDigest(page);
    const session = JSON.stringify(useSessionStore.getState());

    const b = await start(B);
    stepHeadless(b, 600, centrelinePilot(b), { commitEvery: 60 });
    expect(activeRun()).toBe(b.ctx.run);

    expect(runDigest(page)).toEqual(before);
    expect(JSON.stringify(useSessionStore.getState())).toBe(session);
    disposeRun(page);
  });
});
