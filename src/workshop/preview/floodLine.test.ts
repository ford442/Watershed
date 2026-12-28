import { describe, expect, it } from 'vitest';
import { FloodLine, FLOOD_WET_DEPTH } from './floodLine';

const W = 21;
const H = 3;
/** A V of a channel: bed rises 0.2 m per cell away from column 10. */
const bed = Float32Array.from({ length: W * H }, (_, i) => -1 + Math.abs((i % W) - 10) * 0.2);
const field = (eta: number) => ({ h: new Float32Array(W * H).fill(eta), b: bed, width: W, height: H, stillDepth: 1, bankBed: 3 });
const centre = [10, 10, 10];
/** Depth is 2 + η − 0.2 d, so the edge is where that equals the wet threshold. */
const halfWidth = (eta: number) => (2 + eta - FLOOD_WET_DEPTH) / 0.2;

describe('FloodLine', () => {
  it('finds the edges between cells, both sides of the centreline', () => {
    const line = new FloodLine(H);
    line.update(field(-0.5), centre);
    expect(line.nowLeft[1]).toBeCloseTo(10 - halfWidth(-0.5), 4);
    expect(line.nowRight[1]).toBeCloseTo(10 + halfWidth(-0.5), 4);
    expect(line.widths(0, 2)).toEqual({ now: expect.closeTo(2 * halfWidth(-0.5), 3), peak: expect.closeTo(2 * halfWidth(-0.5), 3), rows: 3 });
  });

  it('keeps the high-water mark while the river falls, until a reset', () => {
    const line = new FloodLine(H);
    line.update(field(-0.8), centre);
    line.update(field(-0.3), centre);
    line.update(field(-0.8), centre);
    const w = line.widths(0, 2);
    expect(w.now).toBeCloseTo(2 * halfWidth(-0.8), 3);
    expect(w.peak).toBeCloseTo(2 * halfWidth(-0.3), 3);
    expect(line.eta[0]).toBeCloseTo(-0.3, 5);
    line.reset();
    expect(line.widths(0, 2)).toEqual({ now: 0, peak: 0, rows: 0 });
  });

  it('a pool behind a dry bank is not the river', () => {
    const f = field(-0.8);
    const b = Float32Array.from(bed);
    // Column 18 is a hole behind the bank: wet, but not reached from the centreline.
    for (let r = 0; r < H; r += 1) b[r * W + 18] = -1;
    const line = new FloodLine(H);
    line.update({ ...f, b }, centre);
    expect(line.nowRight[0]).toBeCloseTo(10 + halfWidth(-0.8), 3);
  });

  it('stops at the canyon wall, however far over it the stage stands', () => {
    const b = Float32Array.from(bed);
    for (let r = 0; r < H; r += 1) for (const x of [0, 1, 2, 18, 19, 20]) b[r * W + x] = 3;
    const line = new FloodLine(H);
    line.update({ ...field(2.5), b }, centre);
    expect(line.nowLeft[0]).toBeGreaterThan(2);
    expect(line.nowRight[0]).toBeLessThan(18);
  });

  it('rows with no segment, or no water near the centreline, are left out', () => {
    const line = new FloodLine(H);
    line.update(field(-0.8), [NaN, 10, 10]);
    expect(line.widths(0, 2).rows).toBe(2);
    line.reset();
    line.update(field(-3), centre);
    expect(line.widths(0, 2).rows).toBe(0);
  });
});
