/**
 * experienceWorldHelpers.ts — the pure helpers behind useExperienceWorld
 * (forecast samples, authored biome fade, the initial map), split from the hook.
 */
import type { FlowForecastSample } from '../../components/FlowForecast';
import { DEFAULT_FORECAST_INPUTS } from '../constants';
import { buildForecastSamples } from '../../systems/map/flowForecast';
import type { LevelData } from '../../systems/map/MapSystem';
import { getActiveConditions } from '../../systems/journey/runSession';
import { getLastMapId } from '../../systems/persistence/PersistenceSystem';
import { ACTIVE_MAP_ID, type MapRegistryId } from '../../maps/registry';
import { parseUrlMapId, resolveMapId } from '../../maps/campaign';

/** The run's 24 h forecast: the day's melt inputs (the run's conditions) from the launch hour. */
export function buildDefaultForecastSamples(launchHour: number): FlowForecastSample[] {
  const { temperature, snowpackIndex } = getActiveConditions();
  return buildForecastSamples({
    ...DEFAULT_FORECAST_INPUTS,
    temperature,
    snowpackIndex,
    horizonHours: 24,
    startHour: launchHour,
  });
}

/**
 * The biome cross-fade a segment authors (`effects.transitionDuration`, ms) in
 * seconds, or undefined for the palette's own duration.
 */
export function authoredBiomeTransitionSeconds(levelData: LevelData, segmentIndex: number | undefined): number | undefined {
  if (segmentIndex === undefined) return undefined;
  const ms = levelData.segments.find((seg) => seg.index === segmentIndex)?.effects?.transitionDuration;
  return typeof ms === 'number' && ms >= 0 ? ms / 1000 : undefined;
}

export function forecastSamplesEqual(
  a: ReadonlyArray<FlowForecastSample>,
  b: ReadonlyArray<FlowForecastSample>,
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].hour !== b[i].hour || a[i].flowRate !== b[i].flowRate || a[i].state !== b[i].state) {
      return false;
    }
  }
  return true;
}

export function resolveInitialMapId(controlled?: MapRegistryId): MapRegistryId {
  return resolveMapId({
    selection: controlled ?? null,
    urlMap: parseUrlMapId(),
    lastPlayed: getLastMapId() ?? null,
    fallback: ACTIVE_MAP_ID,
  });
}
