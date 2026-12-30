/**
 * The bundled maps' level JSON: the data itself, one chunk (#680 D). Read it through
 * `levelStore.ts`; nothing on the page imports this module statically except the River Workshop.
 *
 * Schema-checked by `registry.contract.test.ts` (every entry, continuations included) rather than
 * at import: validating here put the precompiled level validator on the boot path (#485).
 * User-authored levels still go through `assertLevelData`.
 */
import type { LevelData } from '../systems/map/MapSystem.types';
import type { BundledLevels } from './levelStore';
import glacial from './glacial_source.json';
import lumber from './lumber_flume.json';
import meander from './meander_to_waterfall.json';
import hydro from './hydro_dam.json';
import delta from './delta_rapids.json';
import firstDescent from './first_descent.json';

const level = (raw: unknown): LevelData => raw as LevelData;

export const BUNDLED_LEVELS: BundledLevels = {
  glacial: level(glacial),
  lumber: level(lumber),
  meander: level(meander),
  hydro: level(hydro),
  delta: level(delta),
  first_descent: level(firstDescent),
};
