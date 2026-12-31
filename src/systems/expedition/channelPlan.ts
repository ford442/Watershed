/**
 * channelPlan — what one channel of an expedition's river is, before it is written out (#684 A).
 *
 * `planChannel(seed, depth, channel)` draws a channel from `expeditionTables.ts`: its character,
 * the beats it strings together, its forecast, its hazards and its cache. It is a pure function of
 * its three arguments and the tables: nothing about the way the player came, so the two channels
 * of the next fork can be drawn before one is chosen, and a sweep can run any reach alone.
 *
 * Every thing drawn has its own stream (`forkSeed`), so adding a draw to one never moves another.
 */
import type { BiomeId } from '../../configs/biomes';
import { clamp, lerp } from '../../math/scalar';
import { createRng, forkSeed, rngInt, rngRange, type Rng } from '../../math/random';
import type { HazardKind } from '../hazards/hazardTypes';
import type { FlowForecastState } from '../map/flowForecast';
import type { RunConditions } from '../journey/runSessionTypes';
import type { WeatherType } from '../../constants/weather';
import { constantWeatherScript } from '../weather/weatherScript';
import {
  BEATS,
  BIOME_STAGES,
  CACHE_CHANCE,
  CHARACTERS,
  DIFFICULTY,
  EXPEDITION_VERSION,
  FIRST_DEPTH,
  HAZARD_CHANCE,
  HAZARD_GAP,
  HAZARD_RULES,
  LAUNCH,
  LAUNCH_CHARACTER,
  SQUEEZE,
  STILL_BEATS,
  type BeatId,
  type ChannelCharacter,
  type Span,
} from './expeditionTables';

/** Which side of a fork: 0 is the left channel, 1 the right one, looking downstream. */
export type Channel = 0 | 1;

/** One segment of a reach: the beat it belongs to, and which of the beat's rules it follows. */
export interface PlannedSegment {
  beat: BeatId;
  rule: number;
  biome: BiomeId;
  /** Which run of the beat this is, first segment first (a checkpoint stands on the first). */
  step: number;
}

export interface PlannedHazard {
  kind: HazardKind;
  /** Segment of the reach. */
  segment: number;
}

export interface ChannelPlan {
  seed: number;
  depth: number;
  channel: Channel;
  character: ChannelCharacter;
  /** The depth's difficulty with the character's risk, 0–1. */
  difficulty: number;
  /** What the channel mostly runs through. */
  biome: BiomeId;
  segments: PlannedSegment[];
  forecast: FlowForecastState;
  hazards: PlannedHazard[];
  /** The segment a cache lies on, or null. */
  cacheSegment: number | null;
}

/** A value of `span` at difficulty `d`. */
export const at = (span: Span, d: number): number => lerp(span[0], span[1], d);

/** The one difficulty number of a depth (0–1): it only ever rises, and never reaches the limit. */
export function depthDifficulty(depth: number): number {
  const past = Math.max(0, depth - FIRST_DEPTH);
  return DIFFICULTY.start + (DIFFICULTY.limit - DIFFICULTY.start) * (past / (past + DIFFICULTY.halfway));
}

/** The biome stage of a depth: source to delta, then round again. */
export function stageOf(depth: number): (typeof BIOME_STAGES)[number] {
  const past = Math.max(0, depth - FIRST_DEPTH);
  return BIOME_STAGES[past % BIOME_STAGES.length]!;
}

/** A named stream of a depth of a seed; the version is in it, so a new version is a new river. */
export function stream(seed: number, depth: number, label: string): Rng {
  return createRng(forkSeed(seed >>> 0, `expedition-v${EXPEDITION_VERSION}:${depth}:${label}`));
}

/** The characters of a fork's two channels, always different ones. The launch reach has one, twice. */
export function forkCharacters(seed: number, depth: number): readonly [ChannelCharacter, ChannelCharacter] {
  if (depth <= FIRST_DEPTH) return [LAUNCH_CHARACTER, LAUNCH_CHARACTER];
  const kinds = Object.keys(CHARACTERS) as ChannelCharacter[];
  const rng = stream(seed, depth, 'fork');
  const left = rngInt(rng, 0, kinds.length - 1);
  const step = rngInt(rng, 1, kinds.length - 1);
  return [kinds[left]!, kinds[(left + step) % kinds.length]!];
}

/** The row `roll` (0–1) falls on, by weight. */
function pickWeighted<T extends string>(rows: ReadonlyArray<readonly [T, number]>, roll: number): T {
  let left = roll * rows.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [value, weight] of rows) {
    left -= weight;
    if (left < 0) return value;
  }
  return rows[0]![0];
}

function pickForecast(weights: Readonly<Partial<Record<FlowForecastState, Span>>>, d: number, rng: Rng): FlowForecastState {
  const rows = Object.entries(weights) as Array<[FlowForecastState, Span]>;
  return pickWeighted(rows.map(([state, span]) => [state, at(span, d)] as const), rng());
}

/** What a channel runs through: its stage's own biome, the other one, or ice wherever the stage is. */
function channelBiome(kind: 'home' | 'away' | 'ice', stage: (typeof BIOME_STAGES)[number]): BiomeId {
  if (kind !== 'ice') return stage[kind];
  return stage.home === 'glacialMelt' ? 'glacier' : 'glacialMelt';
}

/** The biome a beat of a `biome` channel is really in: a squeeze's wide water is outside it. */
function beatBiome(beat: BeatId, biome: BiomeId): BiomeId {
  const squeeze = SQUEEZE[biome];
  return squeeze && !squeeze.beats.has(beat) ? squeeze.opensTo : biome;
}

export function planChannel(seed: number, depth: number, channel: Channel): ChannelPlan {
  const character = forkCharacters(seed, depth)[channel];
  const rule = CHARACTERS[character];
  const stage = stageOf(depth);
  const side = channel === 0 ? 'left' : 'right';
  // The launch has no fork above it, so both of its "channels" are the one river.
  const own = (label: string) => stream(seed, depth, depth <= FIRST_DEPTH ? label : `${side}:${label}`);
  const difficulty = clamp(depthDifficulty(depth) + rule.risk, 0, 1);
  const biome = depth <= FIRST_DEPTH ? stage.home : channelBiome(rule.biome, stage);

  const scores = rule.scores;
  const score = scores[rngInt(own('score'), 0, scores.length - 1)]!;
  const segments: PlannedSegment[] = [];
  const play = (beat: BeatId, count: number, home: BiomeId): void => {
    const rules = BEATS[beat].length;
    // One segment of a two-segment beat is its harder half.
    for (let step = 0; step < count; step += 1) segments.push({ beat, rule: Math.min(rules - 1, rules - count + step), biome: beatBiome(beat, home), step });
  };
  play('approach', BEATS.approach.length, stage.home);
  for (const [beat, count] of score) play(beat, count, biome);
  play('pool', BEATS.pool.length, biome);

  return {
    seed: seed >>> 0,
    depth,
    channel,
    character,
    difficulty,
    biome,
    segments,
    forecast: pickForecast(rule.forecast, difficulty, own('forecast')),
    hazards: depth <= FIRST_DEPTH ? [] : planHazards(segments, rule.hazards, difficulty, rule.hazard, own('hazards')),
    cacheSegment: depth <= FIRST_DEPTH ? null : planCache(segments, difficulty, rule.cache, own('cache')),
  };
}

function planHazards(segments: readonly PlannedSegment[], kinds: readonly HazardKind[], d: number, extra: number, rng: Rng): PlannedHazard[] {
  const out: PlannedHazard[] = [];
  const first = BEATS.approach.length;
  const last = segments.length - BEATS.pool.length - 1;
  for (const chance of HAZARD_CHANCE) {
    // Drawn whether or not it stands, so a change to a chance moves nothing after it.
    const roll = rng();
    const pick = rng();
    const place = rng();
    if (roll >= at(chance, d) + extra) continue;
    // Its first kind twice as likely as its second.
    const kind = kinds[pick < 2 / 3 ? 0 : kinds.length - 1]!;
    const spots: number[] = [];
    for (let i = first; i <= last; i += 1) {
      if (!HAZARD_RULES[kind].beats.has(segments[i]!.beat)) continue;
      if (out.some((h) => Math.abs(h.segment - i) < HAZARD_GAP)) continue;
      spots.push(i);
    }
    if (spots.length > 0) out.push({ kind, segment: spots[Math.floor(place * spots.length)]! });
  }
  return out.sort((a, b) => a.segment - b.segment);
}

/** A cache lies on still water, so going for it is a choice of line and not of nerve. */
function planCache(segments: readonly PlannedSegment[], d: number, extra: number, rng: Rng): number | null {
  const roll = rng();
  const place = rng();
  if (roll >= at(CACHE_CHANCE, d) + extra) return null;
  const spots = segments.flatMap((s, i) => (s.beat === 'recovery' ? [i] : []));
  return spots.length > 0 ? spots[Math.floor(place * spots.length)]! : null;
}

/** The segments of a reach a wipeout wakes on: its start, and the first segment of each still water. */
export function checkpointSegments(plan: Pick<ChannelPlan, 'segments'>): number[] {
  return plan.segments.flatMap((s, i) => (i === 0 || (STILL_BEATS.has(s.beat) && s.step === 0) ? [i] : []));
}

/** The day a seed launches on. */
export function expeditionLaunch(seed: number): ExpeditionLaunch {
  const rng = stream(seed, 0, 'launch');
  const launchHour = rngInt(rng, LAUNCH.hours.min, LAUNCH.hours.max);
  const tenth = (n: number) => Math.round(n * 10) / 10;
  const temperature = tenth(rngRange(rng, LAUNCH.temperature[0], LAUNCH.temperature[1]));
  const snowpackIndex = tenth(rngRange(rng, LAUNCH.snowpack[0], LAUNCH.snowpack[1]));
  const type = pickWeighted(Object.entries(LAUNCH.weather) as Array<[WeatherType, number]>, rng());
  const intensity = type === 'clear' ? 0 : tenth(rngRange(rng, LAUNCH.intensity[0], LAUNCH.intensity[1]));
  return { launchHour, conditions: { temperature, snowpackIndex, weatherScript: constantWeatherScript({ type, intensity }) } };
}

export interface ExpeditionLaunch {
  launchHour: number;
  conditions: RunConditions;
}
