import { describe, expect, it } from 'vitest';
import { RIVER_DUCK, RiverVoiceDuck } from './riverVoiceDuck';

const run = (duck: RiverVoiceDuck, seconds: number, dt = 1 / 60) => {
  let g = duck.gain;
  for (let t = 0; t < seconds; t += dt) g = duck.step(dt);
  return g;
};

describe('RiverVoiceDuck', () => {
  it('stays at unity with no caption', () => {
    expect(run(new RiverVoiceDuck(), 2)).toBe(1);
  });

  it('ducks fast under a caption, holds, then releases', () => {
    const duck = new RiverVoiceDuck();
    duck.trigger(1);
    expect(run(duck, 0.3)).toBeCloseTo(RIVER_DUCK.depth, 2);
    expect(run(duck, RIVER_DUCK.hold - 0.4)).toBeCloseTo(RIVER_DUCK.depth, 2);
    expect(run(duck, 4)).toBeGreaterThan(0.99);
  });

  it('holds a hazard caption longer, and a lower one never shortens it', () => {
    const duck = new RiverVoiceDuck();
    duck.trigger(3);
    duck.trigger(1);
    run(duck, RIVER_DUCK.hold + 0.3);
    expect(duck.gain).toBeCloseTo(RIVER_DUCK.depth, 2);
    duck.reset();
    expect(duck.gain).toBe(1);
    expect(duck.step(Number.NaN)).toBe(1);
  });
});
