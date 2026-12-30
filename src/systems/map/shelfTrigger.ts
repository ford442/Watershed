/**
 * shelfTrigger.ts — where a segment's launch shelf is in the world (#681).
 *
 * Built from the segment's authored `launchShelf`, its path and its width, when its frame is
 * published; the vehicles read it from the frame of the segment the player is in
 * (`getShelfTrigger`). The shelf is where its slab is drawn: the rock a map places at
 * `rockRef` with `snap: false`.
 */
import { legacyAuthoredY } from '../../terrain/placement/legacyY';
import type { LaunchShelfConfig } from './MapSystem.types';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface ShelfTrigger {
  center: Vec3;
  xAxis: Vec3; // binormal / lateral
  yAxis: Vec3; // world up
  zAxis: Vec3; // down the fall, along the path tangent
  halfWidth: number;
  halfHeight: number;
  halfLength: number;
  /** Horizontal downstream direction: where the launch pushes. */
  downstream: Vec3;
}

/** The path as the builder reads it — THREE.CatmullRomCurve3 satisfies it. */
export interface ShelfPath {
  getPoint(t: number): Vec3;
  getTangent(t: number): Vec3;
  getLength(): number;
}

const UP: Vec3 = { x: 0, y: 1, z: 0 };

/**
 * The frame of a `legacyFrame` shelf: a fixed fall tangent from the segment's start over a
 * 100 m estimate, as the meander's was tuned. Its box is several metres from where the
 * segment's own path would put it.
 */
const LEGACY_TANGENT = normalize({ x: 0, y: -0.92, z: -0.12 });
const LEGACY_LENGTH = 100;

function normalize(v: Vec3): Vec3 {
  const len = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
  if (len < 1e-8) return { x: 0, y: 0, z: -1 };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function scale(v: Vec3, s: number): Vec3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

/** The rock's place as path parameter t, for a shelf on a segment `length` metres long. */
export function shelfPathT(
  shelf: { rockRef: { localZ: number }; legacyFrame?: boolean | undefined },
  length: number,
): number {
  const along = shelf.legacyFrame ? LEGACY_LENGTH : length;
  return Math.min(1, Math.max(0, 0.5 + shelf.rockRef.localZ / along));
}

export function buildShelfTrigger(
  shelf: LaunchShelfConfig,
  path: ShelfPath,
  canyonWidth: number,
  waterWidth: number,
): ShelfTrigger {
  const { localX, localZ } = shelf.rockRef;
  const t = shelfPathT(shelf, path.getLength());
  const tangent = shelf.legacyFrame ? LEGACY_TANGENT : normalize(path.getTangent(t));
  // tangent × up
  const binormal = normalize({ x: -tangent.z, y: 0, z: tangent.x });

  const rock = shelf.legacyFrame
    ? add(add(path.getPoint(0), scale(tangent, t * LEGACY_LENGTH)), scale(binormal, localX))
    : add(
        add(path.getPoint(t), scale(binormal, localX)),
        scale(UP, legacyAuthoredY('rocks', localX, localZ, canyonWidth, waterWidth / 2)),
      );
  // The trigger sits slightly down the fall from the rock.
  const center = add(add(rock, scale(tangent, shelf.triggerDownstreamOffset)), scale(UP, shelf.triggerYOffset));

  return {
    center,
    xAxis: binormal,
    yAxis: UP,
    zAxis: tangent,
    halfWidth: shelf.triggerHalfWidth,
    halfHeight: shelf.triggerHeight * 0.5,
    halfLength: shelf.triggerHalfLength,
    downstream: normalize({ x: tangent.x, y: 0, z: tangent.z }),
  };
}
