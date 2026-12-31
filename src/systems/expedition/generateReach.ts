/**
 * generateReach — one reach of an expedition as a level (#684 A).
 *
 * `generateReach(seed, depth, channel)` is pure: the same three numbers give the same document on
 * every machine, and it passes the validators the Workshop's rivers pass. The plan
 * (`channelPlan.ts`) says what the reach is; this writes its segments out from the beats' rules
 * and lays its hazards, its hydrology and its checkpoints on them.
 *
 * A reach is a level of its own, segments 0 to n − 1: the sweep runs it alone. In a run it is
 * spliced after the one before it (`expeditionRoute.ts`), which renumbers it.
 *
 * Numbers are rounded as they are written, so the document (and its hash) does not hang on the
 * last bit of a multiply.
 */
import { clamp } from '../../math/scalar';
import type { Rng } from '../../math/random';
import { gameplayProfileForBiome } from '../gameplay/gameplayProfile';
import type { LevelData, LevelSegment } from '../map/MapSystem.types';
import type { BiomeId } from '../../configs/biomes';
import { at, checkpointSegments, depthDifficulty, planChannel, stream, type Channel, type ChannelPlan, type PlannedSegment } from './channelPlan';
import {
  BEATS,
  CHARACTERS,
  COLD,
  EXPEDITION_VERSION,
  FIRST_DEPTH,
  FLOW_CAP,
  HAZARD_RULES,
  JITTER,
  SAFE_BAND,
  SLIP,
  SQUEEZE,
  TREES,
  type Span,
} from './expeditionTables';

/** Mean length of a treadmill segment, m: three steps of 30 to 40 (`generateSegmentPath`). */
export const SEGMENT_METERS = 105;
/** Drop of a waterfall segment per metre of it (the treadmill's own fall). */
const FALL_GRADE = 0.97;

const round = (value: number, places = 2): number => {
  const k = 10 ** places;
  return Math.round(value * k) / k;
};

/** The schema's ranges for what the tables multiply up. */
const LIMITS = { width: [20, 120], waterWidth: [5, 80], grade: [0, 0.6], flow: [0.3, 3], meander: [0, 3] } as const;

function writeSegment(plan: ChannelPlan, planned: PlannedSegment, index: number, rng: Rng): LevelSegment {
  const rule = BEATS[planned.beat][planned.rule]!;
  const approach = planned.beat === 'approach';
  // The approach is the fork's, not the channel's: it reads the depth and nothing else.
  const d = approach ? depthDifficulty(plan.depth) : plan.difficulty;
  const character = CHARACTERS[plan.character];
  const still = planned.beat === 'pool' || planned.beat === 'recovery';
  const slopeScale = approach || still ? 1 : character.slope;
  const widthScale = approach || still ? 1 : character.width;
  const drawn = (span: Span): number => at(span, d) * (1 + (rng() * 2 - 1) * JITTER);
  const within = (value: number, [min, max]: readonly [number, number], places = 2) => round(clamp(value, min, max), places);

  // Both are drawn in a squeeze too: every later draw is where it was.
  const squeeze = SQUEEZE[planned.biome];
  const open = within(drawn(rule.width) * widthScale, LIMITS.width, 1);
  const width = squeeze?.width ?? open;
  const wet = within(Math.min(drawn(rule.waterWidth) * widthScale, open * 0.62), LIMITS.waterWidth, 1);
  const waterWidth = Math.max(wet, squeeze?.water ?? 0);
  const meander = within(drawn(rule.meander), LIMITS.meander);
  const slope = drawn(rule.slope) * slopeScale;
  const flow = within(drawn(rule.flow), LIMITS.flow);
  const rocks = Math.round(drawn(rule.rocks));
  const fall = rule.type === 'waterfall';
  const slip = SLIP[planned.biome];
  const gameplay = climate(plan, planned.biome, d);

  return {
    index,
    type: rule.type,
    biomeOverride: planned.biome,
    difficulty: round(d),
    width,
    waterWidth,
    meanderStrength: meander,
    ...(fall ? { verticalBias: -2.6, forwardMomentum: rule.carry ?? 0.14 } : { grade: within(slope, LIMITS.grade, 3) }),
    ...(slip && !still ? { slipperiness: round(at(slip, d)) } : {}),
    physics: { waterFlowIntensity: flow, ...(rule.gravity !== undefined ? { gravityMultiplier: rule.gravity } : {}) },
    ...(gameplay ? { gameplay } : {}),
    safeZone: { yMin: -SAFE_BAND.under, yMax: SAFE_BAND.over },
    effects: { particleCount: fall ? 180 : Math.round(20 + 40 * flow), cameraShake: round(rule.shake ? at(rule.shake, d) : 0) },
    decorations: { trees: TREES[planned.biome] ?? 0, rocks },
    rockDensity: rocks >= 12 ? 'high' : rocks >= 6 ? 'medium' : 'low',
  };
}

/** What a segment's biome does to the player that this depth changes: the cold, and a stalled current. */
function climate(plan: ChannelPlan, biome: BiomeId, d: number): { ambientTemp: number; flowCap?: number } | null {
  if (plan.depth <= FIRST_DEPTH) return null;
  const base = gameplayProfileForBiome(biome).ambientTemp;
  const ice = biome === 'glacialMelt' || biome === 'glacier';
  const ambientTemp = round(ice ? Math.min(base, at(COLD.ice, d)) : base - at(COLD.deeper, d));
  const cap = FLOW_CAP[biome];
  return { ambientTemp, ...(cap !== undefined ? { flowCap: cap } : {}) };
}

function writeHazards(plan: ChannelPlan): NonNullable<LevelData['hazards']> {
  const d = plan.difficulty;
  return plan.hazards.map(({ kind, segment }, i) => {
    const rule = HAZARD_RULES[kind];
    return {
      id: `x${plan.depth}${plan.channel === 0 ? 'l' : 'r'}-${kind}-${i + 1}`,
      kind,
      segmentIndex: segment,
      centerT: 0.5,
      armDistance: rule.armDistance,
      radius: rule.radius,
      trigger: rule.holds
        ? { type: 'load' as const, distance: rule.distance, seconds: round(at(rule.holds, d)), meltAbove: 1, meltGain: 1.5 }
        : { type: 'proximity' as const, distance: rule.distance },
      telegraphSeconds: round(at(rule.telegraph, d), 1),
      activeSeconds: round(at(rule.active, d), 1),
      ...(rule.debris
        ? {
            debris: {
              count: Math.round(at(rule.debris.count, d)),
              speed: round(at(rule.debris.speed, d), 1),
              size: rule.debris.size,
              spread: rule.debris.spread,
            },
          }
        : {}),
      ...(rule.release
        ? { release: { discharge: Math.round(at(rule.release.discharge, d)), rampSeconds: rule.release.ramp, stage: round(at(rule.release.stage, d)) } }
        : {}),
      consequence: { wetness: round(at(rule.wetness, d)), chill: round(at(rule.chill, d)) },
    };
  });
}

/** A braid splits its water round a bar; that is the one standing feature a reach writes on the field. */
function writeHydro(plan: ChannelPlan, rng: Rng): NonNullable<LevelData['hydroEvents']> {
  return plan.segments.flatMap((s, index) => {
    if (s.beat !== 'braid') return [];
    const lateralOffset = round((rng() * 2 - 1) * 4, 1);
    return [
      {
        id: `x${plan.depth}-bar-${index}`,
        kind: 'braid' as const,
        segmentIndex: index,
        centerT: 0.5,
        lateralOffset,
        radius: 9,
        strength: round(at([1, 1.8], plan.difficulty)),
      },
    ];
  });
}

/**
 * The reach's line as its grades have it, one point a segment: straight down −Z, from the run-in
 * the treadmill starts on. The treadmill lays the real one; this is the document's own sketch
 * (`world.track.waypoints`) and what a card says of a channel's length and drop.
 */
export function nominalLine(segments: readonly LevelSegment[]): Array<[number, number, number]> {
  let y = -6;
  let z = 0;
  const points: Array<[number, number, number]> = [[0, y, z]];
  for (const segment of segments) {
    const grade = segment.type === 'waterfall' ? FALL_GRADE : segment.grade ?? 0;
    y -= SEGMENT_METERS * grade;
    z -= SEGMENT_METERS * Math.sqrt(1 - grade * grade);
    points.push([0, round(y, 1), round(z, 1)]);
  }
  return points;
}

/** The level of `plan` (`planChannel`). */
export function writeReach(plan: ChannelPlan): LevelData {
  const side = plan.depth <= FIRST_DEPTH ? '' : plan.channel === 0 ? 'left:' : 'right:';
  const shared = stream(plan.seed, plan.depth, 'approach');
  const own = stream(plan.seed, plan.depth, `${side}segments`);
  const segments = plan.segments.map((s, i) => writeSegment(plan, s, i, s.beat === 'approach' ? shared : own));
  segments[segments.length - 1]!.journeyComplete = true;
  const line = nominalLine(segments);
  const hazards = writeHazards(plan);
  const hydroEvents = writeHydro(plan, stream(plan.seed, plan.depth, `${side}hydro`));

  return {
    metadata: {
      name: `Expedition ${plan.seed} · ${plan.depth}${plan.depth <= FIRST_DEPTH ? '' : plan.channel === 0 ? ' left' : ' right'}`,
      author: 'watershed',
      description: `Generated: expedition v${EXPEDITION_VERSION}, a ${plan.character} channel.`,
      difficulty: plan.difficulty < 0.35 ? 'beginner' : plan.difficulty < 0.6 ? 'intermediate' : 'expert',
      estimatedDuration: segments.length * 10,
      version: `${EXPEDITION_VERSION}.0.0`,
      tags: ['expedition', plan.character],
    },
    world: {
      track: { waypoints: line, segmentLength: SEGMENT_METERS, totalSegments: segments.length, width: 32, wallHeight: 16 },
      // The run draws a biome from its palette; a level has to say something here to be one.
      biome: {
        baseType: plan.biome,
        sky: { color: '#87ceeb' },
        fog: { color: '#c8dcec', near: 30, far: 170 },
        lighting: { sunIntensity: 1.2, sunAngle: 45 },
        water: { tint: '#4a90d9', flowSpeed: 1 },
      },
    },
    segments,
    spawns: {
      start: { position: [0, 4, -8], rotation: [0, 0, 0], velocity: [0, 0, 0] },
      checkpoints: checkpointSegments(plan).map((segment) => ({ segment, position: line[segment]!, radius: 25 })),
    },
    ...(hydroEvents.length > 0 ? { hydroEvents } : {}),
    ...(hazards.length > 0 ? { hazards } : {}),
  };
}

export function generateReach(seed: number, depth: number, channel: Channel): LevelData {
  return writeReach(planChannel(seed, depth, channel));
}

/** What a card says of a channel: metres of river, and metres down (to the ten). */
export function reachMeasure(level: Pick<LevelData, 'segments'>): { length: number; drop: number } {
  const line = nominalLine(level.segments);
  const ten = (n: number) => Math.round(n / 10) * 10;
  return { length: ten(level.segments.length * SEGMENT_METERS), drop: ten(line[0]![1] - line[line.length - 1]![1]) };
}
