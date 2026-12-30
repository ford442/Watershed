import { useSyncExternalStore } from 'react';
import { liveSetPieceAt } from '../systems/map/liveChunkManager';
import { subscribeSegmentFrames } from '../systems/map/segmentFrames';
import type { SetPiece } from '../systems/map/setPiece';

/**
 * The set-piece of segment `segmentIndex`, re-read when the treadmill republishes
 * its frames (a map swap or a seamless hand-off changes what an index answers).
 */
export function useSetPiece(segmentIndex: number): SetPiece {
  return useSyncExternalStore(subscribeSegmentFrames, () => liveSetPieceAt(segmentIndex));
}
