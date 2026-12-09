import type { ChunkManager, SegmentData } from '../systems/map/ChunkManager';

export interface RenderSlot {
  slotIndex: number;
  active: boolean;
  segment: SegmentData | null;
}

/**
 * What the treadmill renders, read from the ChunkManager when its pool changes.
 * Held as state (not a version counter the memos ignore), so React re-renders
 * exactly when there is a new snapshot and every reader depends on the value
 * it reads.
 */
export interface PoolSnapshot {
  renderedSlots: RenderSlot[];
  activeSegments: SegmentData[];
}

export const EMPTY_POOL: PoolSnapshot = { renderedSlots: [], activeSegments: [] };

export function snapshotPool(manager: ChunkManager | null): PoolSnapshot {
  if (!manager?.isInitialized()) return EMPTY_POOL;
  return {
    renderedSlots: manager.getRenderedSlots().map((slot) =>
      cloneForRender(slot.segment, slot.slotIndex, slot.active),
    ),
    activeSegments: manager.getActiveSegments(),
  };
}

function cloneForRender(segment: SegmentData | null, slotIndex: number, active: boolean): RenderSlot {
  if (!segment) {
    return {
      slotIndex,
      active: false,
      segment: null,
    };
  }

  return {
    slotIndex,
    active,
    segment,
  };
}
