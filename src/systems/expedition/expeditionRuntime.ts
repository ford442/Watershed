/**
 * expeditionRuntime.ts — the rules of an expedition, stepped (#684 B). Lazy: only an expedition
 * fetches it, with the generator and its tables (`expeditionSimSystem.ts` is the entry's side).
 *
 * Each step it spends the run's warmth and time, picks up a cache the player reached, and looks at
 * the fork ahead: the first step the vehicle is past the gates' line, the side of the centreline
 * it is on is the channel taken. That is all a choice is, so it is a function of the run: a
 * `.wsrun` carries no field for it and verifies as any other.
 *
 * The run ends when warmth or time does. A wipeout is charged when it happens
 * (`experience/expeditionRules.ts`), and the end it can bring is read at the next step, so the page
 * (which steps on under the wipeout screen) and a headless run end on the same step.
 */
import type { SimContext } from '../../sim/core/SimCore';
import type { Run } from '../../sim/core/runScope';
import { provideLiveLevel } from '../../maps/levelStore';
import { provideLiveSurvival } from '../../maps/survivalMetadata';
import type { LevelData } from '../map/MapSystem.types';
import { gameEvents } from '../events/GameEvents';
import { getPortageCacheState, getActiveSurvivalState, replaceRunCaches } from '../journey/runSession';
import { getSegmentFrame, getSegmentFramesVersion, resolveSegmentAnchor } from '../map/segmentFrames';
import { getLiveAssists } from '../settings/accessRuntime';
import type { VehicleKind } from '../../vehicles/vehicleKind';
import { depthDifficulty, expeditionLaunch, type Channel, type ExpeditionLaunch } from './channelPlan';
import { createRoute, prepareFork, takeChannel, type ExpeditionStart } from './expeditionRoute';
import { getExpeditionView, writableExpedition } from './expeditionRun';
import { generateReach } from './generateReach';
import { launchReserves, payForWipeout, reachAllowance, reservesEnd, restAtPool, spendReserves, takeCache } from './reserves';

export { expeditionLaunch };
export type { ExpeditionStart };

// run-state: cache — a level for whoever asks for the map's with no expedition begun (the map list's tests)
let sample: LevelData | null = null;
provideLiveLevel('expedition', () => writableExpedition().route?.level ?? (sample ??= generateReach(0, 1, 0)));
provideLiveSurvival('expedition', () => {
  const { route } = writableExpedition();
  return {
    checkpoints: route?.level.spawns.checkpoints?.map(({ segment }) => ({ segment, label: 'Still water' })) ?? [],
    cacheSlots: route?.caches ?? [],
  };
});

/**
 * The run that is starting is an expedition on `seed`. Before anything reads the run's map: its
 * level is made here. Returns the seed's day, which the session starts on.
 */
export function beginExpedition(seed: number, vehicle: VehicleKind, start?: ExpeditionStart): ExpeditionLaunch {
  const slot = writableExpedition();
  const route = createRoute(seed, start);
  const first = route.reaches[0]!;
  slot.route = route;
  Object.assign(slot.view, {
    seed: route.seed,
    depth: first.depth,
    reaches: route.reaches,
    fork: route.fork,
    charged: null,
    over: null,
    ...launchReserves(reachAllowance(first.length, depthDifficulty(first.depth), vehicle), vehicle),
  });
  slot.view.version += 1;
  return expeditionLaunch(seed);
}

/** Draw the next fork's channels ahead of time (the page's idle time), and show them. */
export function prepareExpeditionFork(run?: Run): void {
  const { route, view } = writableExpedition(run);
  if (!route || route.next) return;
  prepareFork(route);
  view.fork = route.fork;
  view.version += 1;
  gameEvents.emit('expedition-view', undefined);
}

/** The player is down: what it costs. */
export function chargeExpeditionWipeout(run?: Run): void {
  const { route, view } = writableExpedition(run);
  if (!route || view.over || getLiveAssists().nonLethal) return;
  view.charged = payForWipeout(view);
  view.version += 1;
  gameEvents.emit('expedition-view', undefined);
}

export interface ExpeditionStepper {
  step(ctx: SimContext, dt: number): void;
}

export function createExpeditionStepper(): ExpeditionStepper {
  /** The gates' line: the world position of its middle, resolved from the treadmill's frames. */
  let line: readonly [number, number, number] | null = null;
  let lineOf = -1;
  let frames = -1;
  /** Caches already paid out, by id. */
  let paid: string | null = null;

  /** Where the fork's line is, or null while its pool is not on the treadmill. */
  const forkLine = (segment: number, t: number) => {
    const version = getSegmentFramesVersion();
    if (version !== frames || segment !== lineOf) {
      frames = version;
      lineOf = segment;
      const frame = getSegmentFrame(segment);
      line = frame ? resolveSegmentAnchor(frame, { t, lateral: 0 }) : null;
    }
    return line;
  };

  const changed = (view: { version: number }) => {
    view.version += 1;
    gameEvents.emit('expedition-view', undefined);
  };

  return {
    step(ctx, dt) {
      const { route, view } = writableExpedition(ctx.run);
      if (!route || view.over || ctx.paused) return;
      const game = ctx.game.state();

      if (!game.isWipeout && !getLiveAssists().nonLethal) spendReserves(view, dt, getActiveSurvivalState()?.coreTemp ?? 1, game.vehicleType);

      const cache = getPortageCacheState()?.cacheSlots.find((slot) => slot.status === 'retrieved');
      if (cache && cache.id !== paid) {
        paid = cache.id;
        takeCache(view);
        changed(view);
      }

      const { fork } = route;
      const gate = forkLine(fork.segment, fork.t);
      const { vehicle } = ctx;
      // Downstream is −z, everywhere on the river.
      if (gate && vehicle.posOk && !game.isWipeout && vehicle.z <= gate[2]) {
        const channel: Channel = vehicle.x < gate[0] ? 0 : 1;
        const taken = takeChannel(route, channel);
        view.depth = taken.depth;
        view.fork = route.fork;
        restAtPool(view, reachAllowance(taken.length, depthDifficulty(taken.depth), game.vehicleType));
        replaceRunCaches(route.caches);
        changed(view);
      }

      const end = reservesEnd(view);
      if (end) {
        view.over = end;
        changed(view);
        game.setJourneyComplete();
      }
    },
  };
}

export { getExpeditionView };
