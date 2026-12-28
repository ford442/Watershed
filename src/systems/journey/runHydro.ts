/**
 * runHydro.ts — the run's authored hydro events and the hour they are read at. Fixed for the run.
 */
import { parseHydroEvents, type HydroEvent } from '../water/hydroEvents';
import { getActiveLaunchHour, getRunMap } from './runSession';

export interface RunHydro {
  events: HydroEvent[];
  hour: number;
}

export function getRunHydro(): RunHydro {
  try {
    return { events: parseHydroEvents(getRunMap().levelData.hydroEvents), hour: getActiveLaunchHour() };
  } catch {
    return { events: [], hour: 0 };
  }
}
