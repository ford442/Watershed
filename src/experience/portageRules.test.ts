/** Caches and portages down the river, by segment and by steering to them (#682 B1). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../maps/levelsSync';
import type { MapSurvivalMetadata } from '../maps/survivalMetadata';
import { createRun, enterRun, type Run } from '../sim/core/runScope';
import { runSimCore } from '../sim/core/SimCore';
import { runEvents } from '../systems/events/GameEvents';
import { runGameStore } from '../systems/GameState';
import { getPortageCacheState, getRunSession, initRunSession } from '../systems/journey/runSession';
import { listenForPortage } from './portageRules';
import { createWaypointSimSystem } from './waypointSimSystem';

const survival: MapSurvivalMetadata = {
  cacheSlots: [{ id: 'shelf', segmentIndex: 5, label: 'Shelf', retrievalBonus: 260, position: [20, 0, -100] }],
  portageRoutes: [{ segmentIndex: 6, label: 'Rim trail', position: [-20, 0, -200] }],
};
vi.mock('../maps/survivalMetadata', () => ({ getMapSurvivalMetadata: () => survival }));

let run: Run;
const at = { x: 0, y: 0, z: 0 };
const game = () => runGameStore(run).hook.getState();
const cache = () => getPortageCacheState()!.cacheSlots[0]!.status;
const route = () => getPortageCacheState()!.portageRoutes[0]!.status;

function enter(segmentIndex: number, segmentState = 'Normal') {
  game().setCurrentSegmentIndex(segmentIndex);
  runEvents(run).emit('segment-enter', {
    segmentIndex,
    flowSpeed: 1,
    gravityMultiplier: undefined,
    slipperiness: 0,
    segmentState,
    surviveBonus: 0,
    washedOutGap: false,
    forceVehicle: null,
  });
}
/** Stand somewhere for a quarter of a second of sim. */
function standAt(x: number, z: number) {
  at.x = x;
  at.z = z;
  for (let i = 0; i < 15; i += 1) runSimCore(run).step();
}

beforeEach(() => {
  run = createRun('portage');
  enterRun(run);
  initRunSession({ mapId: 'glacial', launchHour: 12, placedCacheIds: [], journeyMode: 'single' });
  listenForPortage(run);
  runSimCore(run).register(createWaypointSimSystem(() => ({ translation: () => at, linvel: () => ({ x: 0, y: 0, z: 0 }) })));
  runGameStore(run).hook.setState({ score: 1000 });
  standAt(0, 0);
});

describe('caches', () => {
  it('are stashed on one pass and picked up on the next, for score and warmth', () => {
    const changes = vi.fn();
    runEvents(run).on('portage-cache', changes);
    standAt(20, -100);
    expect(cache()).toBe('placed'); // standing there longer picks nothing up
    expect(game().score).toBe(1000);
    expect(changes).toHaveBeenCalledTimes(1);
    standAt(0, -100);
    const cold = getRunSession()!.survival.coreTemp;
    standAt(20, -100);
    expect(cache()).toBe('retrieved');
    expect(game().score).toBe(1260);
    expect(getRunSession()!.survival.coreTemp).toBeGreaterThanOrEqual(cold);
  });

  it('are lost with a wipeout in their segment', () => {
    standAt(20, -100);
    enter(5);
    game().setIsWipeout(true);
    expect(cache()).toBe('lost');
  });
});

describe('a portage the river asks for', () => {
  it('costs a skipped line, and nothing on low water', () => {
    enter(6);
    enter(7);
    expect(game().score).toBe(1000);
    enter(6, 'Flooded');
    expect(route()).toBe('in_progress');
    enter(7);
    expect(route()).toBe('failed');
    expect(game().score).toBe(800);
  });

  it('is walked by reaching its line', () => {
    enter(6, 'Flooded');
    standAt(-20, -200);
    expect(route()).toBe('completed');
    enter(7);
    expect(game().score).toBe(1000);
  });
});
