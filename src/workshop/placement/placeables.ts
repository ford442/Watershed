/**
 * placeables.ts — what the Workshop gizmo can move, and how a move is written
 * back into the level (River Workshop gizmo placement, #611 / #597 D.3).
 *
 * Five things have a place on the river:
 *
 *   prop        `segments[].decorations.rocks[]`   localX / localZ / scale / rotation
 *   hazard      `hazards[]`                        centerT / lateralOffset / radius
 *   checkpoint  `spawns.checkpoints[]`             a world position + its segment, radius
 *   spawn       `spawns.start`                     a world position, yaw
 *   respawn     `segments[].safeZone.respawnAt`    a *segment index*, shown at that segment's start
 *
 * `readPose` reads one as a world pose; `applyPose` takes a world pose (the
 * gizmo's proxy), snaps it to the segment's terrain tile (`segmentFrame.ts`) and
 * returns a **new** `LevelData` — or the same object when nothing changed, so
 * the store records no step. Heights are never authored: a prop has none (the
 * game reads the tile), a checkpoint keeps the height it hovers above the
 * surface, so the stored world Y follows the segment's own datum.
 *
 * Limits are the schema's (`level.schema.json`): rock scale 0.1–20, hazard
 * radius (0, 80], checkpoint radius 3–50, lateral offset ±40, 30 rocks per
 * segment, 10 checkpoints. A gizmo cannot author what the validator rejects.
 *
 * Pure: no React, no store.
 */

import { HAZARD_DEFAULT_RADIUS } from '../../systems/hazards/hazardTypes';
import type { DecorationPlacement, LevelData, LevelSegment } from '../../systems/map/MapSystem.types';
import { clamp01 } from '../../math/scalar';
import {
  lateralLimit,
  locateIn,
  locateInLevel,
  segmentFrame,
  tileHeight,
  worldAt,
  type SegmentFrame,
  type Vec3,
} from './segmentFrame';

export type PlaceableKind = 'prop' | 'hazard' | 'checkpoint' | 'spawn' | 'respawn';

export type PlaceableRef =
  | { kind: 'prop'; segmentIndex: number; index: number }
  | { kind: 'hazard'; id: string }
  | { kind: 'checkpoint'; index: number }
  | { kind: 'spawn' }
  | { kind: 'respawn'; segmentIndex: number };

/** The schema's limits, by the field a gizmo handle writes. */
export const PLACEMENT_LIMITS = {
  propScale: { min: 0.1, max: 20 },
  hazardRadius: { min: 0.5, max: 80 },
  hazardLateral: { min: -40, max: 40 },
  checkpointRadius: { min: 3, max: 50 },
  rocksPerSegment: 30,
  checkpoints: 10,
} as const;

/** Rotation handle step (rad): 15°. */
export const ROTATION_STEP = Math.PI / 12;

/** What the gizmo may do to a placeable. */
export interface PlaceableCaps {
  move: boolean;
  rotate: boolean;
  scale: boolean;
}

/** A placeable as the viewport shows it. */
export interface Pose {
  ref: PlaceableRef;
  /** The segment whose frame it snaps to. */
  segmentIndex: number;
  position: Vec3;
  /** Yaw (rad); 0 when the kind cannot rotate. */
  rotationY: number;
  /** Uniform handle value in the thing's own unit: rock scale, hazard / checkpoint radius metres. 1 when it cannot scale. */
  scale: number;
  caps: PlaceableCaps;
  /** Short label the list and the gizmo's accessible name use (a key part, never English prose). */
  label: string;
}

/** What the gizmo hands back: any of the three, in world terms. */
export interface PoseInput {
  position?: Vec3;
  rotationY?: number;
  scale?: number;
}

const CAPS: Record<PlaceableKind, PlaceableCaps> = {
  prop: { move: true, rotate: true, scale: true },
  hazard: { move: true, rotate: false, scale: true },
  checkpoint: { move: true, rotate: false, scale: true },
  spawn: { move: true, rotate: true, scale: false },
  respawn: { move: true, rotate: false, scale: false },
};

export function sameRef(a: PlaceableRef | null, b: PlaceableRef | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'prop':
      return b.kind === 'prop' && a.segmentIndex === b.segmentIndex && a.index === b.index;
    case 'hazard':
      return b.kind === 'hazard' && a.id === b.id;
    case 'checkpoint':
      return b.kind === 'checkpoint' && a.index === b.index;
    case 'spawn':
      return true;
    case 'respawn':
      return b.kind === 'respawn' && a.segmentIndex === b.segmentIndex;
  }
}

export const round = (v: number, places: number): number => {
  const k = 10 ** places;
  return Math.round(v * k) / k;
};
const clampTo = (v: number, min: number, max: number): number => Math.max(min, Math.min(max, v));
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function rocksOf(seg: LevelSegment | undefined): DecorationPlacement[] | null {
  const rocks = seg?.decorations?.['rocks'];
  return Array.isArray(rocks) ? rocks : null;
}

export const segmentAt = (level: LevelData, index: number): LevelSegment | undefined =>
  level.segments.find((s) => s.index === index);

// ---------------------------------------------------------------------------
// Enumerate
// ---------------------------------------------------------------------------

/**
 * Every placeable of the level, in the order the panel lists them. `segmentIndex`
 * narrows to what belongs to that segment (checkpoints and the spawn are the
 * level's own and are listed with whichever segment they sit on).
 */
export function listPlaceables(level: LevelData, segmentIndex?: number): PlaceableRef[] {
  const out: PlaceableRef[] = [];
  for (const seg of level.segments) {
    if (segmentIndex !== undefined && seg.index !== segmentIndex) continue;
    rocksOf(seg)?.forEach((_, index) => out.push({ kind: 'prop', segmentIndex: seg.index, index }));
  }
  for (const h of level.hazards ?? []) {
    if (segmentIndex === undefined || h.segmentIndex === segmentIndex) out.push({ kind: 'hazard', id: h.id });
  }
  (level.spawns?.checkpoints ?? []).forEach((c, index) => {
    if (segmentIndex === undefined || c.segment === segmentIndex) out.push({ kind: 'checkpoint', index });
  });
  if (level.spawns?.start) {
    const first = level.segments[0]?.index;
    if (segmentIndex === undefined || segmentIndex === first) out.push({ kind: 'spawn' });
  }
  for (const seg of level.segments) {
    if (seg.safeZone?.respawnAt === undefined) continue;
    if (segmentIndex === undefined || seg.index === segmentIndex) out.push({ kind: 'respawn', segmentIndex: seg.index });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

/** World pose of a placeable; null when it is gone (undo, a deleted segment) or its segment cannot be framed. */
export function readPose(level: LevelData, ref: PlaceableRef): Pose | null {
  switch (ref.kind) {
    case 'prop': {
      const rock = rocksOf(segmentAt(level, ref.segmentIndex))?.[ref.index];
      const frame = segmentFrame(level, ref.segmentIndex);
      if (!rock || !frame) return null;
      const s = clamp01(0.5 + (finite(rock.localZ) ? rock.localZ : 0) / frame.pathLength);
      return {
        ref,
        segmentIndex: ref.segmentIndex,
        position: worldAt(frame, s, finite(rock.localX) ? rock.localX : 0),
        rotationY: rock.rotation ?? 0,
        scale: rock.scale ?? 1,
        caps: CAPS.prop,
        label: rock.rockType ?? 'boulder',
      };
    }
    case 'hazard': {
      const h = (level.hazards ?? []).find((x) => x.id === ref.id);
      const frame = h ? segmentFrame(level, h.segmentIndex) : null;
      if (!h || !frame) return null;
      return {
        ref,
        segmentIndex: h.segmentIndex,
        position: worldAt(frame, h.centerT ?? 0.5, h.lateralOffset ?? 0),
        rotationY: 0,
        scale: h.radius ?? HAZARD_DEFAULT_RADIUS,
        caps: CAPS.hazard,
        label: h.kind,
      };
    }
    case 'checkpoint': {
      const c = level.spawns?.checkpoints?.[ref.index];
      const frame = c ? segmentFrame(level, c.segment) : null;
      if (!c || !frame) return null;
      return {
        ref,
        segmentIndex: c.segment,
        position: [c.position[0] ?? 0, c.position[1] ?? 0, c.position[2] ?? 0],
        rotationY: 0,
        scale: c.radius ?? 5,
        caps: CAPS.checkpoint,
        label: String(ref.index + 1),
      };
    }
    case 'spawn': {
      const start = level.spawns?.start;
      const first = level.segments[0]?.index;
      if (!start || first === undefined) return null;
      const yawDeg = start.rotation?.[1] ?? 0;
      return {
        ref,
        segmentIndex: first,
        position: [start.position[0] ?? 0, start.position[1] ?? 0, start.position[2] ?? 0],
        rotationY: (yawDeg * Math.PI) / 180,
        scale: 1,
        caps: CAPS.spawn,
        label: 'start',
      };
    }
    case 'respawn': {
      const owner = segmentAt(level, ref.segmentIndex);
      const target = owner?.safeZone?.respawnAt;
      const frame = target !== undefined ? segmentFrame(level, target) : null;
      if (!frame || target === undefined) return null;
      return {
        ref,
        segmentIndex: target,
        position: worldAt(frame, 0, 0),
        rotationY: 0,
        scale: 1,
        caps: CAPS.respawn,
        label: String(target),
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Snap (the gizmo's live constraint) and write
// ---------------------------------------------------------------------------

/**
 * Where a dragged world position lands on its segment's tile: the row its Z
 * meets, the lateral its X implies (clamped to the canyon), Y from the tile.
 * Cheap enough to run every frame of a drag.
 */
export function snapPosition(level: LevelData, segmentIndex: number, position: Vec3, lift = 0): Vec3 {
  const frame = segmentFrame(level, segmentIndex);
  if (!frame) return position;
  const at = locateIn(frame, position[0], position[2]);
  return worldAt(frame, at.s, at.lateral, lift);
}

/**
 * A spot on a segment for a thing that is not stood on the ground (a checkpoint,
 * the start): X and Z are the caller's — the start may sit upstream of the
 * segment's first row, and must not be pulled onto it — and only the height is
 * the tile's at the row the point meets, plus `hover` (signed: a start authored
 * below the tile keeps its offset). X is held inside the canyon.
 */
function placeFree(frame: SegmentFrame, x: number, z: number, hover: number): Vec3 {
  const at = locateIn(frame, x, z);
  const p = frame.path.getPoint(at.s);
  const h = tileHeight(frame, at.s, at.lateral) ?? 0;
  const inside = Math.abs(x - p.x) <= lateralLimit(frame) ? x : p.x + at.lateral;
  return [inside, p.y + h + hover, z];
}

/**
 * The live constraint of a translate drag: where a dragged proxy sits this
 * frame. A checkpoint may cross onto the next segment, a respawn jumps from
 * segment start to segment start, everything else stays on its own segment's
 * tile. `lift` is the height above the tile the drag began at (`dragLift`).
 */
export function dragSnap(level: LevelData, pose: Pose, position: Vec3, lift: number): Vec3 {
  if (pose.ref.kind === 'respawn' || pose.ref.kind === 'checkpoint') {
    const home = locateInLevel(level, position[0], position[2]);
    if (!home) return position;
    return pose.ref.kind === 'respawn' ? worldAt(home.frame, 0, 0) : placeFree(home.frame, position[0], position[2], lift);
  }
  if (pose.ref.kind === 'spawn') {
    const frame = segmentFrame(level, pose.segmentIndex);
    return frame ? placeFree(frame, position[0], position[2], lift) : position;
  }
  return snapPosition(level, pose.segmentIndex, position, lift);
}

/** Height of a placeable above its tile now: what a drag keeps (0 for things the game stands on the ground). */
export function dragLift(level: LevelData, pose: Pose): number {
  if (pose.ref.kind !== 'checkpoint' && pose.ref.kind !== 'spawn') return 0;
  const frame = segmentFrame(level, pose.segmentIndex);
  return frame ? hoverOf(frame, pose.position) : 0;
}

/** The height a placeable hovers above the tile at its present place (checkpoints, the spawn). */
function hoverOf(frame: SegmentFrame, position: Vec3): number {
  const at = locateIn(frame, position[0], position[2]);
  const surface = frame.path.getPoint(at.s).y + (tileHeight(frame, at.s, at.lateral) ?? 0);
  return position[1] - surface;
}

/** Rotation snapped to the 15° step. */
export function snapRotation(radians: number): number {
  return Math.round(radians / ROTATION_STEP) * ROTATION_STEP;
}

/** The scale a handle may reach for this kind, per the schema. */
export function clampScale(kind: PlaceableKind, value: number): number {
  switch (kind) {
    case 'prop':
      return clampTo(value, PLACEMENT_LIMITS.propScale.min, PLACEMENT_LIMITS.propScale.max);
    case 'hazard':
      return clampTo(value, PLACEMENT_LIMITS.hazardRadius.min, PLACEMENT_LIMITS.hazardRadius.max);
    case 'checkpoint':
      return clampTo(value, PLACEMENT_LIMITS.checkpointRadius.min, PLACEMENT_LIMITS.checkpointRadius.max);
    default:
      return value;
  }
}

export function patchSegment(level: LevelData, index: number, patch: (seg: LevelSegment) => LevelSegment): LevelData {
  return { ...level, segments: level.segments.map((s) => (s.index === index ? patch(s) : s)) };
}

/**
 * Write a world pose into the level. Position snaps to the tile; rotation to
 * 15°; scale to the schema's limits. Returns `level` itself when the result is
 * the level it was given (no undo step for a drag that went nowhere).
 */
export function applyPose(level: LevelData, ref: PlaceableRef, input: PoseInput): LevelData {
  const pose = readPose(level, ref);
  if (!pose) return level;
  const frame = segmentFrame(level, pose.segmentIndex);
  if (!frame) return level;
  const moved = input.position && pose.caps.move ? locateIn(frame, input.position[0], input.position[2]) : null;

  switch (ref.kind) {
    case 'prop': {
      const rocks = rocksOf(segmentAt(level, ref.segmentIndex));
      const rock = rocks?.[ref.index];
      if (!rocks || !rock) return level;
      const next: DecorationPlacement = { ...rock };
      if (moved) {
        next.localX = round(moved.lateral, 2);
        next.localZ = round((moved.s - 0.5) * frame.pathLength, 2);
      }
      // A rotation the handle did not change is not snapped: an authored 0.5 rad stays 0.5 until it is turned.
      if (input.rotationY !== undefined && Math.abs(input.rotationY - pose.rotationY) > 1e-6) {
        next.rotation = round(snapRotation(input.rotationY), 4);
      }
      if (input.scale !== undefined) next.scale = round(clampScale('prop', input.scale), 2);
      if (JSON.stringify(next) === JSON.stringify(rock)) return level;
      return patchSegment(level, ref.segmentIndex, (seg) => ({
        ...seg,
        decorations: { ...seg.decorations, rocks: rocks.map((r, i) => (i === ref.index ? next : r)) },
      }));
    }
    case 'hazard': {
      const h = (level.hazards ?? []).find((x) => x.id === ref.id);
      if (!h) return level;
      const next = { ...h };
      if (moved) {
        next.centerT = round(moved.s, 3);
        next.lateralOffset = round(
          clampTo(moved.lateral, PLACEMENT_LIMITS.hazardLateral.min, PLACEMENT_LIMITS.hazardLateral.max),
          2,
        );
      }
      if (input.scale !== undefined) next.radius = round(clampScale('hazard', input.scale), 2);
      if (JSON.stringify(next) === JSON.stringify(h)) return level;
      return { ...level, hazards: (level.hazards ?? []).map((x) => (x === h ? next : x)) };
    }
    case 'checkpoint': {
      const list = level.spawns?.checkpoints ?? [];
      const c = list[ref.index];
      if (!c) return level;
      const next = { ...c };
      if (input.position && moved) {
        // A checkpoint may be dragged onto the next segment: it belongs to the one it lands on.
        const home = locateInLevel(level, input.position[0], input.position[2]);
        const target = home ?? { frame, s: moved.s, lateral: moved.lateral };
        const at = placeFree(target.frame, input.position[0], input.position[2], hoverOf(frame, pose.position));
        next.position = [round(at[0], 2), round(at[1], 2), round(at[2], 2)];
        if (target.frame.index >= 0) next.segment = target.frame.index;
      }
      if (input.scale !== undefined) next.radius = round(clampScale('checkpoint', input.scale), 2);
      if (JSON.stringify(next) === JSON.stringify(c)) return level;
      return {
        ...level,
        spawns: { ...level.spawns, checkpoints: list.map((x, i) => (i === ref.index ? next : x)) },
      };
    }
    case 'spawn': {
      const start = level.spawns?.start;
      if (!start) return level;
      const next = { ...start };
      if (input.position && moved) {
        const at = placeFree(frame, input.position[0], input.position[2], hoverOf(frame, pose.position));
        next.position = [round(at[0], 2), round(at[1], 2), round(at[2], 2)];
      }
      if (input.rotationY !== undefined && Math.abs(input.rotationY - pose.rotationY) > 1e-6) {
        const rot = [...(start.rotation ?? [0, 0, 0])];
        rot[1] = round((snapRotation(input.rotationY) * 180) / Math.PI, 2);
        next.rotation = rot;
      }
      if (JSON.stringify(next) === JSON.stringify(start)) return level;
      return { ...level, spawns: { ...level.spawns, start: next } };
    }
    case 'respawn': {
      if (!input.position || !pose.caps.move) return level;
      const home = locateInLevel(level, input.position[0], input.position[2]);
      if (!home) return level;
      const owner = segmentAt(level, ref.segmentIndex);
      if (!owner?.safeZone || owner.safeZone.respawnAt === home.frame.index) return level;
      const respawnAt = home.frame.index;
      return patchSegment(level, ref.segmentIndex, (seg) => ({
        ...seg,
        safeZone: { ...(seg.safeZone as NonNullable<LevelSegment['safeZone']>), respawnAt },
      }));
    }
  }
}

/** Metres from the segment's start along the path, and metres across it (+ = right): the numbers a readout speaks. */
export function localOf(level: LevelData, pose: Pose): { along: number; across: number } | null {
  const frame = segmentFrame(level, pose.segmentIndex);
  if (!frame) return null;
  const at = locateIn(frame, pose.position[0], pose.position[2]);
  return { along: at.s * frame.pathLength, across: at.lateral };
}
