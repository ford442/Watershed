import type { BiomeId } from '../../configs/biomes';
import type { PlainKey } from '../../i18n/i18n';

/** The names of the biomes a channel can run through (the HUD's own, `biome.*`). */
const KEYS: Partial<Record<BiomeId, PlainKey>> = {
  glacialMelt: 'biome.glacialMelt',
  glacier: 'biome.glacier',
  lumberFlume: 'biome.lumberFlume',
  canyonSummer: 'biome.canyonSummer',
  canyonAutumn: 'biome.canyonAutumn',
  slotCanyon: 'biome.slotCanyon',
  hydroDam: 'biome.hydroDam',
  delta: 'biome.delta',
};

export const biomeKey = (biome: BiomeId): PlainKey => KEYS[biome] ?? 'biome.canyonSummer';
