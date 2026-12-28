/**
 * vehicleAccess.ts — the vehicles a player may pick for a map, with the Journey's
 * access unlock (#611 A): "Raft on every map" adds the raft where the map does
 * not offer it. Access only: a map's own default (`preferredVehicle`, what the
 * balance baselines run) never changes.
 */
import { allowedVehiclesForMap, type MapRegistryId } from '../../maps/registry';
import { hasUnlock } from './cosmeticsRuntime';
import type { VehicleKind } from '../../vehicles/vehicleKind';

export const RAFT_EVERYWHERE = 'access.raftEverywhere';

export function playerVehiclesForMap(mapId: MapRegistryId): ReadonlyArray<VehicleKind> {
  const allowed = allowedVehiclesForMap(mapId);
  return hasUnlock(RAFT_EVERYWHERE) && !allowed.includes('raft') ? [...allowed, 'raft'] : allowed;
}
