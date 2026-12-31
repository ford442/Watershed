/**
 * generateReach — an expedition's reaches are valid levels, the same on every machine, and only
 * change with the version (#684 A). Whether they can be finished is the sweep's question
 * (`pnpm campaign --expedition`), not this file's.
 */
import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../../utils/canonicalJson';
import { fnv1a32 } from '../../math/hash';
import { validateLevel } from '../../utils/levelValidator';
import { POSITION_SANE } from '../../vehicles/RunnerVehicle/hooks/runnerAirControl';
import { TRACK_BIOMES } from '../../configs/TrackBiomes';
import { computeFlowRate } from '../map/flowForecast';
import { layoutRiver } from '../map/riverLayout';
import { RESPAWN_MAX_SEGMENTS_BEHIND } from '../survival/checkpointTable';
import { parseHazards } from '../hazards/parseHazards';
import { checkpointSegments, depthDifficulty, expeditionLaunch, forkCharacters, planChannel, stageOf, type Channel } from './channelPlan';
import { BEATS, CHARACTERS, EXPEDITION_VERSION, REACH_SEGMENTS, SQUEEZE, type ChannelCharacter } from './expeditionTables';
import { generateReach, reachMeasure } from './generateReach';

const SEEDS = Array.from({ length: 40 }, (_, i) => i * 7919 + 1);
const DEPTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 25];
const CHANNELS: Channel[] = [0, 1];

function* reaches(): Generator<{ seed: number; depth: number; channel: Channel }> {
  for (const seed of SEEDS) for (const depth of DEPTHS) for (const channel of CHANNELS) yield { seed, depth, channel };
}

/**
 * The rivers each version draws, as one number. A table or generator edit moves the current row:
 * bump `EXPEDITION_VERSION` and add a row, never edit one that has shipped — a seed played on that
 * version must stay the river it was.
 */
const DIGESTS: Readonly<Record<number, string>> = { 1: 'd409c3a9' };

describe('generateReach', () => {
  it('passes the level validators with nothing to say, at every seed, depth and channel', () => {
    for (const { seed, depth, channel } of reaches()) {
      const level = generateReach(seed, depth, channel);
      const { valid, errors, warnings } = validateLevel(level);
      expect({ seed, depth, channel, valid, errors, warnings }).toEqual({ seed, depth, channel, valid: true, errors: [], warnings: [] });
      expect(parseHazards(level.hazards)).toHaveLength(level.hazards?.length ?? 0);
    }
  });

  it('draws the rivers its version says it does', () => {
    let digest = '';
    for (const { seed, depth, channel } of reaches()) {
      const plan = planChannel(seed, depth, channel);
      const { forecast, cacheSegment } = plan;
      digest = fnv1a32(`${digest}${canonicalJson({ level: generateReach(seed, depth, channel), forecast, cacheSegment })}`).toString(16).padStart(8, '0');
    }
    for (const seed of SEEDS) digest = fnv1a32(`${digest}${canonicalJson(expeditionLaunch(seed))}`).toString(16).padStart(8, '0');
    expect(digest).toBe(DIGESTS[EXPEDITION_VERSION]);
  });

  it('is pure: asked twice, in any order, it is the same document', () => {
    const later = canonicalJson(generateReach(5, 7, 1));
    generateReach(5, 6, 0);
    expect(canonicalJson(generateReach(5, 7, 1))).toBe(later);
    expect(canonicalJson(generateReach(6, 7, 1))).not.toBe(later);
  });

  it('puts the same approach under both channels, so a treadmill past the fork gives nothing away', () => {
    for (const seed of SEEDS) {
      for (const depth of DEPTHS) {
        const [left, right] = CHANNELS.map((c) => generateReach(seed, depth, c).segments.slice(0, BEATS.approach.length));
        expect(left).toEqual(right);
      }
    }
  });
});

describe('planChannel', () => {
  it('is 8 to 12 segments: approach, body, pool', () => {
    for (const { seed, depth, channel } of reaches()) {
      const { segments } = planChannel(seed, depth, channel);
      expect(segments.length).toBeGreaterThanOrEqual(REACH_SEGMENTS.min);
      expect(segments.length).toBeLessThanOrEqual(REACH_SEGMENTS.max);
      expect(segments.slice(0, 2).map((s) => s.beat)).toEqual(['approach', 'approach']);
      expect(segments.slice(-2).map((s) => s.beat)).toEqual(['pool', 'pool']);
    }
  });

  it('never strands a wipeout: every segment has a checkpoint the treadmill still holds', () => {
    for (const character of Object.keys(CHARACTERS) as ChannelCharacter[]) {
      for (const score of CHARACTERS[character].scores) {
        const body = score.flatMap(([beat, count]) => Array.from({ length: count }, (_, step) => ({ beat, step, rule: 0, biome: 'glacier' as const })));
        const ends = (beat: 'approach' | 'pool') => [0, 1].map((step) => ({ beat, step, rule: step, biome: 'glacier' as const }));
        const segments = [...ends('approach'), ...body, ...ends('pool')];
        const checkpoints = checkpointSegments({ segments });
        segments.forEach((_, i) => {
          const last = checkpoints.filter((c) => c <= i).at(-1)!;
          expect(i - last, `${character}: segment ${i}`).toBeLessThanOrEqual(RESPAWN_MAX_SEGMENTS_BEHIND);
        });
      }
    }
  });

  it('keeps hazards off the approach and the pool, and caches on still water', () => {
    let hazards = 0;
    let caches = 0;
    for (const { seed, depth, channel } of reaches()) {
      const plan = planChannel(seed, depth, channel);
      for (const h of plan.hazards) {
        hazards += 1;
        expect(h.segment).toBeGreaterThanOrEqual(2);
        expect(h.segment).toBeLessThan(plan.segments.length - 2);
      }
      if (plan.cacheSegment !== null) {
        caches += 1;
        expect(plan.segments[plan.cacheSegment]!.beat).toBe('recovery');
      }
    }
    expect(hazards).toBeGreaterThan(100);
    expect(caches).toBeGreaterThan(100);
  });

  it('offers two different channels at every fork, and one river at the launch', () => {
    const met = new Set<ChannelCharacter>();
    for (const seed of SEEDS) {
      for (const depth of DEPTHS.slice(1)) {
        const [left, right] = forkCharacters(seed, depth);
        expect(left).not.toBe(right);
        met.add(left).add(right);
      }
      expect(canonicalJson(generateReach(seed, 1, 0).segments)).toBe(canonicalJson(generateReach(seed, 1, 1).segments));
    }
    expect(met.size).toBe(Object.keys(CHARACTERS).length);
  });

  it('gets harder with every depth, and runs the campaign from source to delta and round again', () => {
    for (let depth = 1; depth < 60; depth += 1) expect(depthDifficulty(depth + 1)).toBeGreaterThan(depthDifficulty(depth));
    expect(depthDifficulty(1000)).toBeLessThan(1);
    expect([1, 2, 3, 4, 5, 6, 7].map((d) => stageOf(d).home)).toEqual([
      'glacialMelt', 'lumberFlume', 'canyonSummer', 'slotCanyon', 'hydroDam', 'delta', 'glacialMelt',
    ]);
  });
});

describe('the water a boat needs', () => {
  it('a slot canyon is only ever a squeeze: its pools and falls are out of it, and its water is nearly wall to wall', () => {
    let slots = 0;
    expect(SQUEEZE.slotCanyon!.width).toBe(TRACK_BIOMES.slotCanyon.canyonWidth);
    for (const { seed, depth, channel } of reaches()) {
      const { segments: plan } = planChannel(seed, depth, channel);
      generateReach(seed, depth, channel).segments.forEach((segment, i) => {
        // The biome decides how wide the canyon is built, so a wide beat may never be in it.
        if (segment.biomeOverride !== 'slotCanyon') return;
        slots += 1;
        expect(['narrows', 'chute']).toContain(plan[i]!.beat);
        expect(segment.width).toBe(TRACK_BIOMES.slotCanyon.canyonWidth);
        expect(segment.waterWidth).toBeGreaterThanOrEqual(14);
        expect(segment.waterWidth!).toBeLessThan(segment.width!);
      });
    }
    expect(slots).toBeGreaterThan(100);
  });

  it('every seed launches on a day the snow melts, so its river moves', () => {
    // At a flow rate near 1 the whole reach is still water: 0.03 m/s of current, measured.
    for (let seed = 0; seed < 2000; seed += 1) {
      const { launchHour, conditions } = expeditionLaunch(seed);
      expect(computeFlowRate(launchHour, conditions.temperature, conditions.snowpackIndex)).toBeGreaterThan(1.25);
    }
  });
});

describe('an expedition far from its launch', () => {
  it('is inside the bounds a body is sane in, to a depth nobody gets to', () => {
    const deep = Array.from({ length: 40 }, (_, i) => Math.max(...([0, 1] as const).map((c) => reachMeasure(generateReach(3, i + 1, c)).length)));
    expect(deep.reduce((a, b) => a + b, 0)).toBeLessThan(POSITION_SANE.xzMax);
  });
});

describe('a reach on the treadmill', () => {
  it('is about as long and as deep as its card says, and its pool is still', () => {
    for (const seed of SEEDS.slice(0, 12)) {
      for (const depth of [1, 4, 9]) {
        const level = generateReach(seed, depth, 0);
        const laid = [...layoutRiver(level, { baseSeed: 12345 }).values()];
        const length = laid.reduce((sum, s) => sum + s.length, 0);
        const drop = -6 - laid.at(-1)!.pathPoints.at(-1)!.y;
        const card = reachMeasure(level);
        expect(Math.abs(card.length - length) / length).toBeLessThan(0.1);
        expect(Math.abs(card.drop - drop) / drop).toBeLessThan(0.25);
        const pool = laid.at(-1)!;
        const [from, to] = [pool.pathPoints[0]!, pool.pathPoints.at(-1)!];
        expect((from.y - to.y) / pool.length).toBeLessThan(0.04);
      }
    }
  });
});
