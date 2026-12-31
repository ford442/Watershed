/**
 * runSessionTypes.ts — the run session's shape: the snapshot, the day's conditions
 * and their fairness key, split from runSession.ts (which holds the run slot).
 */
import type { MapRegistryId } from '../../maps/registry';
import type { RunWeather } from '../map/weatherInflow';
import { DEFAULT_FORECAST_INPUTS } from '../../constants/forecast';
import { constantWeatherScript, weatherScriptFairnessKey, type WeatherScript } from '../weather/weatherScript';
import type { LoadoutId, SurvivalState } from '../survival';
import type { PortageCacheRunState } from '../survival/portageCache';

export type JourneyMode = 'single' | 'journey';

export interface JourneyCheckpoint {
  mapId: MapRegistryId;
  segmentIndex: number;
  score: number;
  survival: SurvivalState;
  savedAtMs: number;
}

/**
 * What the day brings to the river: the weather script and the forecast's
 * melt inputs. Fixed at launch; the launch picker's weather is a one-step
 * script and the inputs default to DEFAULT_FORECAST_INPUTS.
 */
export interface RunConditions {
  weatherScript: WeatherScript;
  /** Air temperature (°C) driving the forecast's melt. */
  temperature: number;
  /** 0..1 snowpack left to melt. */
  snowpackIndex: number;
  /** UTC date (`YYYY-MM-DD`) of the Daily River this run is; absent for a free run. */
  dailyKey?: string;
}

export const DEFAULT_RUN_CONDITIONS: Readonly<RunConditions> = Object.freeze({
  weatherScript: constantWeatherScript(),
  temperature: DEFAULT_FORECAST_INPUTS.temperature,
  snowpackIndex: DEFAULT_FORECAST_INPUTS.snowpackIndex,
});

/**
 * Ghost fairness key for a run's conditions: the weather script's key, plus
 * the melt inputs when they differ from the default day. The launch picker's
 * runs (one-step script, default melt) key exactly as their weather always did.
 */
export function runConditionsFairnessKey(conditions: RunConditions): string {
  const parts: string[] = [];
  const weather = weatherScriptFairnessKey(conditions.weatherScript);
  if (weather) parts.push(weather);
  if (
    conditions.temperature !== DEFAULT_RUN_CONDITIONS.temperature ||
    conditions.snowpackIndex !== DEFAULT_RUN_CONDITIONS.snowpackIndex
  ) {
    parts.push(`melt:${conditions.temperature.toFixed(1)}/${conditions.snowpackIndex.toFixed(2)}`);
  }
  // A day's river is that day's: its bed carries every earlier day's erosion.
  if (conditions.dailyKey) parts.push(`day:${conditions.dailyKey}`);
  return parts.join('|');
}

export interface RunSessionSnapshot {
  /**
   * One per `initRunSession`, stable for the run. The snapshot object itself is
   * replaced on every update (survival ticks each frame), so anything that must
   * rebuild once per run — the river router — keys on this, never on identity.
   */
  runId: number;
  mapId: MapRegistryId;
  launchHour: number;
  /** The weather in force at launch (step 0 of the script, #464). */
  weather: RunWeather;
  /** Weather script + forecast inputs for the run; WeatherDirector steps the script. */
  conditions: RunConditions;
  placedCacheIds: string[];
  loadoutId: LoadoutId;
  portageCache: PortageCacheRunState;
  survival: SurvivalState;
  /** Peak wetness observed during the run (0–1). */
  peakWetness: number;
  /** Meters traveled while raft was upright (tip danger not active). */
  uprightDistanceMeters: number;
  /** single = one map; journey = campaign chain with seamless handoffs. */
  journeyMode: JourneyMode;
  /** Ordered campaign stack when journeyMode === 'journey'. */
  mapStack: MapRegistryId[];
  currentMapIndex: number;
  /** Cumulative score across map boundaries (mirrors Zustand score in journey). */
  cumulativeScore: number;
  peakAirTime: number;
  peakExposureStress: number;
  /** Last autosave at a reach/map boundary. */
  lastCheckpoint: JourneyCheckpoint | null;
}

/** What the results screen says of a run. */
export interface JourneyResultsSummary {
  mapId: MapRegistryId;
  launchHour: number;
  peakWetness: number;
  uprightDistanceMeters: number;
  cachesRetrieved: number;
  cachesLost: number;
  cacheRetrievalBonus: number;
}
