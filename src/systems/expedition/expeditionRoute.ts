/**
 * expeditionRoute.ts — the river of one expedition as it is run (#684 B).
 *
 * The route is a level that grows: the reaches taken, spliced end to end, and always the two
 * approach segments beyond the next fork. Those are the same under both channels
 * (`generateReach.ts`), and longer than the treadmill looks ahead, so the river past the gates is
 * there before the choice is and gives nothing away. Past them the level ends, and the treadmill
 * waits (`MapDefinition.openEnded`) until `take` adds the channel the player steered into.
 *
 * `level` is one object for the whole run: the treadmill, the hazards, the hydrology and the
 * respawn all read the run's map live, and a new object would rebuild the river under the player.
 * Its lists are replaced, not grown: a reach well behind is dropped, so an hour's run holds no
 * more than a minute's.
 */
import type { LevelData, LevelSegment } from '../map/MapSystem.types';
import type { CacheSlotDefinition } from '../survival/portageCache';
import { FLOW_FORECAST_STATES } from '../../constants/game';
import { planChannel, type Channel, type ChannelPlan } from './channelPlan';
import { reachMeasure, writeReach } from './generateReach';
import { BEATS, FIRST_DEPTH, FORK } from './expeditionTables';
import type { ChannelCard, ForkAhead, ReachTaken } from './expeditionRun';

const APPROACH = BEATS.approach.length;
/** Segments kept behind a fork: more than the treadmill holds. */
const KEPT_BEHIND = 10;
/** Where a cache lies on its segment: on the bank, off the fast line. */
const CACHE_ANCHOR = { t: 0.55, lateral: 9, rise: 1 } as const;

interface DrawnChannel {
  plan: ChannelPlan;
  level: LevelData;
  card: ChannelCard;
}

export interface ExpeditionRoute {
  readonly seed: number;
  /** The run's level (one object: see above). */
  readonly level: LevelData;
  /** Each segment's forecast state. */
  readonly forecast: Map<number, string>;
  /** The caches of the reach the player is on. */
  caches: CacheSlotDefinition[];
  reaches: ReachTaken[];
  fork: ForkAhead;
  /** The next fork's channels, once drawn, and the approach past the fork at the end of either. */
  next: { channels: readonly [DrawnChannel, DrawnChannel]; beyond: readonly LevelSegment[] } | null;
}

function draw(seed: number, depth: number, channel: Channel): DrawnChannel {
  const plan = planChannel(seed, depth, channel);
  const level = writeReach(plan);
  return {
    plan,
    level,
    card: {
      depth,
      channel,
      character: plan.character,
      biome: plan.biome,
      ...reachMeasure(level),
      forecast: plan.forecast,
      hazards: plan.hazards.map((h) => h.kind),
      cache: plan.cacheSegment !== null,
    },
  };
}

/** The approach to a depth. Both channels of a fork have the same one: either's will do. */
const approachTo = (seed: number, depth: number): readonly LevelSegment[] => writeReach(planChannel(seed, depth, 0)).segments.slice(0, APPROACH);

/** Draw the next fork's two channels, if they have not been. Idle work: a step only does it when nothing else has. */
export function prepareFork(route: ExpeditionRoute): NonNullable<ExpeditionRoute['next']> {
  if (!route.next) {
    const { depth } = route.fork;
    const channels = [draw(route.seed, depth, 0), draw(route.seed, depth, 1)] as const;
    route.next = { channels, beyond: approachTo(route.seed, depth + 1) };
    route.fork = { ...route.fork, channels: [channels[0].card, channels[1].card] };
  }
  return route.next;
}

/** `segments` of a reach laid from treadmill index `start`; no reach of a run finishes it. */
function lay(segments: readonly LevelSegment[], start: number): LevelSegment[] {
  return segments.map(({ journeyComplete: _finish, ...segment }) => ({ ...segment, index: start + segment.index }));
}

/** Put a drawn channel on the river from `start`: its segments, and the approach past its fork (`beyond`). */
function addReach(
  route: ExpeditionRoute,
  { plan, level: drawn, card }: DrawnChannel,
  beyond: readonly LevelSegment[],
  start: number,
  other: ChannelCard | null,
): void {
  const { level, forecast } = route;
  const count = drawn.segments.length;
  const end = start + count;
  const from = start - KEPT_BEHIND;
  level.segments = [
    // The approach is already there, under the player: keep it as it is.
    ...level.segments.filter((s) => s.index >= from),
    ...lay(level.segments.length === 0 ? drawn.segments : drawn.segments.slice(APPROACH), start),
    ...lay(beyond, end),
  ];
  level.world.track.totalSegments = end + APPROACH;
  level.hazards = (drawn.hazards ?? []).map((h) => ({ ...h, segmentIndex: start + h.segmentIndex }));
  level.hydroEvents = (drawn.hydroEvents ?? []).map((e) => ({ ...e, segmentIndex: start + e.segmentIndex }));
  level.spawns.checkpoints = [
    ...(level.spawns.checkpoints ?? []).filter((c) => c.segment >= from),
    ...(drawn.spawns.checkpoints ?? []).map((c) => ({ ...c, segment: start + c.segment })),
  ];
  for (const index of [...forecast.keys()]) if (index < from) forecast.delete(index);
  // The approach was built before the choice, in fair water: the channel's own state starts after it.
  for (let i = 0; i < count; i += 1) forecast.set(start + i, i < APPROACH ? FLOW_FORECAST_STATES.NORMAL : plan.forecast);
  for (let i = 0; i < APPROACH; i += 1) forecast.set(end + i, FLOW_FORECAST_STATES.NORMAL);

  route.caches =
    plan.cacheSegment === null
      ? []
      : [
          {
            id: `x${plan.depth}-cache`,
            segmentIndex: start + plan.cacheSegment,
            label: 'Cache',
            retrievalBonus: 250,
            anchor: { ...CACHE_ANCHOR, lateral: plan.channel === 0 ? -CACHE_ANCHOR.lateral : CACHE_ANCHOR.lateral },
          },
        ];
  route.reaches.push({ ...card, start, segments: count, other });
  route.fork = { depth: plan.depth + 1, segment: end - 1, t: FORK.t, channels: null };
  route.next = null;
}

/** Where a sweep starts a run: any reach alone. A player starts at the launch. */
export interface ExpeditionStart {
  depth?: number;
  channel?: Channel;
}

export function createRoute(seed: number, start: ExpeditionStart = {}): ExpeditionRoute {
  const { depth = FIRST_DEPTH, channel = 0 } = start;
  const first = draw(seed, depth, channel);
  const route: ExpeditionRoute = {
    seed: seed >>> 0,
    level: {
      ...first.level,
      metadata: { ...first.level.metadata, name: `Expedition ${seed >>> 0}` },
      world: { ...first.level.world, track: { ...first.level.world.track } },
      spawns: { start: first.level.spawns.start, checkpoints: [] },
      segments: [],
    },
    forecast: new Map(),
    caches: [],
    reaches: [],
    fork: { depth, segment: 0, t: FORK.t, channels: null },
    next: null,
  };
  addReach(route, first, approachTo(seed, depth + 1), 0, null);
  return route;
}

/** The player steered into `channel` at the fork ahead: the river goes that way. */
export function takeChannel(route: ExpeditionRoute, channel: Channel): ReachTaken {
  const { channels, beyond } = prepareFork(route);
  addReach(route, channels[channel], beyond, route.fork.segment + 1, channels[channel === 0 ? 1 : 0].card);
  return route.reaches[route.reaches.length - 1]!;
}
