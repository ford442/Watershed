/**
 * Import this for its effect where the levels must be there at once: Node entries (the headless
 * harness, tests) and the River Workshop. The page's entry chunk must not (levelStore.ts).
 */
import { BUNDLED_LEVELS } from './levels';
import { provideLevels } from './levelStore';

provideLevels(BUNDLED_LEVELS);
