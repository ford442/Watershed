/**
 * hullShapes.ts — the canonical point sets a plan's hull bodies are scaled from (#657 A).
 *
 * A plan stores a hull as (shape id, scale) instead of its vertices, so the
 * worker, the page and a headless run build the same hull without three.js.
 * Each set is the undisplaced form of the geometry that is drawn:
 * `hullShapes.test.ts` holds every set to its geometry.
 */

type Point = readonly [number, number, number];

export const HullShape = {
  /** `DodecahedronGeometry(1, 1)`: the slot canyon's large boulders. */
  DODECAHEDRON: 1,
  /** `columnFractured`: a 7-sided frustum, base at y = 0. */
  COLUMN_FRACTURED: 2,
  /** `columnLayered`: an 8-sided frustum, base at y = 0. */
  COLUMN_LAYERED: 3,
  /** `IcosahedronGeometry(1, 1)`: pillar fragments. */
  ICOSAHEDRON: 4,
} as const;
export type HullShapeId = (typeof HullShape)[keyof typeof HullShape];

const PHI = (1 + Math.sqrt(5)) / 2;
const R = 1 / PHI;

const ICOSAHEDRON: readonly Point[] = [
  [-1, PHI, 0], [1, PHI, 0], [-1, -PHI, 0], [1, -PHI, 0],
  [0, -1, PHI], [0, 1, PHI], [0, -1, -PHI], [0, 1, -PHI],
  [PHI, 0, -1], [PHI, 0, 1], [-PHI, 0, -1], [-PHI, 0, 1],
];
const ICOSAHEDRON_FACES = [
  0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
  3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
];

const DODECAHEDRON: readonly Point[] = [
  [-1, -1, -1], [-1, -1, 1], [-1, 1, -1], [-1, 1, 1], [1, -1, -1], [1, -1, 1], [1, 1, -1], [1, 1, 1],
  [0, -R, -PHI], [0, -R, PHI], [0, R, -PHI], [0, R, PHI],
  [-R, -PHI, 0], [-R, PHI, 0], [R, -PHI, 0], [R, PHI, 0],
  [-PHI, 0, -R], [PHI, 0, -R], [-PHI, 0, R], [PHI, 0, R],
];
const DODECAHEDRON_FACES = [
  3, 11, 7, 3, 7, 15, 3, 15, 13, 7, 19, 17, 7, 17, 6, 7, 6, 15, 17, 4, 8, 17, 8, 10, 17, 10, 6,
  8, 0, 16, 8, 16, 2, 8, 2, 10, 0, 12, 1, 0, 1, 18, 0, 18, 16, 6, 10, 2, 6, 2, 13, 6, 13, 15,
  2, 16, 18, 2, 18, 3, 2, 3, 13, 18, 1, 9, 18, 9, 11, 18, 11, 3, 4, 14, 12, 4, 12, 0, 4, 0, 8,
  11, 9, 5, 11, 5, 19, 11, 19, 7, 19, 5, 14, 19, 14, 4, 19, 4, 17, 1, 12, 14, 1, 14, 5, 1, 5, 9,
];

/** A polyhedron split once (three's `detail` 1): its corners and edge midpoints, on the unit sphere. */
function geodesic(corners: readonly Point[], faces: readonly number[]): Float32Array {
  const points: number[] = [];
  const push = (x: number, y: number, z: number) => {
    const l = Math.sqrt(x * x + y * y + z * z);
    points.push(x / l, y / l, z / l);
  };
  for (const [x, y, z] of corners) push(x, y, z);
  const seen = new Set<number>();
  for (let f = 0; f < faces.length; f += 3) {
    for (let e = 0; e < 3; e += 1) {
      const a = faces[f + e]!;
      const b = faces[f + ((e + 1) % 3)]!;
      const edge = Math.min(a, b) * 100 + Math.max(a, b);
      if (seen.has(edge)) continue;
      seen.add(edge);
      const p = corners[a]!;
      const q = corners[b]!;
      push((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2);
    }
  }
  return new Float32Array(points);
}

/** `CylinderGeometry(top, bottom, height, sides)`'s two rims, moved to stand on y = 0. */
function frustum(top: number, bottom: number, height: number, sides: number): Float32Array {
  const points: number[] = [];
  for (const [radius, y] of [[top, height], [bottom, 0]] as const) {
    for (let i = 0; i < sides; i += 1) {
      const theta = (i / sides) * Math.PI * 2;
      points.push(radius * Math.sin(theta), y, radius * Math.cos(theta));
    }
  }
  return new Float32Array(points);
}

const BUILDERS: Readonly<Record<HullShapeId, () => Float32Array>> = {
  [HullShape.DODECAHEDRON]: () => geodesic(DODECAHEDRON, DODECAHEDRON_FACES),
  [HullShape.COLUMN_FRACTURED]: () => frustum(0.62, 0.82, 3.2, 7),
  [HullShape.COLUMN_LAYERED]: () => frustum(0.7, 0.9, 3.4, 8),
  [HullShape.ICOSAHEDRON]: () => geodesic(ICOSAHEDRON, ICOSAHEDRON_FACES),
};

// run-state: session — constant point sets, built on first use
const cache = new Map<number, Float32Array>();

/** The canonical points of a hull shape (x, y, z triples). Do not write to it. */
export function hullPoints(shape: number): Float32Array {
  const cached = cache.get(shape);
  if (cached) return cached;
  const build = BUILDERS[shape as HullShapeId];
  if (!build) throw new Error(`[hullShapes] unknown hull shape ${shape}`);
  const points = build();
  cache.set(shape, points);
  return points;
}

/** The points of a hull body: the canonical set times the record's scale. */
export function scaledHullPoints(shape: number, sx: number, sy: number, sz: number): Float32Array {
  const points = Float32Array.from(hullPoints(shape));
  for (let i = 0; i < points.length; i += 3) {
    points[i]! *= sx;
    points[i + 1]! *= sy;
    points[i + 2]! *= sz;
  }
  return points;
}
