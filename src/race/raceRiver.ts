/**
 * raceRiver.ts — the river a race is on, from the host's pick to the guest's page (#671).
 *
 * The host picks the start menu's map, Today's River or a river of its own; `termsFor` writes that
 * down. A map of the game is named by id and revision; a player's river sends its level along,
 * which the guest puts through the same validator as a stranger's file (`resolveTerms`).
 */
import { ACTIVE_MAP_ID, MAP_REGISTRY, isMapRegistryId, type MapDefinition, type MapRegistryId } from '../maps/registry';
import { mapRevisionHash } from '../experience/runRecordFile';
import type { DailyRiver } from '../systems/daily/dailyRiver';
import { DEFAULT_RUN_CONDITIONS, type RunConditions } from '../systems/journey/runSessionTypes';
import { parseRiverText } from '../systems/map/userRiverImport';
import { userRiverMapDefinition, type UserRiver } from '../systems/map/userRiverSession';
import { getLaunchHour, getLaunchWeather } from '../systems/persistence/PersistenceSystem';
import { LEAGUE_RIVER_BACKING_MAP } from '../systems/runRecord/leagueContract';
import { assistBits, type AssistSettings } from '../systems/settings/access';
import { constantWeatherScript } from '../systems/weather/weatherScript';
import { getProceduralBaseSeed } from '../utils/runContext';
import type { StartOptions } from '../ui/useGamePhase';
import type { VehicleKind } from '../vehicles/vehicleKind';
import { weatherHash, type RaceSide, type RaceTerms } from './raceContract';

export type RiverPick = { kind: 'map'; mapId: MapRegistryId } | { kind: 'daily'; daily: DailyRiver } | { kind: 'river'; river: UserRiver };

/** What a pick comes to, at the menu's hour and weather unless the day (or the river) has its own. */
export function termsFor(pick: RiverPick, assists: Readonly<AssistSettings>): { terms: RaceTerms; river: UserRiver | null } {
  const river = pick.kind === 'river' ? pick.river : null;
  const mapId = pick.kind === 'map' ? pick.mapId : pick.kind === 'daily' ? pick.daily.mapId : LEAGUE_RIVER_BACKING_MAP;
  const conditions: RunConditions =
    pick.kind === 'daily'
      ? pick.daily.conditions
      : { ...DEFAULT_RUN_CONDITIONS, ...(pick.kind === 'map' && { weatherScript: constantWeatherScript(getLaunchWeather()) }) };
  return {
    river,
    terms: {
      mapId,
      mapRevision: mapRevisionHash(mapOf(mapId, river)),
      river: river?.hash ?? null,
      seed: getProceduralBaseSeed(),
      launchHour: pick.kind === 'daily' ? pick.daily.launchHour : getLaunchHour(),
      conditions,
      weather: weatherHash(conditions),
      assists: assistBits(assists),
      gameSpeed: assists.gameSpeed,
    },
  };
}

/** A race has a finish: a room opened from a menu on an expedition (#684), which has none, starts on the default map. */
export const raceableMap = (mapId: MapRegistryId): MapRegistryId => (MAP_REGISTRY[mapId].openEnded ? ACTIVE_MAP_ID : mapId);

const mapOf = (mapId: MapRegistryId, river: UserRiver | null): MapDefinition =>
  river ? userRiverMapDefinition(river, mapId) : MAP_REGISTRY[mapId];

/** What this page has for the terms it was sent: the judge's side of them, and the river to play. */
export function resolveTerms(terms: RaceTerms, level: string | null, assists: Readonly<AssistSettings>): { side: RaceSide; river: UserRiver | null } {
  const river = level === null ? null : readRiver(level);
  const known = isMapRegistryId(terms.mapId) && raceableMap(terms.mapId) === terms.mapId;
  const map = known && (level === null || river) ? mapOf(terms.mapId as MapRegistryId, river) : null;
  return { river, side: { map, mapRevision: map && mapRevisionHash(map), river: river?.hash ?? null, assists } };
}

function readRiver(level: string): UserRiver | null {
  try {
    return parseRiverText(level, 'race-river');
  } catch {
    return null; // not a river this game would load from a file either
  }
}

/** How a run under these terms starts (`useGamePhase.handleStart`). The same for both but for the vehicle. */
export const startOptionsFor = (terms: RaceTerms, river: UserRiver | null, vehicle: VehicleKind): StartOptions => ({
  launchHour: terms.launchHour,
  placedCacheIds: [],
  journeyMode: 'single',
  conditions: terms.conditions,
  vehicle,
  ...(river && { userRiver: river }),
  race: { seed: terms.seed },
});
