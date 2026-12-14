/**
 * checkpointTable.ts — Pure checkpoint graph for OOB / void-fall respawn.
 *
 * Authored per map in survivalMetadata; runtime picks the latest checkpoint
 * at or behind the player's current segment.
 */

export interface CheckpointDefinition {
  segment: number;
  label: string;
  position?: readonly [number, number, number];
  radius?: number;
}

export type CheckpointTable = ReadonlyArray<CheckpointDefinition>;

/**
 * Segments behind the one entered that a checkpoint may lie and still be a respawn: the treadmill
 * holds `GENERATION.MAX_ACTIVE_SEGMENTS` (7), a couple of them ahead, so one further back has been
 * recycled — no floor under its spawn point, and the respawn lands far above the live segment's
 * out-of-bounds envelope and dies again at once. A map's checkpoints also never apply to its
 * continuation: lumber's segment-11 checkpoint caught a wipeout 29 segments on, in the meander,
 * and every respawn after it was an instant death (#617 B; the in-map case was #610).
 */
export const RESPAWN_MAX_SEGMENTS_BEHIND = 4;

/**
 * Given a segment enter event, return the respawn segment index: the latest checkpoint at or
 * behind it, no more than `RESPAWN_MAX_SEGMENTS_BEHIND` back. Falls back to `enteredSegment`.
 */
export function resolveRespawnSegment(
  checkpoints: CheckpointTable,
  enteredSegment: number,
): number {
  if (!checkpoints.length) return enteredSegment;

  let best: number | null = null;
  for (const cp of checkpoints) {
    if (cp.segment <= enteredSegment) {
      if (best === null || cp.segment > best) {
        best = cp.segment;
      }
    }
  }
  if (best === null || enteredSegment - best > RESPAWN_MAX_SEGMENTS_BEHIND) return enteredSegment;
  return best;
}

/**
 * Returns the checkpoint that would be used for respawn at `enteredSegment`.
 */
export function activeCheckpoint(
  checkpoints: CheckpointTable,
  enteredSegment: number,
): CheckpointDefinition | null {
  if (!checkpoints.length) return null;

  let best: CheckpointDefinition | null = null;
  for (const cp of checkpoints) {
    if (cp.segment <= enteredSegment) {
      if (!best || cp.segment > best.segment) {
        best = cp;
      }
    }
  }
  return best;
}
