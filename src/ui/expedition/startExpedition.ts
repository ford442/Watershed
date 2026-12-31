/**
 * startExpedition.ts — the entry's side of starting an expedition (#684 B): `useGamePhase` starts
 * every run, and this one's river is drawn as it starts. The panel, HUD and results are lazy.
 */
import { resolveInitialVehicle } from '../../experience/hooks/useInnerExperience';
import { ACTIVE_MAP_ID, MAP_REGISTRY, resolveMapRegistryId, type MapRegistryId } from '../../maps/registry';
import { getExpeditionView } from '../../systems/expedition/expeditionRun';
import { expeditionRuntime } from '../../systems/expedition/expeditionSimSystem';
import type { ExpeditionLaunch } from '../../systems/expedition/channelPlan';
import { getLastMapId } from '../../systems/persistence/PersistenceSystem';
import { getActiveMapId, getProceduralBaseSeed, parseUrlSeed, setProceduralSeedOverride } from '../../utils/runContext';

/** Whether the page's current run is (or was) an expedition: the next run must not start on it. */
export const isExpeditionRun = (): boolean => getExpeditionView().seed !== null;

/** Draw the river of `seed` (default: the page's own, `?seed=`) for the run that is starting; returns its day. */
export function beginPageExpedition(seed: number = getProceduralBaseSeed()): ExpeditionLaunch {
  setProceduralSeedOverride(seed);
  return expeditionRuntime.get()!.beginExpedition(seed, resolveInitialVehicle('expedition'));
}

/**
 * The map the page opens on. A run writes `?map=` into the address, so a reload in the middle of an
 * expedition asks for one; without its seed that would be another river, so the menu opens on the
 * last map from the list instead.
 */
export function bootMap(): MapRegistryId {
  const asked = getActiveMapId();
  if (!MAP_REGISTRY[asked].openEnded || parseUrlSeed() !== null) return asked;
  const last = resolveMapRegistryId(getLastMapId());
  return last && !MAP_REGISTRY[last].menuHidden ? last : ACTIVE_MAP_ID;
}
