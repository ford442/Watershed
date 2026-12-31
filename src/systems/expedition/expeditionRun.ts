/**
 * expeditionRun.ts — the run's expedition, as the rest of the game sees it (#684 B).
 *
 * On the boot path, so it holds no rule: the runtime (`expeditionRuntime.ts`, lazy) writes this
 * slot, and the HUD, the treadmill, the river router and the results read it. A run that is not an
 * expedition keeps the empty view (`seed` null).
 */
import { defineRunState, type Run } from '../../sim/core/runScope';
import type { BiomeId } from '../../configs/biomes';
import type { HazardKind } from '../hazards/hazardTypes';
import type { FlowForecastState } from '../map/flowForecast';
import type { ChannelCharacter } from './expeditionTables';
import type { Channel } from './channelPlan';
import type { ExpeditionRoute } from './expeditionRoute';

/** What a gate's card says of the channel behind it. */
export interface ChannelCard {
  depth: number;
  channel: Channel;
  character: ChannelCharacter;
  biome: BiomeId;
  /** Metres of river, and metres down. */
  length: number;
  drop: number;
  forecast: FlowForecastState;
  hazards: readonly HazardKind[];
  cache: boolean;
}

/** A reach of the run: a card, taken, and where it lies on the treadmill. */
export interface ReachTaken extends ChannelCard {
  start: number;
  segments: number;
  /** The card not taken (null for the launch reach). */
  other: ChannelCard | null;
}

export interface ForkAhead {
  /** The depth behind either gate. */
  depth: number;
  /** The pool segment the gates stand on, and where along it. */
  segment: number;
  t: number;
  /** Left and right, looking downstream; null until they have been drawn (`prepareExpeditionFork`). */
  channels: readonly [ChannelCard, ChannelCard] | null;
}

/** Why a run ended. */
export type ExpeditionEnd = 'warmth' | 'time';

export interface ExpeditionView {
  /** The river's seed; null when the run is not an expedition. */
  seed: number | null;
  depth: number;
  reaches: ReachTaken[];
  fork: ForkAhead | null;
  /** 0–1. */
  warmth: number;
  /** Seconds left on the clock. */
  time: number;
  /** Caches carried: each pays for one wipeout. */
  caches: number;
  wipeouts: number;
  /** What the last wipeout was paid with; null before the first (and under the non-lethal assist). */
  charged: 'cache' | 'reserves' | null;
  over: ExpeditionEnd | null;
  /** Bumps when anything but `warmth` and `time` changes. */
  version: number;
}

const emptyView = (): ExpeditionView => ({
  seed: null,
  depth: 0,
  reaches: [],
  fork: null,
  warmth: 1,
  time: 0,
  caches: 0,
  wipeouts: 0,
  charged: null,
  over: null,
  version: 0,
});

const slot = defineRunState('expedition', () => ({
  view: emptyView(),
  route: null as ExpeditionRoute | null,
}));

/** The live view: one object for the run. Poll it, or follow `expedition-view`; never keep a copy. */
export function getExpeditionView(run?: Run): Readonly<ExpeditionView> {
  return slot(run).view;
}

/** The runtime's write access. */
export function writableExpedition(run?: Run): { view: ExpeditionView; route: ExpeditionRoute | null } {
  return slot(run);
}

/** Each segment's forecast on an expedition (the channel's own, not the day's hours); null on any other run. */
export function getExpeditionForecast(run?: Run): Map<number, string> | null {
  return slot(run).route?.forecast ?? null;
}

/** Where on its own reach a treadmill segment lies: what the river router places it by. */
export function expeditionReachIndex(segmentIndex: number, run?: Run): number {
  const { reaches } = slot(run).view;
  return segmentIndex - (reaches[reaches.length - 1]?.start ?? 0);
}
