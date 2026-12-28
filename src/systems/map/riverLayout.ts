/**
 * riverLayout.ts — where an authored river's segments are (#668 D).
 *
 * The treadmill never reads `world.track.waypoints`: it lays each segment out from the one before
 * it, by meander and drop (`buildProceduralSegment`). This is that, for a whole level at once, with
 * the treadmill's own rules: the page's seed, the same run-in, and tangent continuity on the appends
 * only, not on the first pool (`ChunkManager.initializePool`). The River Workshop draws from it and
 * the share card measures it, so a river is the same river in the editor and in play.
 */
import type * as THREE from 'three';
import { GENERATION } from '../../constants/game';
import { parseUrlSeed } from '../../utils/runContext';
import { DEFAULT_MAP_CONFIG, ProceduralMapManager, buildProceduralSegment } from './MapSystem';
import type { BaseMapChunk, LevelData, SegmentRange } from './MapSystem.types';

export type LaidSegment = Pick<BaseMapChunk, 'pathPoints' | 'length' | 'biome'> & {
  index: number;
  curve: THREE.CatmullRomCurve3;
};

export interface RiverLayoutOptions {
  /** What a gap between authored segments falls back to (a player river's is its backing map's). */
  fallbackProgression?: SegmentRange[];
  baseSeed?: number;
}

/** Segments `from`..`to` in treadmill order, the first one on the run-in. */
function chain(manager: ProceduralMapManager, from: number, to: number, baseSeed: number): LaidSegment[] {
  const out: LaidSegment[] = [];
  let previous: THREE.Vector3[] | null = null;
  for (let index = from; index <= to; index += 1) {
    const { chunk } = buildProceduralSegment(index, previous, manager, {
      baseSeed,
      ensureContinuity: previous !== null && index - from >= GENERATION.MAX_ACTIVE_SEGMENTS,
    });
    previous = chunk.pathPoints;
    out.push({ index, pathPoints: chunk.pathPoints, curve: chunk.curve!, length: chunk.length, biome: chunk.biome });
  }
  return out;
}

/**
 * Every segment of the level from its first index to its last, by index. A player river starts at
 * segment 0. A copied campaign map may carry a pre-roll at negative indices, which a player river
 * never builds: it is laid out as its own chain and moved upstream to end where segment 0 begins.
 */
export function layoutRiver(level: LevelData, options: RiverLayoutOptions = {}): Map<number, LaidSegment> {
  const indices = level.segments.map((s) => s.index);
  const out = new Map<number, LaidSegment>();
  if (indices.length === 0) return out;
  // The page's seed, not the run's (`getProceduralBaseSeed`): drawing a river reads no run state.
  const baseSeed = options.baseSeed ?? parseUrlSeed() ?? DEFAULT_MAP_CONFIG.seed;
  const manager = new ProceduralMapManager(level, options.fallbackProgression ?? [], {}, null);
  const first = Math.min(...indices);
  const played = chain(manager, 0, Math.max(0, ...indices), baseSeed);
  for (const segment of played) out.set(segment.index, segment);
  if (first < 0) {
    const preRoll = chain(manager, first, -1, baseSeed);
    const end = preRoll[preRoll.length - 1]!.pathPoints.at(-1)!;
    const shift = played[0]!.pathPoints[0]!.clone().sub(end);
    for (const segment of preRoll) {
      const pathPoints = segment.pathPoints.map((p) => p.clone().add(shift));
      const curve = segment.curve.clone() as THREE.CatmullRomCurve3;
      curve.points = pathPoints;
      curve.updateArcLengths();
      out.set(segment.index, { ...segment, pathPoints, curve });
    }
  }
  return out;
}
