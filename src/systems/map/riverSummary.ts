/** riverSummary.ts — what a river is, before anyone runs it (#658 D): how long, and through which biomes. */
import type * as THREE from 'three';
import { BIOME_HUD_LABELS, type BiomeId } from '../../configs/biomes';
import { ProceduralMapManager, buildProceduralSegment } from './MapSystem';
import type { LevelData } from './MapSystem.types';

export interface RiverSummary {
  /** Along the centreline the treadmill lays out for it, metres. */
  lengthM: number;
  segments: number;
  /** In river order, each once; only biomes the game has a name for. */
  biomes: BiomeId[];
}

/** As played: the treadmill's own path for each authored segment (`routingReach` walks campaign maps the same way). */
export function summarizeRiver(level: LevelData): RiverSummary {
  const manager = new ProceduralMapManager(level, [], {}, null);
  let previous: THREE.Vector3[] | null = null;
  let lengthM = 0;
  const biomes = new Set<BiomeId>();
  for (const { index } of [...level.segments].sort((a, b) => a.index - b.index)) {
    const { chunk } = buildProceduralSegment(index, previous, manager, { ensureContinuity: previous !== null });
    previous = chunk.pathPoints;
    lengthM += chunk.length;
    if (BIOME_HUD_LABELS[chunk.biome] !== undefined) biomes.add(chunk.biome);
  }
  return { lengthM, segments: level.segments.length, biomes: [...biomes] };
}
