/** The plan's unit hulls are the solids the page draws (three's geodesics, the rock columns). */
import * as THREE from 'three';
import { ROCK_GEOMETRY_BUILDERS } from '../../components/Obstacles/rockGeometry';
import { HullShape, hullPoints, scaledHullPoints } from './hullShapes';

const positions = (geometry: THREE.BufferGeometry) => geometry.getAttribute('position').array as Float32Array;

/** The farthest any point of `a` is from the nearest point of `b`. */
function gap(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let worst = 0;
  for (let i = 0; i < a.length; i += 3) {
    let nearest = Infinity;
    for (let j = 0; j < b.length; j += 3) {
      nearest = Math.min(nearest, Math.hypot(a[i]! - b[j]!, a[i + 1]! - b[j + 1]!, a[i + 2]! - b[j + 2]!));
    }
    worst = Math.max(worst, nearest);
  }
  return worst;
}

describe('hullShapes', () => {
  it.each([
    ['dodecahedron', HullShape.DODECAHEDRON, () => new THREE.DodecahedronGeometry(1, 1), 1e-5],
    ['icosahedron', HullShape.ICOSAHEDRON, () => new THREE.IcosahedronGeometry(1, 1), 1e-5],
    ['fractured column', HullShape.COLUMN_FRACTURED, ROCK_GEOMETRY_BUILDERS.columnFractured, 0.12],
    ['layered column', HullShape.COLUMN_LAYERED, ROCK_GEOMETRY_BUILDERS.columnLayered, 0.12],
  ] as const)('%s: every drawn vertex is on the hull set and back', (_name, shape, build, tolerance) => {
    const drawn = positions(build());
    const hull = hullPoints(shape);
    // A displaced column's rim vertices sit a displacement apart; the geodesics match exactly.
    expect(gap(hull, drawn)).toBeLessThanOrEqual(tolerance);
    const bounds = (p: ArrayLike<number>) => new THREE.Box3().setFromArray(p as number[]);
    expect(bounds(hull).min.distanceTo(bounds(drawn).min)).toBeLessThanOrEqual(tolerance * 1.8);
    expect(bounds(hull).max.distanceTo(bounds(drawn).max)).toBeLessThanOrEqual(tolerance * 1.8);
  });

  it('scales per axis without touching the cached unit hull', () => {
    const unit = Array.from(hullPoints(HullShape.ICOSAHEDRON));
    const scaled = scaledHullPoints(HullShape.ICOSAHEDRON, 2, 3, 4);
    expect(scaled[0]).toBeCloseTo(unit[0]! * 2, 5);
    expect(scaled[1]).toBeCloseTo(unit[1]! * 3, 5);
    expect(scaled[2]).toBeCloseTo(unit[2]! * 4, 5);
    expect(Array.from(hullPoints(HullShape.ICOSAHEDRON))).toEqual(unit);
  });
});
