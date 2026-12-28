/**
 * leagueStarts.ts — how a run that can be ranked is started (#660 C). A board takes one setup per
 * class, so the menu's hour and weather are not in it: Today's River as the day made it, a
 * player's river over the league's backing map in the default weather.
 */
import type { DailyRiver } from '../../systems/daily/dailyRiver';
import { DEFAULT_RUN_CONDITIONS } from '../../systems/journey/runSessionTypes';
import type { UserRiver } from '../../systems/map/userRiverSession';
import { LEAGUE_RIVER_BACKING_MAP } from '../../systems/runRecord/leagueContract';
import type { VehicleKind } from '../../vehicles/vehicleKind';
import type { StartRun } from '../useGamePhase';

/** `vehicle`: absent keeps the menu's pick for the map. */
export function raceDaily(onStart: StartRun, daily: DailyRiver, vehicle?: VehicleKind): void {
  onStart(daily.mapId, {
    launchHour: daily.launchHour,
    placedCacheIds: [],
    journeyMode: 'single',
    conditions: daily.conditions,
    ...(vehicle && { vehicle }),
    league: true,
  });
}

/** `vehicle`: null lets the river decide. */
export function raceRiver(onStart: StartRun, userRiver: UserRiver, launchHour: number, vehicle: VehicleKind | null): void {
  onStart(LEAGUE_RIVER_BACKING_MAP, {
    launchHour,
    placedCacheIds: [],
    journeyMode: 'single',
    conditions: DEFAULT_RUN_CONDITIONS,
    vehicle,
    userRiver,
    league: true,
  });
}
