/** What a segment's events write into the run, on the page's bus and a headless one alike (#682 B1). */
import { beforeEach, describe, expect, it } from 'vitest';
import '../maps/levelsSync';
import { getMapSurvivalMetadata } from '../maps/survivalMetadata';
import { createRun, withRun, type Run } from '../sim/core/runScope';
import { runEvents, type SegmentEnterDetail } from '../systems/events/GameEvents';
import { runGameStore } from '../systems/GameState';
import { initRunSession } from '../systems/journey/runSession';
import { listenForSegmentEntry } from './segmentEntry';

const entered = (over: Partial<SegmentEnterDetail>): SegmentEnterDetail => ({
  segmentIndex: 0,
  flowSpeed: 1,
  gravityMultiplier: undefined,
  slipperiness: 0,
  segmentState: 'Normal',
  surviveBonus: 0,
  washedOutGap: false,
  forceVehicle: null,
  ...over,
});

let run: Run;
beforeEach(() => {
  run = createRun('segment-entry');
  withRun(run, () => initRunSession({ mapId: 'glacial', launchHour: 12, placedCacheIds: [], journeyMode: 'single' }));
});

const enter = (over: Partial<SegmentEnterDetail>) => withRun(run, () => runEvents(run).emit('segment-enter', entered(over)));

describe('listenForSegmentEntry', () => {
  it('follows the player, their checkpoint and the gravity', () => {
    listenForSegmentEntry(run);
    const [first, second] = getMapSurvivalMetadata('glacial').checkpoints!;
    enter({ segmentIndex: second!.segment - 1, gravityMultiplier: 1.6 });
    const game = () => runGameStore(run).hook.getState();
    expect(game().currentSegmentIndex).toBe(second!.segment - 1);
    expect(game().respawnSegmentIndex).toBe(first!.segment);
    expect(game().waterfallGravityMultiplier).toBe(1.6);
    // A segment that authors none pulls as hard as any: the fall's gravity ends with the fall.
    enter({ segmentIndex: second!.segment });
    expect(game().respawnSegmentIndex).toBe(second!.segment);
    expect(game().waterfallGravityMultiplier).toBe(1);
  });

  it('keeps the spawn points the treadmill gives, and an empty batch changes nothing', () => {
    listenForSegmentEntry(run);
    const events = runEvents(run);
    events.emit('segment-spawns', { points: { 3: { x: 1, y: 2, z: 3 } } });
    events.emit('segment-spawn', { segmentIndex: 4, spawnPoint: { x: 4, y: 5, z: 6 } });
    events.emit('segment-spawns', { points: {} });
    expect(runGameStore(run).hook.getState().spawnPoints).toMatchObject({ 3: { x: 1, y: 2, z: 3 }, 4: { x: 4, y: 5, z: 6 } });
  });

  it('hears its own run only, and nothing once stopped', () => {
    const off = listenForSegmentEntry(run);
    const other = createRun('another');
    withRun(other, () => runEvents(other).emit('segment-enter', entered({ segmentIndex: 9 })));
    expect(runGameStore(run).hook.getState().currentSegmentIndex).toBe(0);
    off();
    enter({ segmentIndex: 5 });
    expect(runGameStore(run).hook.getState().currentSegmentIndex).toBe(0);
  });
});
