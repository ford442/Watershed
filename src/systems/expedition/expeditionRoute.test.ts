import { describe, expect, it } from 'vitest';
import { validateLevel } from '../../utils/levelValidator';
import { generateReach } from './generateReach';
import { createRoute, prepareFork, takeChannel, type ExpeditionRoute } from './expeditionRoute';
import type { Channel } from './channelPlan';

/** Down `channels`, one fork each; `at` sees the route after each. */
function descend(seed: number, channels: readonly Channel[], at?: (route: ExpeditionRoute) => void): ExpeditionRoute {
  const route = createRoute(seed);
  at?.(route);
  for (const channel of channels) {
    takeChannel(route, channel);
    at?.(route);
  }
  return route;
}

const WAYS: readonly Channel[] = [0, 1, 1, 0, 1, 0, 0, 1, 1, 1];

describe('expeditionRoute (#684 B)', () => {
  it('is one river: every segment from the kept ones to the end, once and in order', () => {
    descend(7, WAYS, ({ level, reaches, fork }) => {
      const indices = level.segments.map((s) => s.index);
      expect(indices).toEqual(indices.map((_, i) => indices[0]! + i));
      expect(level.world.track.totalSegments).toBe(indices.at(-1)! + 1);
      const here = reaches.at(-1)!;
      expect(fork.segment).toBe(here.start + here.segments - 1);
      // Two approach segments lie past the gates.
      expect(indices.at(-1)).toBe(fork.segment + 2);
      expect(level.segments.some((s) => s.journeyComplete)).toBe(false);
    });
  });

  it('never changes a segment the treadmill may have built', () => {
    let before = new Map<number, string>();
    descend(11, WAYS, ({ level }) => {
      const now = new Map(level.segments.map((s) => [s.index, JSON.stringify(s)]));
      for (const [index, segment] of before) if (now.has(index)) expect(now.get(index), `segment ${index}`).toBe(segment);
      before = now;
    });
  });

  it('is the generator’s reach, laid at its place', () => {
    const { level, reaches } = descend(3, [1]);
    const drawn = generateReach(3, 2, 1);
    const here = reaches[1]!;
    const laid = level.segments.filter((s) => s.index >= here.start && s.index < here.start + here.segments);
    expect(laid.map(({ index, ...s }) => ({ ...s, index: index - here.start }))).toEqual(drawn.segments.map(({ journeyComplete: _, ...s }) => s));
    expect(level.hazards?.map((h) => h.segmentIndex - here.start)).toEqual((drawn.hazards ?? []).map((h) => h.segmentIndex));
  });

  it('keeps one level object for the run and holds no more after ten forks than after two', () => {
    const levels = new Set<unknown>();
    const sizes: number[] = [];
    descend(5, WAYS, ({ level, forecast }) => {
      levels.add(level);
      sizes.push(level.segments.length + forecast.size + (level.spawns.checkpoints?.length ?? 0) + (level.hazards?.length ?? 0));
    });
    expect(levels.size).toBe(1);
    expect(Math.max(...sizes)).toBeLessThan(80);
  });

  it('starts as a level the validators pass', () => {
    expect(validateLevel(structuredClone(createRoute(9).level)).errors).toEqual([]);
  });

  it('draws the fork ahead of time or at the line, the same either way, and says what was turned down', () => {
    const early = createRoute(21);
    expect(early.fork.channels).toBeNull();
    prepareFork(early);
    const [left, right] = early.fork.channels!;
    expect(left.character).not.toBe(right.character);
    expect(takeChannel(early, 1)).toMatchObject({ ...right, other: left });
    expect(descend(21, [1]).level).toEqual(early.level);
  });

  it('starts at any reach, for a sweep', () => {
    const { reaches, fork } = createRoute(4, { depth: 6, channel: 1 });
    expect(reaches[0]).toMatchObject({ depth: 6, channel: 1, start: 0 });
    expect(fork.depth).toBe(7);
  });
});
