/** The bonuses a run is paid, wherever it is stepped (#682 B1). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../maps/levelsSync';
import { createRun, enterRun, type Run } from '../sim/core/runScope';
import { runEvents, type SegmentEnterDetail } from '../systems/events/GameEvents';
import { runGameStore } from '../systems/GameState';
import { initRunSession, recordUprightDistance } from '../systems/journey/runSession';
import { launchHourScoreMultiplier } from '../systems/map/flowForecast';
import type { SetPieceKind } from '../systems/map/setPiece';
import { resetScoreSystemState } from '../systems/score/ScoreSystem';
import { listenForRunRewards } from './runRewards';

let pieces: Record<number, SetPieceKind> = {};
vi.mock('../systems/map/liveChunkManager', () => ({
  liveSetPieceAt: (index: number) => ({ kind: pieces[index] ?? 'none', intensity: 0, cameraShake: 0 }),
  getLiveChunkManager: () => null,
}));

let run: Run;
const store = () => runGameStore(run).hook;
const score = () => store().getState().score;
const enter = (segmentIndex: number, over: Partial<SegmentEnterDetail> = {}) => {
  store().getState().setCurrentSegmentIndex(segmentIndex);
  runEvents(run).emit('segment-enter', {
    segmentIndex,
    flowSpeed: 1,
    gravityMultiplier: undefined,
    slipperiness: 0,
    segmentState: 'Normal',
    surviveBonus: 0,
    washedOutGap: false,
    forceVehicle: null,
    ...over,
  });
};
const FLOODED = { segmentState: 'Flooded', surviveBonus: 300 } as const;
const FLOOD_PAY = Math.round(300 * launchHourScoreMultiplier('Flooded'));

beforeEach(() => {
  pieces = {};
  run = createRun('rewards');
  enterRun(run);
  initRunSession({ mapId: 'delta', launchHour: 12, placedCacheIds: [], journeyMode: 'single' });
  listenForRunRewards(run);
});

describe('listenForRunRewards', () => {
  it('pays for leaving a flooded segment on the river, once', () => {
    enter(4, FLOODED);
    expect(score()).toBe(0);
    enter(4, FLOODED); // the treadmill saying it again is not leaving it
    expect(score()).toBe(0);
    enter(5);
    expect(score()).toBe(FLOOD_PAY);
    enter(6);
    expect(score()).toBe(FLOOD_PAY);
  });

  it('pays nothing for a flooded segment the player wiped out in', () => {
    enter(4, FLOODED);
    store().getState().setIsWipeout(true);
    store().getState().setIsWipeout(false);
    resetScoreSystemState();
    enter(5);
    expect(score()).toBe(0);
  });

  it('pays for a fall on landing in its pool, once until the run resets', () => {
    pieces = { 7: 'waterfall', 8: 'splash' };
    enter(7);
    enter(8);
    enter(7);
    enter(8);
    expect(score()).toBe(500);
    resetScoreSystemState();
    enter(7);
    enter(8);
    expect(score()).toBe(500);
  });

  it('keeps the first segment through the reset that starts the run, and drops one of the run before', () => {
    enter(0, FLOODED);
    resetScoreSystemState();
    enter(1);
    expect(score()).toBe(FLOOD_PAY);
    enter(2, FLOODED);
    store().getState().setCurrentSegmentIndex(0); // a restart: back at the start, then the reset
    resetScoreSystemState();
    enter(0);
    expect(score()).toBe(0);
  });

  it('pays a dodge, and the upright metres when the journey ends', () => {
    runEvents(run).emit('player-near-miss', { speed: 12 });
    expect(score()).toBe(200);
    recordUprightDistance(10.75);
    store().getState().setJourneyComplete();
    expect(score()).toBe(221);
    expect(store().getState().latestReward?.tier).toBe('UprightRun');
  });
});
