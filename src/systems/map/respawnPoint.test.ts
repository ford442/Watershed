import { afterEach, describe, expect, it } from 'vitest';
import { clearSegmentBathymetry, createSegmentBathymetrySource, registerSegmentBathymetry } from '../water/bathymetrySampler';
import { RESPAWN_CLEARANCE, respawnPoint } from './respawnPoint';

/** A flat floor `h` above a level path at y = −100, z from 0 to −50. */
const floorAt = (id: number, h: number) =>
  registerSegmentBathymetry(
    id,
    createSegmentBathymetrySource(id, { segmentsX: 1, segmentsZ: 1, width: 20, h: new Float32Array(4).fill(h), rows: new Float32Array([0, -100, 0, 0, -100, -50]) }),
  );
const points = { 4: { x: 0, y: -100, z: 0 } };

afterEach(() => clearSegmentBathymetry());

describe('respawnPoint', () => {
  it('is the published spawn point where the bed lies well below it', () => {
    floorAt(4, -3);
    expect(respawnPoint(points, 4)).toEqual(points[4]);
  });

  it('stands on a bed that lies above the path, its own or the segment before it', () => {
    floorAt(4, 0.4);
    expect(respawnPoint(points, 4)!.y).toBeCloseTo(-99.6 + RESPAWN_CLEARANCE, 4);
    floorAt(3, 1.5);
    expect(respawnPoint(points, 4)!.y).toBeCloseTo(-98.5 + RESPAWN_CLEARANCE, 4);
  });

  it('finds the bed when rounding leaves the point just off the seam', () => {
    floorAt(4, 0.4);
    expect(respawnPoint({ 4: { x: 0, y: -100, z: 1e-5 } }, 4)!.y).toBeCloseTo(-99.6 + RESPAWN_CLEARANCE, 4);
  });

  it('falls back to the point itself with no bed mounted, and to nothing with no point', () => {
    expect(respawnPoint(points, 4)).toEqual(points[4]);
    expect(respawnPoint(points, 5)).toBeUndefined();
  });
});
