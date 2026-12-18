/**
 * placementEdits.ts — the gizmo's keyboard nudges and the add / remove edits,
 * split from placeables.ts (the module-size cap): each is a pure function of a
 * pose or a level, like `applyPose`.
 */

import type { DecorationPlacement, LevelData } from '../../systems/map/MapSystem.types';
import {
  PLACEMENT_LIMITS,
  ROTATION_STEP,
  patchSegment,
  rocksOf,
  round,
  segmentAt,
  type PlaceableRef,
  type Pose,
  type PoseInput,
} from './placeables';
import { segmentFrame, worldAt } from './segmentFrame';
import { localOf } from './placeables';

/** A checkpoint is added hovering this far above the tile. */
const DEFAULT_HOVER = 1;

// ---------------------------------------------------------------------------
// Keyboard nudges (parity with the gizmo)
// ---------------------------------------------------------------------------

export type NudgeMode = 'translate' | 'rotate' | 'scale';

export interface Nudge {
  /** −1 / +1: left / right (translate: lateral; rotate: yaw; scale: shrink / grow). */
  x: -1 | 0 | 1;
  /** −1 / +1: downstream / upstream along the path (translate only; Up arrow = +1). */
  z: -1 | 0 | 1;
  coarse: boolean;
}

/** Metres per arrow press, fine and coarse. */
export const NUDGE_METRES = { fine: 0.5, coarse: 5 } as const;

/**
 * One arrow press as a pose input. Translate moves along the path (Up = upstream)
 * and across it (Right = +X, the right bank looking downstream), in the segment's
 * own terms so a bend does not turn a straight nudge into a drift; rotate steps
 * the 15° notch (Shift: 90°); scale steps 10 % (Shift: 50 %).
 */
export function nudgeInput(level: LevelData, pose: Pose, mode: NudgeMode, nudge: Nudge): PoseInput | null {
  if (mode === 'translate') {
    if (!pose.caps.move) return null;
    const step = nudge.coarse ? NUDGE_METRES.coarse : NUDGE_METRES.fine;
    const frame = segmentFrame(level, pose.segmentIndex);
    const here = localOf(level, pose);
    if (!frame || !here) return null;
    // `along` counts downstream from the segment start, so upstream (Up) is less of it.
    const raw = here.along - nudge.z * step;
    const along = Math.max(0, Math.min(frame.pathLength, raw));
    const from = worldAt(frame, here.along / frame.pathLength, here.across);
    const to = worldAt(frame, along / frame.pathLength, here.across + nudge.x * step);
    const free = pose.ref.kind === 'spawn' || pose.ref.kind === 'checkpoint';
    // Past either end of the segment a start or a checkpoint keeps going on world axes (the river runs toward −Z, so Up is +Z).
    const outside = free && raw !== along;
    const dx = outside ? nudge.x * step : to[0] - from[0];
    const dz = outside ? nudge.z * step : to[2] - from[2];
    return { position: [pose.position[0] + dx, pose.position[1], pose.position[2] + dz] };
  }
  if (mode === 'rotate') {
    if (!pose.caps.rotate) return null;
    const step = nudge.coarse ? Math.PI / 2 : ROTATION_STEP;
    return { rotationY: pose.rotationY + nudge.x * step };
  }
  if (!pose.caps.scale) return null;
  const k = nudge.coarse ? 0.5 : 0.1;
  return { scale: pose.scale * (1 + nudge.x * k) };
}

// ---------------------------------------------------------------------------
// Add / delete
// ---------------------------------------------------------------------------

/** Why an add cannot happen (a key for the panel to word), or null when it can. */
export function cannotAdd(level: LevelData, kind: 'prop' | 'checkpoint', segmentIndex: number): 'numericRocks' | 'rocksFull' | 'checkpointsFull' | null {
  if (kind === 'checkpoint') {
    return (level.spawns?.checkpoints?.length ?? 0) >= PLACEMENT_LIMITS.checkpoints ? 'checkpointsFull' : null;
  }
  const rocks = segmentAt(level, segmentIndex)?.decorations?.['rocks'];
  // A rock *count* is the procedural pass; an array replaces it, so a prop is only added over an authored list or none.
  if (typeof rocks === 'number' && rocks > 0) return 'numericRocks';
  if (Array.isArray(rocks) && rocks.length >= PLACEMENT_LIMITS.rocksPerSegment) return 'rocksFull';
  return null;
}

/** A new prop at the middle of the segment, on the centreline. Returns the level and the new ref. */
export function addProp(level: LevelData, segmentIndex: number): { level: LevelData; ref: PlaceableRef } | null {
  if (cannotAdd(level, 'prop', segmentIndex)) return null;
  const seg = segmentAt(level, segmentIndex);
  if (!seg) return null;
  const existing = rocksOf(seg) ?? [];
  const next: DecorationPlacement = { localX: 0, localZ: 0, scale: 1, rotation: 0, rockType: 'boulder' };
  return {
    level: patchSegment(level, segmentIndex, (s) => ({ ...s, decorations: { ...s.decorations, rocks: [...existing, next] } })),
    ref: { kind: 'prop', segmentIndex, index: existing.length },
  };
}

/** A new checkpoint at the middle of the segment, on the centreline, hovering the default height. */
export function addCheckpoint(level: LevelData, segmentIndex: number): { level: LevelData; ref: PlaceableRef } | null {
  if (cannotAdd(level, 'checkpoint', segmentIndex)) return null;
  const frame = segmentFrame(level, segmentIndex);
  if (!frame) return null;
  const at = worldAt(frame, 0.5, 0, DEFAULT_HOVER);
  const list = level.spawns?.checkpoints ?? [];
  const checkpoint = { segment: segmentIndex, position: [round(at[0], 2), round(at[1], 2), round(at[2], 2)], radius: 5 };
  return {
    level: { ...level, spawns: { ...level.spawns, checkpoints: [...list, checkpoint] } },
    ref: { kind: 'checkpoint', index: list.length },
  };
}

/** Remove a placeable. The spawn cannot be removed (schema: `start` is required); a respawn is cleared. */
export function removePlaceable(level: LevelData, ref: PlaceableRef): LevelData {
  switch (ref.kind) {
    case 'prop': {
      const rocks = rocksOf(segmentAt(level, ref.segmentIndex));
      if (!rocks?.[ref.index]) return level;
      const left = rocks.filter((_, i) => i !== ref.index);
      return patchSegment(level, ref.segmentIndex, (seg) => {
        const decorations = { ...seg.decorations };
        if (left.length > 0) decorations['rocks'] = left;
        else delete decorations['rocks'];
        return { ...seg, decorations };
      });
    }
    case 'hazard': {
      const left = (level.hazards ?? []).filter((h) => h.id !== ref.id);
      if (left.length === (level.hazards ?? []).length) return level;
      const out = { ...level };
      if (left.length > 0) out.hazards = left;
      else delete out.hazards;
      return out;
    }
    case 'checkpoint': {
      const list = level.spawns?.checkpoints ?? [];
      if (!list[ref.index]) return level;
      const left = list.filter((_, i) => i !== ref.index);
      const spawns = { ...level.spawns };
      if (left.length > 0) spawns.checkpoints = left;
      else delete spawns.checkpoints;
      return { ...level, spawns };
    }
    case 'respawn':
      return patchSegment(level, ref.segmentIndex, (seg) => {
        if (!seg.safeZone || seg.safeZone.respawnAt === undefined) return seg;
        const safeZone = { ...seg.safeZone };
        delete safeZone.respawnAt;
        return { ...seg, safeZone };
      });
    case 'spawn':
      return level;
  }
}
