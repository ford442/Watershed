import { describe, expect, it } from 'vitest';
import { createRng } from '../../math/random';
import {
  DEBRIS_DOWN,
  DEBRIS_MOVING,
  DEBRIS_STRIDE,
  DEBRIS_WAITING,
  ICE_DROP_HEIGHT,
  ICE_IMPACT_SECONDS,
  iceFallSeconds,
  planDebris,
  poseDebris,
} from './hazardDebris';
import { buildDownstreamPath, pathPointAt } from './hazardPath';
import { buildSegmentFrame, type SegmentFrame } from '../map/segmentFrames';
import { HAZARD_DEBRIS_DEFAULTS, type HazardDebris } from './hazardTypes';

/** A straight reach: segment i runs from z = −100·i to −100·(i+1), x = 0, flat. */
const straight = (index: number): SegmentFrame =>
  buildSegmentFrame(index, { getPoint: (t) => ({ x: 0, y: -10, z: -100 * index - 100 * t }) });
const frames = new Map<number, SegmentFrame>([0, 1, 2].map((i) => [i, straight(i)]));
const frameAt = (i: number): SegmentFrame | null => frames.get(i) ?? null;

const LOGS: HazardDebris = { count: 6, speed: 10, size: 1.2, spread: 3 };
const ICE: HazardDebris = { count: 6, speed: 6, size: 2, spread: 4 };

describe('hazardPath (#610)', () => {
  const path = buildDownstreamPath(frameAt, 0, 0.5, 120)!;

  it('runs down the centreline from the anchor, across segment seams, for the length asked', () => {
    expect(path.cum[0]).toBe(0);
    expect(path.cum[path.count - 1]).toBeGreaterThanOrEqual(120 - 1e-3);
    // The anchor: t = 0.5 on segment 0, z = −50.
    expect(path.points[2]).toBeCloseTo(-50, 5);
    // No seam duplicates: strictly increasing arclength.
    for (let i = 1; i < path.count; i += 1) expect(path.cum[i]!).toBeGreaterThan(path.cum[i - 1]!);
  });

  it('places a point `along` and `lateral`: downstream is −z here, so right is +x', () => {
    const out: [number, number, number] = [0, 0, 0];
    pathPointAt(path, 30, 4, out);
    expect(out[0]).toBeCloseTo(4, 4);
    expect(out[2]).toBeCloseTo(-80, 3);
    pathPointAt(path, 30, -4, out);
    expect(out[0]).toBeCloseTo(-4, 4);
  });

  it('runs straight on where the treadmill ends, and is null without a start frame', () => {
    const short = buildDownstreamPath(frameAt, 2, 0.5, 200)!;
    expect(short.cum[short.count - 1]).toBeCloseTo(200, 3);
    const out: [number, number, number] = [0, 0, 0];
    pathPointAt(short, 150, 0, out);
    expect(out[2]).toBeCloseTo(-250 - 150, 3);
    expect(buildDownstreamPath(frameAt, 9, 0.5, 50)).toBeNull();
  });
});

describe('planDebris (#610)', () => {
  it('is a pure function of its stream: same draws, same plan; another seed, another', () => {
    const a = planDebris('logJam', LOGS, 14, createRng(7));
    const b = planDebris('logJam', LOGS, 14, createRng(7));
    const c = planDebris('logJam', LOGS, 14, createRng(8));
    expect(Array.from(b.lane)).toEqual(Array.from(a.lane));
    expect(Array.from(b.startAt)).toEqual(Array.from(a.startAt));
    expect(Array.from(c.lane)).not.toEqual(Array.from(a.lane));
  });

  it('spreads the lanes across the channel and the releases across the first part of the phase', () => {
    const plan = planDebris('logJam', HAZARD_DEBRIS_DEFAULTS.logJam!, 20, createRng(3));
    const d = HAZARD_DEBRIS_DEFAULTS.logJam!;
    for (const lane of plan.lane) expect(Math.abs(lane)).toBeLessThanOrEqual(d.spread);
    // One log per stratum: the sorted lanes are in distinct stripes of the channel.
    const sorted = Array.from(plan.lane).sort((x, y) => x - y);
    sorted.forEach((lane, i) => {
      expect(lane).toBeGreaterThanOrEqual(-d.spread + (i / d.count) * 2 * d.spread - 1e-5);
      expect(lane).toBeLessThanOrEqual(-d.spread + ((i + 1) / d.count) * 2 * d.spread + 1e-5);
    });
    for (const at of plan.startAt) {
      expect(at).toBeGreaterThanOrEqual(0);
      expect(at).toBeLessThan(0.4 * 20 + 1e-5);
    }
    // A log starts in the jam; a chunk hangs within the span's thickness.
    expect(Array.from(plan.along).every((v) => v === 0)).toBe(true);
    const ice = planDebris('iceBridge', ICE, 10, createRng(3));
    expect(Math.max(...Array.from(ice.along, Math.abs))).toBeLessThanOrEqual(3);
  });
});

describe('poseDebris — logs (#610)', () => {
  const path = buildDownstreamPath(frameAt, 0, 0.5, 200)!;
  const plan = planDebris('logJam', LOGS, 14, createRng(11));
  const out = new Float32Array(LOGS.count * DEBRIS_STRIDE);
  const state = (i: number) => out[i * DEBRIS_STRIDE + 4]!;

  it('holds the jam before it is active, harmless to a body standing in it', () => {
    const reached = poseDebris(plan, LOGS, path, -1, 60, 0, -50, out);
    expect(reached).toBe(false);
    for (let i = 0; i < LOGS.count; i += 1) expect(state(i)).toBe(DEBRIS_WAITING);
  });

  it('the jam is loose once active: a body in a lane is reached; one beside the channel is not', () => {
    const lane = plan.lane[0]!;
    // A body exactly where log 0 hangs.
    expect(poseDebris(plan, LOGS, path, 0, 60, lane, -50, out)).toBe(true);
    expect(poseDebris(plan, LOGS, path, 0, 60, 30, -50, out)).toBe(false);
  });

  it('runs each log downstream at its speed from its release, then retires it past the reach', () => {
    poseDebris(plan, LOGS, path, 14, 60, 1e9, 1e9, out);
    const i = Array.from(plan.startAt).indexOf(Math.min(...Array.from(plan.startAt)));
    const age = 14 - plan.startAt[i]!;
    // Far past the reach after 14 s at 10 m/s.
    expect(state(i)).toBe(DEBRIS_DOWN);
    poseDebris(plan, LOGS, path, plan.startAt[i]! + 2, 60, 1e9, 1e9, out);
    expect(state(i)).toBe(DEBRIS_MOVING);
    expect(out[i * DEBRIS_STRIDE + 2]).toBeCloseTo(-50 - LOGS.speed * 2, 0);
    expect(age).toBeGreaterThan(0);
  });

  it('a body downstream of a retired log is not reached by it', () => {
    poseDebris(plan, LOGS, path, 14, 60, 1e9, 1e9, out);
    expect(poseDebris(plan, LOGS, path, 14, 60, 0, -50 - 55, out)).toBe(false);
  });

  it('is a pure function of time: posing the same instant twice gives the same buffer', () => {
    poseDebris(plan, LOGS, path, 5.25, 60, 0, 0, out);
    const first = Array.from(out);
    poseDebris(plan, LOGS, path, 9, 60, 0, 0, out);
    poseDebris(plan, LOGS, path, 5.25, 60, 0, 0, out);
    expect(Array.from(out)).toEqual(first);
  });
});

describe('poseDebris — ice (#610)', () => {
  const path = buildDownstreamPath(frameAt, 0, 0.5, 100)!;
  const plan = planDebris('iceBridge', ICE, 10, createRng(5));
  const out = new Float32Array(ICE.count * DEBRIS_STRIDE);
  const fall = iceFallSeconds(ICE);
  const first = Array.from(plan.startAt).indexOf(Math.min(...Array.from(plan.startAt)));
  const at = (i: number): [number, number] => {
    const lane = plan.lane[i]!;
    return [lane, -50 - plan.along[i]!];
  };

  it('hangs overhead until it lets go: standing under the span is harmless then', () => {
    const [x, z] = at(first);
    expect(poseDebris(plan, ICE, path, -1, 40, x, z, out)).toBe(false);
    expect(out[first * DEBRIS_STRIDE + 5]).toBeCloseTo(ICE_DROP_HEIGHT, 5);
    expect(out[first * DEBRIS_STRIDE + 4]).toBe(DEBRIS_WAITING);
  });

  it('falls at its speed: dangerous near the water and for a moment after landing, then rubble', () => {
    const [x, z] = at(first);
    const t0 = plan.startAt[first]!;
    // Just let go: high above the head, no hit.
    expect(poseDebris(plan, ICE, path, t0 + 0.05, 40, x, z, out)).toBe(false);
    expect(out[first * DEBRIS_STRIDE + 4]).toBe(DEBRIS_MOVING);
    // Landing: under the body, hit.
    expect(poseDebris(plan, ICE, path, t0 + fall, 40, x, z, out)).toBe(true);
    expect(out[first * DEBRIS_STRIDE + 5]).toBeCloseTo(0, 5);
    // Still inside the impact window.
    expect(poseDebris(plan, ICE, path, t0 + fall + ICE_IMPACT_SECONDS * 0.9, 40, x, z, out)).toBe(true);
    // After it: the chunk lies there, no longer a hazard.
    expect(poseDebris(plan, ICE, path, t0 + fall + ICE_IMPACT_SECONDS + 0.1, 40, x, z, out)).toBe(false);
    expect(out[first * DEBRIS_STRIDE + 4]).toBe(DEBRIS_DOWN);
  });
});
