/**
 * The run's live treadmill, for readers outside the React tree that mounts it:
 * the SimCore chunk-biome system, and everything that asks which set-piece a
 * segment is in.
 */
import type { ChunkManager } from './ChunkManager';
import { NO_SET_PIECE, type SetPiece } from './setPiece';
import { defineRunState } from '../../sim/core/runScope';

const liveChunk = defineRunState('live-chunk-manager', () => ({
  liveManager: null as ChunkManager | null,
}));

/** The initialized manager of the mounted treadmill, or null (menu, tests, between runs). */
export function getLiveChunkManager(): ChunkManager | null {
  const cm = liveChunk();
  return cm.liveManager;
}

export function setLiveChunkManager(manager: ChunkManager | null): void {
  const cm = liveChunk();
  cm.liveManager = manager;
}

/** The set-piece segment `index` of the live treadmill is in; none while no treadmill is up. */
export function liveSetPieceAt(index: number): SetPiece {
  return getLiveChunkManager()?.setPieceAt(index) ?? NO_SET_PIECE;
}
