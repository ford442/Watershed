/**
 * simSystems — which systems SimCore steps, in one place (#521 A).
 *
 * The composition root for the registry: `<SimCoreTick />` registers this list
 * on mount. SimCore itself (sim/core) knows no system; each system's module
 * knows only itself. Order bands are documented in sim/core/SimCore.ts.
 */
import type { DebugStageController } from '../debug/debugStages';
import type { SimSystem } from '../sim/core/SimCore';
import { createChunkBiomeSimSystem } from '../systems/map/chunkBiomeSystem';
import { createGameplayProfileSimSystem } from '../systems/gameplay/gameplaySimSystem';
import { createSurvivalSimSystem } from '../systems/journey/survivalSystem';
import { createWeatherSimSystem } from '../systems/weather/weatherSimSystem';
import { createSkySimSystem } from '../systems/sky/skySimSystem';
import { createHazardSimSystem } from '../systems/hazards/hazardSimSystem';
import { createLessonSimSystem } from '../systems/lessons/lessonSimSystem';
import { createExpeditionSimSystem } from '../systems/expedition/expeditionSimSystem';
import { createOutOfBoundsSimSystem, type PlayerBody } from './outOfBoundsSimSystem';
import { createScoreSimSystem } from './scoreSimSystem';
import { createWaypointSimSystem } from './waypointSimSystem';

/** What the systems ask of the debug stages: whether `stateManagement` runs, and where a failure goes. */
export type SimDebugStages = Pick<DebugStageController, 'isStageEnabled' | 'setStageFailure'>;

/** `getBody`: the vehicle being played, or null between mounts. */
export function createSimSystems(debug: SimDebugStages, getBody: () => PlayerBody | null): SimSystem[] {
  return [
    createWeatherSimSystem(),
    createSkySimSystem(),
    createChunkBiomeSimSystem(),
    createGameplayProfileSimSystem(),
    createSurvivalSimSystem(),
    createHazardSimSystem(),
    createLessonSimSystem(),
    createExpeditionSimSystem(),
    createScoreSimSystem(debug),
    createWaypointSimSystem(getBody),
    createOutOfBoundsSimSystem(debug, getBody),
  ];
}
