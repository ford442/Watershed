/**
 * Public shapes of the ChunkManager treadmill (slots, callbacks, options, stats).
 * Split from ChunkManager.ts; types only.
 */
import type { BiomeId } from '../../configs/biomes';
import type { MapManager } from './MapSystem';
import type { NormalizedSegment } from '../reach/ReachNormalizer';
import type { SegmentData } from './chunkForecastApply';

export interface RenderedSlot {
  slotIndex: number;
  active: boolean;
  segment: SegmentData | null;
}

export interface ChunkManagerCallbacks {
  onPoolChange?: () => void;
  onBiomeChange?: (biome: BiomeId, segmentIndex: number) => void;
  /**
   * The player (camera) has reached this segment — fired once per index, in
   * order, when the camera's z crosses into the segment's span.
   */
  onSegmentEnter?: (segmentIndex: number) => void;
  /**
   * A segment was appended to the treadmill, ~GENERATION_THRESHOLD ahead of
   * the camera. Only for work that must happen before the player arrives
   * (seamless map handoff); gameplay reacts to `onSegmentEnter`.
   */
  onSegmentGenerated?: (segmentIndex: number) => void;
}

export interface ChunkManagerOptions {
  mapManager: MapManager;
  reachSegments?: NormalizedSegment[] | null;
  forecastByIndex?: Map<number, string>;
  callbacks?: ChunkManagerCallbacks;
  /**
   * Segment index to begin pool initialisation from.
   * Defaults to 0 (summer meander start). Set to GLACIER_START_INDEX (-5)
   * to chain the glacier prelude before the meander.
   */
  startIndex?: number;
  /** Base procedural seed (`?seed=` override or default map seed). */
  proceduralBaseSeed?: number;
}

export interface ChunkManagerStats {
  active: number;
  total: number;
  nextId: number;
  spawnPointsTracked: number;
}
