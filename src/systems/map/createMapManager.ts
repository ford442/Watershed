/**
 * createMapManager.ts — the treadmill's source for a map: its level, its procedural tail and the
 * map after it. The page's TrackManager and a headless run make theirs here.
 */
import type { MapContinuation, MapDefinition } from '../../maps/registry';
import { ProceduralMapManager, type LevelData, type SegmentRange } from './MapSystem';

/** What a map says of its treadmill, besides the level itself. */
interface MapShape {
  openEnded?: MapDefinition['openEnded'] | undefined;
  launchDrop?: MapDefinition['launchDrop'] | undefined;
  continuation?: MapContinuation | undefined;
}

export function createMapManager(
  { openEnded = false, launchDrop = 0, continuation }: MapShape,
  level: LevelData,
  fallback: SegmentRange[],
): ProceduralMapManager {
  return new ProceduralMapManager(level, fallback, { openEnded, launchDrop }, continuation ?? null);
}
