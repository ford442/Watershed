/**
 * planBuilder.ts — a segment's `LevelPhysicsPlan` (#657 A).
 *
 * A pure function of the segment's build context (path, widths), its plan input,
 * its collision hull and its placement buffer. No three.js, no React, no run
 * state: the sim worker, the page and a headless run build the same bytes.
 *
 * Heights are segment-relative: the river descends hundreds of metres, so a body
 * that belongs on the water stands on the segment's own sheet (path point +
 * `WATER_LEVEL`), never on an absolute world Y.
 *
 * A new kind of obstacle is a `plan…` function here, a `PlanKind`, and one entry
 * in the page's render table (components/LevelBodies.tsx).
 */
import { FLOATING_OBJECT, WATER_LEVEL } from '../../constants/game';
import { VEHICLE_TUNING } from '../../constants/vehicleTuning';
import { sinHash } from '../../math/hash';
import { quatFromEuler } from '../../math/quat';
import { createRng } from '../../math/random';
import { clamp } from '../../math/scalar';
import {
  TRESTLE_DECK_HEIGHT,
  TRESTLE_PLANK_LENGTH,
  TRESTLE_PLANK_THICKNESS,
  trestleSpanAt,
} from '../../systems/lumber/trestleSpan';
import type { Vec3 } from '../../terrain/meshMath';
import { auxRockType, categoryRange, PLACEMENT_STRIDE, PlacementAux, PlacementField as F, readPlacements } from '../../terrain/placement/format';
import { pathTangent } from '../../terrain/placement/frame';
import { BOULDER_SQUASH, LARGE_BOULDER_SCALE, layoutSlotDecor } from '../../terrain/slotDecor';
import type { GeometryBuffers, SegmentPath } from '../../terrain/segmentMeshBuild';
import { HullShape } from './hullShapes';
import { DEBRIS_KINDS, hullFloor, packPlan, PlanKind, PlanMotion, PlanShape, type PlanBody } from './planFormat';
import type { SegmentPhysicsInput } from './planInput';

/** Metres below the sheet a floating object is released at. */
const DEBRIS_DRAFT = 0.2;
/** Debris is one mass whatever its size (0.3 kg): the water force is tuned to it. */
export const DEBRIS_MASS = FLOATING_OBJECT.DEBRIS_DENSITY * FLOATING_OBJECT.DEBRIS_VOLUME * 0.001;

const cube = (s: number): Vec3 => ({ x: s, y: s, z: s });

/** The horizontal right of a tangent, +X where it is vertical (`pathLateralOrX`). */
function rightOf(tangent: Vec3): Vec3 {
  const lengthSq = tangent.z * tangent.z + tangent.x * tangent.x;
  if (lengthSq < 1e-6) return { x: 1, y: 0, z: 0 };
  const l = Math.sqrt(lengthSq);
  return { x: -tangent.z / l, y: 0, z: tangent.x / l };
}

/** The rocks and logs along the channel banks: one to three a segment. */
function planObstacles(path: SegmentPath, segmentId: number, o: SegmentPhysicsInput['obstacles']): PlanBody[] {
  return Array.from({ length: o.count }, (_, index): PlanBody => {
    const seed = segmentId * 911 + index * 73;
    const t = clamp(0.24 + index * 0.24 + sinHash(seed) * 0.08, 0.08, 0.92);
    const point = path.getPoint(t);
    const tangent = pathTangent(path, t);
    const right = rightOf(tangent);
    const side = sinHash(seed + 3) > 0.5 ? 1 : -1;
    const bank = side * Math.min(o.canyonWidth * 0.44, o.waterWidth * 0.5 + 1.1 + sinHash(seed + 7) * 3.2);
    const position = {
      x: point.x + right.x * bank,
      y: point.y + (o.waterfall ? 0.6 : 0.25 + sinHash(seed + 11) * 0.5),
      z: point.z + right.z * bank,
    };
    const yaw = Math.atan2(tangent.x, tangent.z) + (sinHash(seed + 17) - 0.5) * Math.PI;
    const base = { shape: PlanShape.BOX, motion: PlanMotion.FIXED, position, restitution: 0.05, index };
    if (o.logFirst && index === 0) {
      const s = 0.85 + sinHash(seed + 19) * 0.35;
      return {
        ...base,
        kind: PlanKind.LOG,
        rotation: quatFromEuler(0, yaw, Math.PI / 2),
        size: { x: 1.45 * s, y: 0.22 * s, z: 0.28 * s },
        friction: 0.65,
      };
    }
    const s = 0.85 + sinHash(seed + 23) * (o.dense ? 0.9 : 0.55);
    return {
      ...base,
      kind: PlanKind.ROCK,
      rotation: quatFromEuler(sinHash(seed + 29) * 0.4, yaw, sinHash(seed + 31) * 0.35),
      size: { x: 0.65 * s, y: 0.45 * s, z: 0.65 * s },
      friction: 0.9,
    };
  });
}

/** Metres above the centreline an authored log's centre sits. */
const AUTHORED_LOG_RISE = 0.3;
/** Authored records number on from the procedural ones, so the two never share a `(kind, index)`. */
const AUTHORED_INDEX = 16;

/** The map's authored obstacles: a log lying level across the channel. */
function planAuthored(path: SegmentPath, authored: SegmentPhysicsInput['authored']): PlanBody[] {
  return (authored ?? []).map((o, i): PlanBody => {
    const t = clamp(o.at, 0, 1);
    const point = path.getPoint(t);
    const right = rightOf(pathTangent(path, t));
    const across = o.across ?? 0;
    const radius = o.radius ?? 0.3;
    return {
      kind: PlanKind.LOG,
      shape: PlanShape.BOX,
      motion: PlanMotion.FIXED,
      position: { x: point.x + right.x * across, y: point.y + AUTHORED_LOG_RISE, z: point.z + right.z * across },
      // Turns local +X (the log's long axis) onto the channel's right vector.
      rotation: quatFromEuler(0, Math.atan2(-right.z, right.x), 0),
      size: { x: o.length / 2, y: radius, z: radius },
      friction: 0.65,
      restitution: 0.05,
      index: AUTHORED_INDEX + i,
    };
  });
}

/** The slot canyon's solid boulders. */
function planBoulders(path: SegmentPath, input: SegmentPhysicsInput): PlanBody[] {
  if (!input.slotDecor) return [];
  return layoutSlotDecor(path, input.slotDecor)
    .boulders.filter((b) => b.scale > LARGE_BOULDER_SCALE)
    .map((b, index) => ({
      kind: PlanKind.BOULDER,
      shape: PlanShape.HULL,
      motion: PlanMotion.FIXED,
      hull: HullShape.DODECAHEDRON,
      position: b.position,
      rotation: quatFromEuler(...b.rotation),
      size: { x: b.scale, y: b.scale * BOULDER_SQUASH, z: b.scale },
      friction: 1.1,
      restitution: 0.05,
      index,
    }));
}

/** The lumber trestle's surviving boards, on the segment's own water sheet. */
function planTrestle(path: SegmentPath, washout: number, waterWidth: number): PlanBody[] {
  const span = trestleSpanAt(washout, waterWidth, path.getLength());
  return span.planks.map((plank) => {
    const t = clamp(plank.t, 0, 1);
    const point = path.getPoint(t);
    const tangent = pathTangent(path, t);
    const right = rightOf(tangent);
    return {
      kind: PlanKind.PLANK,
      shape: PlanShape.BOX,
      motion: PlanMotion.KINEMATIC,
      position: {
        x: point.x + right.x * plank.lateralOffset,
        y: point.y + WATER_LEVEL + TRESTLE_DECK_HEIGHT,
        z: point.z + right.z * plank.lateralOffset,
      },
      rotation: quatFromEuler(0, Math.atan2(tangent.x, tangent.z), 0),
      size: { x: plank.width / 2, y: TRESTLE_PLANK_THICKNESS / 2, z: TRESTLE_PLANK_LENGTH / 2 },
      friction: 0.85,
      restitution: 0.05,
      breakSpeed: span.breakSpeed,
      index: plank.index,
    };
  });
}

/** The hull's height at (x, z): the highest triangle over it, or null off the mesh. */
function hullHeight(hull: GeometryBuffers | null, x: number, z: number): number | null {
  const p = hull?.attributes['position']?.array;
  const index = hull?.index;
  if (!p || !index) return null;
  let height: number | null = null;
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i]! * 3;
    const b = index[i + 1]! * 3;
    const c = index[i + 2]! * 3;
    const abx = p[b]! - p[a]!;
    const abz = p[b + 2]! - p[a + 2]!;
    const acx = p[c]! - p[a]!;
    const acz = p[c + 2]! - p[a + 2]!;
    const area = abx * acz - abz * acx;
    if (Math.abs(area) < 1e-9) continue;
    const dx = x - p[a]!;
    const dz = z - p[a + 2]!;
    const u = (dx * acz - dz * acx) / area;
    const v = (abx * dz - abz * dx) / area;
    if (u < 0 || v < 0 || u + v > 1) continue;
    const y = p[a + 1]! + u * (p[b + 1]! - p[a + 1]!) + v * (p[c + 1]! - p[a + 1]!);
    if (height === null || y > height) height = y;
  }
  return height;
}

/** One floating object's variant and full size (metres), in the generator's draw order. */
function debrisShape(rng: () => number): { variant: number; scale: Vec3 } {
  const roll = rng();
  if (roll < 0.35) return { variant: DEBRIS_KINDS.indexOf('log'), scale: { x: 0.35, y: 0.35, z: 1.8 + rng() * 0.4 } };
  if (roll < 0.55) {
    const x = 0.7 + rng() * 0.2;
    return { variant: DEBRIS_KINDS.indexOf('tire'), scale: { x, y: 0.25, z: 0.7 + rng() * 0.2 } };
  }
  if (roll < 0.75) {
    const x = 0.9 + rng() * 0.3;
    return { variant: DEBRIS_KINDS.indexOf('boat'), scale: { x, y: 0.35, z: 1.4 + rng() * 0.4 } };
  }
  return { variant: DEBRIS_KINDS.indexOf('debris'), scale: cube(0.25 + rng() * 0.35) };
}

/**
 * Logs, tyres, boats and junk afloat in the channel. The channel is not symmetric, so a drawn
 * offset can land inside a bank: it is halved until the bed is under the draft, and an object
 * that still finds no water lies on the ground rather than under it.
 */
function planDebris(path: SegmentPath, segmentId: number, waterWidth: number, hull: GeometryBuffers | null): PlanBody[] {
  const count = Math.min(FLOATING_OBJECT.MAX_PER_SEGMENT, Math.floor(path.getLength() / 5));
  const rng = createRng(segmentId * 7919);
  const out: PlanBody[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = rng();
    const point = path.getPoint(t);
    const right = rightOf(pathTangent(path, t));
    let across = (rng() - 0.5) * 2 * waterWidth * 0.35;
    const { variant, scale } = debrisShape(rng);
    const rotation = quatFromEuler((rng() - 0.5) * 0.3, rng() * Math.PI * 2, (rng() - 0.5) * 0.3);
    const home = path.getPoint(Math.min(1, (i + 1) / count));
    let y = point.y + WATER_LEVEL - DEBRIS_DRAFT;
    for (let tries = 0; ; tries += 1) {
      const ground = hullHeight(hull, point.x + right.x * across, point.z + right.z * across);
      if (ground === null || ground + scale.y / 2 < y) break;
      if (tries === 3) {
        y = ground + scale.y / 2 + 0.05;
        break;
      }
      across *= 0.5;
    }
    out.push({
      kind: PlanKind.DEBRIS,
      shape: PlanShape.BOX,
      motion: PlanMotion.DYNAMIC,
      position: { x: point.x + right.x * across, y, z: point.z + right.z * across },
      rotation,
      size: { x: scale.x / 2, y: scale.y / 2, z: scale.z / 2 },
      friction: 0.3,
      restitution: 0.2,
      mass: DEBRIS_MASS,
      linearDamping: 0.8,
      angularDamping: 0.6,
      index: i,
      variant,
      home: { x: home.x, z: home.z, radius: waterWidth * 0.4 },
    });
  }
  return out;
}

/** The authored stone columns: they stand until a fast enough hit brings them down. */
function planPillars(placements: ArrayBuffer | null): PlanBody[] {
  const view = readPlacements(placements);
  if (!view) return [];
  const { start, count } = categoryRange(view, 'rocks');
  const out: PlanBody[] = [];
  for (let k = 0; k < count; k += 1) {
    const o = (start + k) * PLACEMENT_STRIDE;
    const at = (field: number): number => view.records[o + field]!;
    const aux = at(F.AUX);
    if ((aux & PlacementAux.AUTHORED) === 0 || auxRockType(aux) !== 'column') continue;
    const layered = k % 2 === 1;
    out.push({
      kind: PlanKind.PILLAR,
      shape: PlanShape.HULL,
      motion: PlanMotion.FIXED,
      hull: layered ? HullShape.COLUMN_LAYERED : HullShape.COLUMN_FRACTURED,
      position: { x: at(F.PX), y: at(F.PY), z: at(F.PZ) },
      rotation: quatFromEuler(at(F.RX), at(F.RY), at(F.RZ)),
      size: { x: at(F.SX), y: at(F.SY), z: at(F.SZ) },
      friction: 0.5,
      restitution: 0,
      breakSpeed: VEHICLE_TUNING.pillarCrumble.speedThreshold,
      index: k,
      variant: layered ? 1 : 0,
    });
  }
  return out;
}

/** The segment's plan as one buffer (`readPlan` for the views, `physicsPlanDigest` to compare two). */
export function buildSegmentPhysicsPlan(
  ctx: { segmentPath: SegmentPath; segmentId: number; waterWidth: number },
  input: SegmentPhysicsInput,
  collision: GeometryBuffers | null,
  placements: ArrayBuffer | null,
): ArrayBuffer {
  const { segmentPath: path, segmentId, waterWidth } = ctx;
  const hull = input.openFloor ? null : collision;
  const floor = hullFloor(hull);
  return packPlan(
    segmentId,
    {
      friction: input.floorFriction,
      restitution: input.floorRestitution,
      vertices: floor?.vertices ?? null,
      indices: floor?.indices ?? null,
    },
    input.trestleWashout ?? 0,
    [
      ...planObstacles(path, segmentId, input.obstacles),
      ...planAuthored(path, input.authored),
      ...planBoulders(path, input),
      ...(input.trestleWashout === null ? [] : planTrestle(path, input.trestleWashout, waterWidth)),
      ...planDebris(path, segmentId, waterWidth, hull),
      ...planPillars(placements),
    ],
  );
}
