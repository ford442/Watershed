/**
 * vehicle.ts — which vehicle a headless run drives (#577 B.1).
 *
 * A map that allows one vehicle runs it (the delta is a raft finale: `allowedVehicles: ['raft']`);
 * every other map runs the runner unless a spec names the raft. Kept apart from createHeadlessRun
 * so a baseline file name can be derived without loading Rapier.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import { getMapDefinition, type MapRegistryId } from '../../maps/registry';
import type { VehicleKind } from '../../vehicles/vehicleKind';


/** The vehicle a run of `mapId` takes when none is named: the map's only allowed vehicle, else the runner. */
export function defaultHeadlessVehicle(mapId: MapRegistryId): VehicleKind {
  const allowed = getMapDefinition(mapId).allowedVehicles;
  return allowed && allowed.length === 1 ? allowed[0]! : 'runner';
}

/** The vehicles the campaign's baselines cover on `mapId`: the runner and the kayak everywhere, and the raft where it is the map's own. */
export function campaignVehicles(mapId: MapRegistryId): VehicleKind[] {
  const def = getMapDefinition(mapId);
  const own = def.preferredVehicle;
  return own && own !== 'runner' ? ['runner', own, 'kayak'] : ['runner', 'kayak'];
}
