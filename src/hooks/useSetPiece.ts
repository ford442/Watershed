import { useSyncExternalStore } from 'react';
import { getSetPiece, subscribeSegmentFrames } from '../systems/map/segmentFrames';
import type { SetPiece } from '../systems/map/setPiece';

/** Segment `index`'s set-piece, following the treadmill (#681). */
export function useSetPiece(index: number): Readonly<SetPiece> {
  return useSyncExternalStore(subscribeSegmentFrames, () => getSetPiece(index));
}
