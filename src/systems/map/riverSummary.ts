/** riverSummary.ts — what a river is, before anyone runs it (#658 D): how long, and through which biomes. */
import { BIOME_HUD_LABELS, type BiomeId } from '../../configs/biomes';
import { layoutRiver } from './riverLayout';
import type { LevelData } from './MapSystem.types';

export interface RiverSummary {
  /** Along the centreline the treadmill lays out for it, metres. */
  lengthM: number;
  segments: number;
  /** In river order, each once; only biomes the game has a name for. */
  biomes: BiomeId[];
}

/** As played: the treadmill's own path for each authored segment (`riverLayout.ts`). */
export function summarizeRiver(level: LevelData): RiverSummary {
  const layout = layoutRiver(level);
  let lengthM = 0;
  const biomes = new Set<BiomeId>();
  for (const { index } of [...level.segments].sort((a, b) => a.index - b.index)) {
    const laid = layout.get(index)!;
    lengthM += laid.length;
    if (BIOME_HUD_LABELS[laid.biome] !== undefined) biomes.add(laid.biome);
  }
  return { lengthM, segments: level.segments.length, biomes: [...biomes] };
}
