import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SimCore, SIM_DT } from '../../sim/core/SimCore';
import { gameEvents } from '../events/GameEvents';
import { buildSegmentFrame, clearSegmentFrames, publishSegmentFrames } from '../map/segmentFrames';
import { createHazardSimSystem, loadHazardRuntime } from './hazardSimSystem';
import { DEBRIS_STRIDE } from './hazardDebris';
import { getLiveHazards, resetHazardLive } from './hazardLive';

const run = vi.hoisted(() => ({
  levelData: { hazards: [] as unknown[] },
  shock: vi.fn(),
}));

vi.mock('../journey/runSession', () => ({
  getRunMap: () => ({ levelData: run.levelData }),
  shockRunSurvival: run.shock,
}));

/** Segment 2: a straight reach from z = −100 to −200; the anchor (t = 0.5) sits at z = −150. */
function publishReach(): void {
  publishSegmentFrames([buildSegmentFrame(2, { getPoint: (t) => ({ x: 0, y: -10, z: -100 - 100 * t }) })]);
}

const JAM = {
  id: 'jam',
  kind: 'logJam',
  segmentIndex: 2,
  armDistance: 100,
  radius: 40,
  trigger: { type: 'proximity', distance: 40 },
  telegraphSeconds: 2,
  activeSeconds: 8,
  debris: { count: 10, speed: 10, size: 1.5, spread: 3 },
  consequence: { wetness: 0.3, chill: 0.1 },
};

const ICE = {
  ...JAM,
  id: 'bridge',
  kind: 'iceBridge',
  debris: { count: 10, speed: 6, size: 2, spread: 4 },
  consequence: { wetness: 0.2, chill: 0.4 },
};

interface Result {
  what: string[];
  /** The pieces as they hung when the telegraph began, and the step it began on. */
  layout: number[];
}

/** A runner at x = `x` heading downstream at `speed` m/s, `seconds` of sim, run from `seed`. */
function runDownstream(core: SimCore, seconds: number, opts: { seed?: number; x?: number; speed?: number; stopAt?: number } = {}): Result {
  const out: Result = { what: [], layout: [] };
  const offPhase = gameEvents.on('hazard-phase', (d) => {
    out.what.push(`${d.hazardId}:${d.phase}`);
    if (d.phase === 'telegraph') {
      const debris = getLiveHazards().find((h) => h.id === d.hazardId)?.debris;
      if (debris) out.layout = Array.from(debris.data);
    }
  });
  const offHit = gameEvents.on('hazard-hit', (d) => out.what.push(`${d.hazardId}:hit`));
  core.reset(opts.seed);
  const v = core.ctx.vehicle;
  v.valid = true;
  v.posOk = true;
  let z = 0;
  for (let i = 0; i < Math.round(seconds / SIM_DT); i += 1) {
    z = Math.max(opts.stopAt ?? -Infinity, z - (opts.speed ?? 10) * SIM_DT);
    v.x = opts.x ?? 0;
    v.y = -9;
    v.z = z;
    core.step();
  }
  offPhase();
  offHit();
  return out;
}

describe('debris hazards on the sim clock (#610)', () => {
  let core: SimCore;

  beforeAll(async () => {
    await loadHazardRuntime();
  });

  beforeEach(() => {
    core = new SimCore();
    core.register(createHazardSimSystem());
    run.levelData = { hazards: [JAM] };
    run.shock.mockClear();
    publishReach();
  });

  afterEach(() => {
    clearSegmentFrames();
    gameEvents.clear();
    resetHazardLive();
  });

  it('a runner who barrels through the jam as it lets go is struck once, and the shock is the authored one', () => {
    const { what } = runDownstream(core, 30);
    expect(what).toEqual(['jam:armed', 'jam:telegraph', 'jam:active', 'jam:hit', 'jam:spent']);
    expect(run.shock).toHaveBeenCalledTimes(1);
    expect(run.shock).toHaveBeenCalledWith({ wetness: 0.3, chill: 0.1 });
  });

  it('a runner far off to one side is inside the radius but never struck: debris reaches by overlap', () => {
    const { what } = runDownstream(core, 30, { x: 25 });
    expect(what).toEqual(['jam:armed', 'jam:telegraph', 'jam:active', 'jam:spent']);
    expect(run.shock).not.toHaveBeenCalled();
  });

  it('draws the layout from the run stream once, when it arms: same seed, same jam; another seed, another', () => {
    const a = runDownstream(core, 30, { seed: 99 });
    const b = runDownstream(core, 30, { seed: 99 });
    const c = runDownstream(core, 30, { seed: 100 });
    expect(a.layout.length).toBe(JAM.debris.count * DEBRIS_STRIDE);
    expect(b.layout).toEqual(a.layout);
    expect(b.what).toEqual(a.what);
    expect(c.layout).not.toEqual(a.layout);
    // The jam hangs on the anchor: every log within its spread of z = −150, none yet moving.
    for (let i = 0; i < JAM.debris.count; i += 1) {
      const o = i * DEBRIS_STRIDE;
      expect(a.layout[o + 2]).toBeCloseTo(-150, 3);
      expect(Math.abs(a.layout[o]!)).toBeLessThanOrEqual(JAM.debris.spread + 0.7);
      expect(a.layout[o + 4]).toBe(0);
    }
  });

  it('draws nothing from the stream before it arms, so a map with a far-off jam leaves the stream alone', () => {
    const probe = new SimCore();
    probe.register(createHazardSimSystem());
    run.levelData = { hazards: [{ ...JAM, segmentIndex: 2, armDistance: 5 }] };
    probe.reset(7);
    const first = probe.ctx.rng();
    probe.reset(7);
    // Stand miles away: it never arms, never draws.
    probe.ctx.vehicle.valid = true;
    probe.ctx.vehicle.posOk = true;
    probe.ctx.vehicle.z = 9000;
    for (let i = 0; i < 60; i += 1) probe.step();
    expect(probe.ctx.rng()).toBe(first);
  });

  it('an ice bridge strikes a runner under the span as the chunks land, and not one who holds short', () => {
    run.levelData = { hazards: [ICE] };
    const through = runDownstream(core, 45, { speed: 6 });
    expect(through.what).toEqual(['bridge:armed', 'bridge:telegraph', 'bridge:active', 'bridge:hit', 'bridge:spent']);
    run.shock.mockClear();
    // Held 38 m short of the span, past the trigger: it telegraphs, falls, is spent, and never reaches them.
    const held = runDownstream(core, 45, { speed: 6, stopAt: -112 });
    expect(held.what).toEqual(['bridge:armed', 'bridge:telegraph', 'bridge:active', 'bridge:spent']);
    expect(run.shock).not.toHaveBeenCalled();
  });
});
