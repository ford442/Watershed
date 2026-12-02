/**
 * runSession.ts — Per-run session state (launch hour, cache placements, survival).
 *
 * Not written to Zustand each frame; initialized at run start from persistence +
 * StartMenu choices, then read by forecast / scoring / physics systems.
 */

import { beginRunAssists, getLiveAssists } from '../settings/accessRuntime';
import { wallClockEpochMs } from '../../utils/wallClock';
import { ACTIVE_MAP_ID, getMapDefinition, type MapDefinition, type MapRegistryId } from '../../maps/registry';
import { getMapSurvivalMetadata } from '../../maps/survivalMetadata';
import { buildCampaignStack } from '../../maps/campaign';
import { buildLaunchForecast } from '../map/flowForecast';
import {
  applyForecastToCacheSlots,
  applyForecastToPortageRoutes,
} from '../map/forecastCachePlacement';
import {
  createPortageCacheRunState,
  placeCache,
  reducePortageCacheState,
  totalCacheRetrievalBonus,
  type PortageCacheEvent,
  type PortageCacheRunState,
  DEFAULT_MAX_CACHE_PLACEMENTS,
} from '../survival/portageCache';
import {
  getLaunchHour,
  getLaunchWeather,
  markMapCompleted,
  pruneDailyRecords,
  setLastMapId,
} from '../persistence/PersistenceSystem';
import type { RunWeather } from '../map/weatherInflow';
import { DEFAULT_FORECAST_INPUTS } from '../../constants/forecast';
import {
  constantWeatherScript,
  launchWeatherOf,
  weatherScriptFairnessKey,
  type WeatherScript,
} from '../weather/weatherScript';
import {
  getDirectorRiverWeather,
  resetWeatherDirector,
} from '../weather/weatherDirector';
import { getMapAtmosphere } from '../../maps/atmosphere';
import { getActiveUserRiver, userRiverMapDefinition, type UserRiver } from '../map/userRiverSession';
import { resetSkyClock, setSkyAtmosphere } from '../sky/skyClock';
import {
  applySurvivalShock,
  createSurvivalState,
  getLoadoutDefinition,
  getSurvivalModifiers,
  resolveLoadoutId,
  tickSurvivalState,
  type LoadoutId,
  type SurvivalModifiers,
  type SurvivalState,
  type SurvivalTickInput,
} from '../survival';
import { resetWetnessMuffle, setSfxWetnessMultiplier } from '../audio/wetnessMuffle';
import { getActiveGameplayProfile } from '../gameplay/activeGameplayProfile';
import { defineRunState } from '../../sim/core/runScope';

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

/** The run's session (#593 C.2): its snapshot, the caches it awarded, the raft's float. */
const runState = defineRunState('run-session', () => ({
  session: null as RunSessionSnapshot | null,
  awardedCacheSegments: new Set<number>(),
  nextRunId: 1,
  /** What the raft last said about its float (the raft's own state is out of SimCore's reach). */
  raftInWater: false,
}));

export function initRunSession(options: {
  mapId: MapRegistryId;
  launchHour?: number;
  /** Launch weather as a one-step script; ignored when `conditions` carries a script. */
  weather?: RunWeather;
  /** The day's conditions (Daily River, replay); missing fields take the defaults. */
  conditions?: Partial<RunConditions>;
  placedCacheIds?: string[];
  loadoutId?: LoadoutId | string;
  journeyMode?: JourneyMode;
}): RunSessionSnapshot {
  const rs = runState();
  // A new run starts dry — never inherit the last run's muffle.
  resetWetnessMuffle();

  const journeyMode = options.journeyMode ?? 'single';
  const mapStack =
    journeyMode === 'journey' ? buildCampaignStack(options.mapId) : [options.mapId];
  const startMapId = mapStack[0] ?? options.mapId;

  const survival = getMapSurvivalMetadata(startMapId);
  const launchHour = normalizeHour(options.launchHour ?? getLaunchHour());
  // Assists are sticky per run (#558 D.2): start from what is on now.
  beginRunAssists();
  const conditions: RunConditions = {
    weatherScript:
      options.conditions?.weatherScript ?? constantWeatherScript(options.weather ?? getLaunchWeather()),
    temperature: options.conditions?.temperature ?? DEFAULT_RUN_CONDITIONS.temperature,
    snowpackIndex: options.conditions?.snowpackIndex ?? DEFAULT_RUN_CONDITIONS.snowpackIndex,
  };
  if (options.conditions?.dailyKey) {
    conditions.dailyKey = options.conditions.dailyKey;
    // A week of days stays on the device; older days' records go.
    pruneDailyRecords(conditions.dailyKey);
  }
  const forecastState =
    buildLaunchForecast({
      temperature: conditions.temperature,
      snowpackIndex: conditions.snowpackIndex,
      damReleaseSchedule: [{ hour: 14, release: 0.35 }],
      startHour: launchHour,
      horizonHours: 1,
    })[0]?.state ?? 'Normal';
  const maxPlacements = survival.maxCachePlacements ?? DEFAULT_MAX_CACHE_PLACEMENTS;
  const loadoutId = resolveLoadoutId(options.loadoutId);

  let portageCache = createPortageCacheRunState({
    cacheSlots: applyForecastToCacheSlots(survival.cacheSlots, forecastState),
    portageRoutes: applyForecastToPortageRoutes(survival.portageRoutes, forecastState),
  });

  const placedCacheIds: string[] = [];
  for (const slotId of options.placedCacheIds ?? []) {
    if (portageCache.cacheSlots.some((slot) => slot.id === slotId && slot.status === 'unplaced')) {
      portageCache = placeCache(portageCache, slotId, maxPlacements);
      if (portageCache.cacheSlots.find((slot) => slot.id === slotId)?.status === 'placed') {
        placedCacheIds.push(slotId);
      }
    }
  }

  rs.session = {
    runId: rs.nextRunId++,
    mapId: startMapId,
    launchHour,
    weather: launchWeatherOf(conditions.weatherScript),
    conditions,
    placedCacheIds,
    loadoutId,
    portageCache,
    survival: createSurvivalState(),
    peakWetness: 0,
    uprightDistanceMeters: 0,
    journeyMode,
    mapStack,
    currentMapIndex: 0,
    cumulativeScore: 0,
    peakAirTime: 0,
    peakExposureStress: 0,
    lastCheckpoint: null,
  };
  rs.awardedCacheSegments = new Set();
  rs.raftInWater = false;
  resetWeatherDirector(conditions.weatherScript);
  // The sun starts at the launch hour over the start map and runs on sim time.
  resetSkyClock(launchHour, getMapAtmosphere(startMapId));
  return rs.session;
}

export function getRunSession(): RunSessionSnapshot | null {
  const rs = runState();
  return rs.session;
}

/**
 * The map this run is on: the session's, else the code default (no run yet, or
 * a unit test), or the player's river loaded over it (userRiverSession.ts).
 * Prefer this to the registry's static `getActiveMap()` anywhere
 * the answer depends on which map the player picked.
 */
export function getRunMap(): MapDefinition {
  return resolveRunMap(getRunMapId(), getActiveUserRiver());
}

/** The run's (backing) map id: the session's, else the code default. */
export function getRunMapId(): MapRegistryId {
  const rs = runState();
  return rs.session?.mapId ?? ACTIVE_MAP_ID;
}

/**
 * `getRunMap()` as a pure function of its two inputs, for a React memo that
 * holds both as values (the id from the session, the river from its store).
 */
export function resolveRunMap(mapId: MapRegistryId, river: UserRiver | null): MapDefinition {
  // A player's river, when one is loaded, is the run's map over its backing id.
  return river ? userRiverMapDefinition(river, mapId) : getMapDefinition(mapId);
}

export function isJourneyMode(): boolean {
  const rs = runState();
  return rs.session?.journeyMode === 'journey';
}

export function getActiveLaunchHour(): number {
  const rs = runState();
  return rs.session?.launchHour ?? getLaunchHour();
}

/**
 * The river's weather right now: the director's (it ramps through the run's
 * script), or the persisted launch weather before any run.
 */
export function getActiveWeather(): RunWeather {
  const rs = runState();
  return rs.session ? getDirectorRiverWeather() : getLaunchWeather();
}

/** The run's conditions, or the defaults with the persisted launch weather before any run. */
export function getActiveConditions(): RunConditions {
  const rs = runState();
  if (rs.session) return rs.session.conditions;
  return { ...DEFAULT_RUN_CONDITIONS, weatherScript: constantWeatherScript(getLaunchWeather()) };
}

export function getActiveLoadoutId(): LoadoutId {
  const rs = runState();
  return rs.session?.loadoutId ?? resolveLoadoutId(undefined);
}

export function getActiveSurvivalState(): SurvivalState | null {
  const rs = runState();
  return rs.session?.survival ?? null;
}

/** Reused by getActiveSurvivalModifiers: the runner reads it every step (#521 D). */
// run-state: cache — recomputed whenever any input in activeModifiersKey changes, so any run reads its own answer
const activeModifiers: SurvivalModifiers = {
  staminaDrainMultiplier: 1,
  staminaRegenMultiplier: 1,
  movementMultiplier: 1,
  exposureStress: 0,
  sfxWetnessMultiplier: 1,
  paddleCostMultiplier: 1,
  paddleRegenMultiplier: 1,
};

/** What `activeModifiers` was computed from (an object field, so the double is not boxed). */
/**
 * Non-lethal survival (#558 D.1): stamina, cold and wetness still show on the
 * HUD (exposureStress stays), but none of them costs the player anything —
 * every multiplier is clamped to its neutral side. In place, on the shared object.
 */
function clampNonLethal(mods: SurvivalModifiers): SurvivalModifiers {
  mods.staminaDrainMultiplier = Math.min(mods.staminaDrainMultiplier, 1);
  mods.staminaRegenMultiplier = Math.max(mods.staminaRegenMultiplier, 1);
  mods.movementMultiplier = Math.max(mods.movementMultiplier, 1);
  mods.paddleCostMultiplier = Math.min(mods.paddleCostMultiplier, 1);
  mods.paddleRegenMultiplier = Math.max(mods.paddleRegenMultiplier, 1);
  return mods;
}

// run-state: cache — the inputs activeModifiers was computed from
const activeModifiersKey: { survival: SurvivalState | null; ambientTemp: number; loadoutId: string; nonLethal: boolean } = {
  survival: null,
  ambientTemp: -1,
  loadoutId: '',
  nonLethal: false,
};

/**
 * The run's survival modifiers in the active gameplay profile's climate (the
 * segment under the player, #521 B); null with no run. One shared object,
 * recomputed on each call: read the fields, do not keep it.
 */
export function getActiveSurvivalModifiers(): SurvivalModifiers | null {
  const rs = runState();
  if (!rs.session) return null;
  const climate = getActiveGameplayProfile();
  const key = activeModifiersKey;
  // Recompute only when an input changed: the survival state is replaced on
  // every sim step, so this runs once a step however many readers ask.
  if (
    key.survival !== rs.session.survival ||
    key.ambientTemp !== climate.ambientTemp ||
    key.loadoutId !== rs.session.loadoutId ||
    key.nonLethal !== getLiveAssists().nonLethal
  ) {
    key.survival = rs.session.survival;
    key.ambientTemp = climate.ambientTemp;
    key.loadoutId = rs.session.loadoutId;
    key.nonLethal = getLiveAssists().nonLethal;
    getSurvivalModifiers(rs.session.survival, climate, getLoadoutDefinition(rs.session.loadoutId), activeModifiers);
    if (key.nonLethal) clampNonLethal(activeModifiers);
  }
  return activeModifiers;
}

/**
 * Integrate the run's survival by one sim step (wetness, core temperature, peak
 * exposure, the SFX muffle) and return the modifiers it now implies; null with
 * no run. Called once per fixed step by SimCore's `survival` system
 * (survivalSystem.ts) — nothing else may integrate it, or time runs twice.
 */
export function stepRunSurvival(input: Omit<SurvivalTickInput, 'launchHour'>): SurvivalModifiers | null {
  const rs = runState();
  if (!rs.session) return null;
  const loadout = getLoadoutDefinition(rs.session.loadoutId);
  const survival = tickSurvivalState(
    rs.session.survival,
    { ...input, launchHour: rs.session.launchHour },
    loadout,
  );
  rs.session = {
    ...rs.session,
    survival,
    peakWetness: Math.max(rs.session.peakWetness, survival.wetness),
  };
  const mods = getSurvivalModifiers(rs.session.survival, input.climate, loadout);
  if (getLiveAssists().nonLethal) clampNonLethal(mods);
  // Wetness SFX muffling (#301 leftover): the modifier has been derived here
  // all along; this is the one line that lets the mixer hear it.
  setSfxWetnessMultiplier(mods.sfxWetnessMultiplier);
  if (mods.exposureStress > rs.session.peakExposureStress) {
    rs.session = {
      ...rs.session,
      peakExposureStress: mods.exposureStress,
    };
  }
  return mods;
}

/**
 * A hazard reached the player (#522): soak and chill the run's survival state
 * once. Called from SimCore's `hazards` system, between survival steps, so the
 * next `stepRunSurvival` integrates from the shocked state. No-op with no run.
 */
export function shockRunSurvival(shock: { wetness?: number; chill?: number }): SurvivalState | null {
  const rs = runState();
  if (!rs.session) return null;
  const survival = applySurvivalShock(rs.session.survival, shock);
  rs.session = {
    ...rs.session,
    survival,
    peakWetness: Math.max(rs.session.peakWetness, survival.wetness),
  };
  return survival;
}


/** The raft's last-published `inWater` (see `publishRaftSurvival`). */
export function getPublishedRaftInWater(): boolean {
  const rs = runState();
  return rs.raftInWater;
}

/**
 * The raft's survival hook: publish whether the hull is actually floating (the
 * one survival input only the raft knows; the survival system reads it next
 * step) and get back the modifiers the last sim step left. The runner needs no
 * hook — its `inWater` is the sim's own height test — and reads
 * `getActiveSurvivalModifiers()` directly. Neither integrates: that is
 * `stepRunSurvival`, one SimCore step at a time.
 */
export function publishRaftSurvival(inWater: boolean): SurvivalModifiers | null {
  const rs = runState();
  rs.raftInWater = inWater;
  return getActiveSurvivalModifiers();
}

/** Accumulate upright raft distance for journey-results scoring. */
export function recordUprightDistance(meters: number): void {
  const rs = runState();
  if (!rs.session || !Number.isFinite(meters) || meters <= 0) return;
  rs.session = {
    ...rs.session,
    uprightDistanceMeters: rs.session.uprightDistanceMeters + meters,
  };
}

export interface JourneyResultsSummary {
  mapId: MapRegistryId;
  launchHour: number;
  peakWetness: number;
  uprightDistanceMeters: number;
  cachesRetrieved: number;
  cachesLost: number;
  cacheRetrievalBonus: number;
}

export function getJourneyResultsSummary(): JourneyResultsSummary | null {
  const rs = runState();
  if (!rs.session) return null;
  const retrieved = rs.session.portageCache.cacheSlots.filter((s) => s.status === 'retrieved').length;
  const lost = rs.session.portageCache.cacheSlots.filter((s) => s.status === 'lost').length;
  return {
    mapId: rs.session.mapId,
    launchHour: rs.session.launchHour,
    peakWetness: rs.session.peakWetness,
    uprightDistanceMeters: rs.session.uprightDistanceMeters,
    cachesRetrieved: retrieved,
    cachesLost: lost,
    cacheRetrievalBonus: totalCacheRetrievalBonus(rs.session.portageCache),
  };
}

/**
 * Dry gear + a hot drink. Retrieving a cache is the only mid-run way to undo
 * wetness, which is what makes placing one before a cold reach a real decision:
 * you trade a scoring bonus slot for insurance against the glacier leg.
 */
export const CACHE_WETNESS_RECOVERY = 0.45;
export const CACHE_WARMTH_RECOVERY = 0.25;

/**
 * Apply a retrieved cache's survival relief. Returns the new survival state, or
 * null when no run is active. Idempotence is the caller's job — retrieval is
 * gated by the state machine, which only flips a slot to 'retrieved' once.
 */
export function applyCacheRecovery(): SurvivalState | null {
  const rs = runState();
  if (!rs.session) return null;
  const survival = {
    wetness: Math.max(0, rs.session.survival.wetness - CACHE_WETNESS_RECOVERY),
    coreTemp: Math.min(1, rs.session.survival.coreTemp + CACHE_WARMTH_RECOVERY),
  };
  rs.session = { ...rs.session, survival };
  return survival;
}

/** Live portage/cache state — read by the world markers. */
export function getPortageCacheState(): PortageCacheRunState | null {
  const rs = runState();
  return rs.session?.portageCache ?? null;
}

export function dispatchPortageCacheEvent(event: PortageCacheEvent): PortageCacheRunState | null {
  const rs = runState();
  if (!rs.session) return null;
  rs.session = {
    ...rs.session,
    portageCache: reducePortageCacheState(rs.session.portageCache, event),
  };
  return rs.session.portageCache;
}

export function markCacheBonusAwarded(segmentIndex: number): boolean {
  const rs = runState();
  if (rs.awardedCacheSegments.has(segmentIndex)) return false;
  rs.awardedCacheSegments.add(segmentIndex);
  return true;
}

/**
 * Advance to the next campaign map without resetting survival wetness/exposure.
 * Remaps portage caches for the new map metadata; preserves loadout + launch hour.
 */
export function advanceRunSessionMap(
  nextMapId: MapRegistryId,
  options?: { score?: number; segmentIndex?: number; airTime?: number },
): RunSessionSnapshot | null {
  const rs = runState();
  if (!rs.session) return null;

  const previousSurvival = rs.session.survival;
  const survivalMeta = getMapSurvivalMetadata(nextMapId);
  const maxPlacements = survivalMeta.maxCachePlacements ?? DEFAULT_MAX_CACHE_PLACEMENTS;

  let portageCache = createPortageCacheRunState({
    cacheSlots: survivalMeta.cacheSlots,
    portageRoutes: survivalMeta.portageRoutes,
  });

  // Re-apply placements that still exist on the next map.
  const placedCacheIds: string[] = [];
  for (const slotId of rs.session.placedCacheIds) {
    if (portageCache.cacheSlots.some((slot) => slot.id === slotId && slot.status === 'unplaced')) {
      portageCache = placeCache(portageCache, slotId, maxPlacements);
      if (portageCache.cacheSlots.find((slot) => slot.id === slotId)?.status === 'placed') {
        placedCacheIds.push(slotId);
      }
    }
  }

  const stackIndex = rs.session.mapStack.indexOf(nextMapId);
  const currentMapIndex =
    stackIndex >= 0 ? stackIndex : Math.min(rs.session.currentMapIndex + 1, rs.session.mapStack.length - 1);

  const score = options?.score ?? rs.session.cumulativeScore;
  const segmentIndex = options?.segmentIndex ?? 0;
  const airTime = options?.airTime ?? rs.session.peakAirTime;

  markMapCompleted(rs.session.mapId);
  setLastMapId(nextMapId);
  // Same time of day, the next map's sky.
  setSkyAtmosphere(getMapAtmosphere(nextMapId));

  const checkpoint: JourneyCheckpoint = {
    mapId: nextMapId,
    segmentIndex,
    score,
    survival: { ...previousSurvival },
    savedAtMs: wallClockEpochMs(),
  };

  rs.session = {
    ...rs.session,
    mapId: nextMapId,
    placedCacheIds,
    portageCache,
    // Preserve wetness / coreTemp across the boundary (AC).
    survival: previousSurvival,
    currentMapIndex,
    cumulativeScore: score,
    peakAirTime: Math.max(rs.session.peakAirTime, airTime),
    lastCheckpoint: checkpoint,
  };
  rs.awardedCacheSegments = new Set();
  return rs.session;
}

/** Autosave checkpoint at a reach/map boundary without changing the active map. */
export function saveJourneyCheckpoint(options: {
  mapId?: MapRegistryId;
  segmentIndex: number;
  score: number;
}): JourneyCheckpoint | null {
  const rs = runState();
  if (!rs.session) return null;
  const checkpoint: JourneyCheckpoint = {
    mapId: options.mapId ?? rs.session.mapId,
    segmentIndex: options.segmentIndex,
    score: options.score,
    survival: { ...rs.session.survival },
    savedAtMs: wallClockEpochMs(),
  };
  rs.session = {
    ...rs.session,
    cumulativeScore: options.score,
    lastCheckpoint: checkpoint,
  };
  setLastMapId(checkpoint.mapId);
  return checkpoint;
}

function normalizeHour(hour: number): number {
  if (!Number.isFinite(hour)) return 0;
  const wrapped = Math.floor(hour) % 24;
  return wrapped < 0 ? wrapped + 24 : wrapped;
}
