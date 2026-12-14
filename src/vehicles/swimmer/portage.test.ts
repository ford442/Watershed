import { describe, expect, it } from 'vitest';
import type { LevelData } from '../../systems/map/MapSystem.types';
import type { SegmentFrame } from '../../systems/map/segmentFrames';
import { carryPointInto, framePointInto, portageOnOffer, portageSpans, PORTAGE } from './portage';

/** A straight segment from (x0, 0, z0) running 100 m along (dx, dz). */
function frame(index: number, x0: number, z0: number, dx: number, dz: number): SegmentFrame {
  const samples = Array.from({ length: 11 }, (_, i) => [x0 + dx * 10 * i, 0, z0 + dz * 10 * i] as [number, number, number]);
  return { index, zStart: z0, zEnd: z0 + dz * 100, pathYMin: 0, pathYMax: 0, samples };
}

const level = (segments: Array<{ index: number; portage?: unknown }>) => ({ segments }) as unknown as Pick<LevelData, 'segments'>;

describe('portage (#624 A)', () => {
  it('reads the valid spans, clamped and in segment order', () => {
    const spans = portageSpans(
      level([
        { index: 12, portage: { startT: 0.2, endT: 0.9, seconds: 30, side: -1 } },
        { index: 3 },
        { index: 11, portage: { startT: -1, endT: 2, seconds: 40 } },
        { index: 5, portage: { startT: 0.5, endT: 0.5, seconds: 10 } },
        { index: 6, portage: { startT: 0.1, endT: 0.5, seconds: 0 } },
      ]),
    );
    expect(spans).toEqual([
      { segmentIndex: 11, startT: 0, endT: 1, seconds: 40, side: 1 },
      { segmentIndex: 12, startT: 0.2, endT: 0.9, seconds: 30, side: -1 },
    ]);
  });

  it('puts a frame point to the right of a downstream-facing centreline', () => {
    const f = frame(0, 0, 0, 0, -1);
    const p = framePointInto(f, 0.5, 2, { x: 0, y: 0, z: 0 });
    // Facing −z, right is +x.
    expect(p).toEqual({ x: 2, y: 0, z: -50 });
  });

  it('offers the carry from upstream within reach, not once past its start', () => {
    const spans = [{ segmentIndex: 4, startT: 0.5, endT: 0.9, seconds: 40, side: 1 as const }];
    // A river running +x: the start is at x = 50.
    const f = frame(4, 0, 0, 1, 0);
    const frameOf = (i: number) => (i === 4 ? f : null);
    const s = { x: 0, y: 0, z: 0 };
    expect(portageOnOffer(spans, { x: 50 - PORTAGE.OFFER_DISTANCE - 1, y: 0, z: 0 }, frameOf, s)).toBeNull();
    expect(portageOnOffer(spans, { x: 30, y: 0, z: 0 }, frameOf, s)).toBe(spans[0]);
    expect(portageOnOffer(spans, { x: 50 + PORTAGE.OFFER_PAST - 1, y: 0, z: 5 }, frameOf, s)).toBe(spans[0]);
    expect(portageOnOffer(spans, { x: 50 + PORTAGE.OFFER_PAST + 1, y: 0, z: 0 }, frameOf, s)).toBeNull();
    // No live frame for the segment: nothing on offer.
    expect(portageOnOffer(spans, { x: 30, y: 0, z: 0 }, () => null, s)).toBeNull();
  });

  it('carries along the bank on the span\'s side and sets down at its end', () => {
    const f = frame(4, 0, 0, 0, -1);
    const span = { segmentIndex: 4, startT: 0.2, endT: 0.6, seconds: 40, side: -1 as const };
    const out = { x: 0, y: 0, z: 0 };
    expect(carryPointInto(f, span, 0, out)).toEqual({ x: 0, y: PORTAGE.CARRY_LIFT, z: -20 });
    carryPointInto(f, span, 0.5, out);
    expect(out.x).toBeCloseTo(-PORTAGE.BANK_OFFSET);
    expect(out.z).toBeCloseTo(-40);
    carryPointInto(f, span, 1, out);
    expect(out.x).toBeCloseTo(0);
    expect(out.z).toBeCloseTo(-60);
    expect(out.y).toBe(PORTAGE.SET_DOWN_LIFT);
  });
});
