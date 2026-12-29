/** A recorded ghost moves as the boat did: between its two nearest samples, never past them (#671). */
import { describe, expect, it } from 'vitest';
import { decodeGhost, encodeGhostSamples } from './ghostCodec';
import { interpolateGhost } from './ghostPlayback';

const track = (zs: number[]) =>
  decodeGhost(encodeGhostSamples(zs.map((pz) => ({ px: 0, py: 0, pz, qx: 0, qy: 0, qz: 0, qw: 1 }))))!;

describe('interpolateGhost', () => {
  it('draws a steady boat steadily, frame by frame', () => {
    const ghost = track(Array.from({ length: 20 }, (_, i) => -i));
    // From the second sample to the last but one: the end samples have no neighbour to steer by.
    for (let frame = 6; frame <= 108; frame += 1) {
      expect(interpolateGhost(ghost, frame / 60)!.pz, `frame ${frame}`).toBeCloseTo(-frame / 6, 3);
    }
  });

  it('is at a sample at its time, and between two in between', () => {
    const zs = [0, -1, -4, -5, -9, -9, -10];
    const ghost = track(zs);
    zs.forEach((z, i) => expect(interpolateGhost(ghost, i / 10)!.pz).toBeCloseTo(z, 3));
    for (let i = 0; i + 1 < zs.length; i += 1) {
      const mid = interpolateGhost(ghost, (i + 0.5) / 10)!.pz;
      expect(mid).toBeLessThanOrEqual(zs[i]! + 0.3);
      expect(mid).toBeGreaterThanOrEqual(zs[i + 1]! - 0.3);
    }
  });
});
