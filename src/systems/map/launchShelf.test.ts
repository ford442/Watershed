import { buildShelfTrigger, shelfRockT } from './launchShelf';
import { buildSegmentFrame, clearSegmentFrames, getSegmentShelf, publishSegmentFrames } from './segmentFrames';
import type { LaunchShelfConfig } from './MapSystem.types';

const SHELF: LaunchShelfConfig = {
  rockRef: { localX: -10, localZ: -25, scale: 4 },
  triggerHalfWidth: 3,
  triggerHalfLength: 4,
  triggerHeight: 5,
  triggerDownstreamOffset: 1,
  triggerYOffset: 2,
};

/** A straight 100 m segment dropping 100 m, running downstream (−z) from the origin. */
const fall = { getPoint: (t: number) => ({ x: 0, y: -100 * t, z: -100 * t }) };

describe('launch shelf on the segment frame', () => {
  afterEach(() => clearSegmentFrames());

  it("puts the rock where the segment's own length puts it", () => {
    expect(shelfRockT(SHELF, 100)).toBeCloseTo(0.25);
    expect(shelfRockT(SHELF, 200)).toBeCloseTo(0.375);
    expect(shelfRockT(SHELF, 10)).toBe(0);
  });

  it('places the box on the path: the rock side, past the rock, above it', () => {
    const trigger = buildShelfTrigger(fall, 100, SHELF);
    const d = Math.SQRT1_2;
    expect(trigger.zAxis.y).toBeCloseTo(-d);
    expect(trigger.center.x).toBeCloseTo(-10);
    expect(trigger.center.y).toBeCloseTo(-25 - d + 2);
    expect(trigger.center.z).toBeCloseTo(-25 - d);
    expect(trigger.halfWidth).toBe(3);
    expect(trigger.downstream).toEqual({ x: expect.closeTo(0), y: 0, z: expect.closeTo(-1) });
  });

  it('launches toward the end of a fall that turns', () => {
    const turning = { getPoint: (t: number) => ({ x: 40 * t * t, y: -90 * t, z: -40 * t }) };
    const { downstream } = buildShelfTrigger(turning, 110, SHELF);
    expect(downstream.x).toBeGreaterThan(0.6);
    expect(downstream.z).toBeLessThan(0);
    expect(Math.hypot(downstream.x, downstream.z)).toBeCloseTo(1);
  });

  it('publishes the trigger, and the rock as the take-off, on the frame of a segment that authors one', () => {
    publishSegmentFrames([
      buildSegmentFrame(9, fall),
      buildSegmentFrame(10, fall, null, null, SHELF),
    ]);
    expect(getSegmentShelf(9)).toBeNull();
    expect(getSegmentShelf(10)?.halfLength).toBe(4);
    expect(getSegmentShelf(11)).toBeNull();
  });

  it('a legacyFrame shelf ignores the path: a fixed tangent over 100 m from the start, launching down -Z', () => {
    const turning = { getPoint: (t: number) => ({ x: 7 + 40 * t * t, y: 3 - 90 * t, z: -40 * t }) };
    const legacy = { ...SHELF, legacyFrame: true };
    const length = Math.hypot(0.92, 0.12);
    // The rock 25 m along (t = 0.25 of 100 m, whatever the segment's length), the box 1 m past it, 2 m up.
    const trigger = buildShelfTrigger(turning, 140, legacy);
    expect(shelfRockT(legacy, 140)).toBeCloseTo(0.25);
    expect(trigger.center.x).toBeCloseTo(7 - 10);
    expect(trigger.center.y).toBeCloseTo(3 - (0.92 / length) * 26 + 2);
    expect(trigger.center.z).toBeCloseTo(-(0.12 / length) * 26);
    expect(trigger.xAxis).toEqual({ x: 1, y: 0, z: 0 });
    expect(trigger.downstream).toEqual({ x: 0, y: 0, z: -1 });
  });
});
