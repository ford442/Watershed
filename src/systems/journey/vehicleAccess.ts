/**
 * vehicleAccess.ts — the vehicles a player may pick for a map, with the Journey's
 * access unlocks: "Raft on every map" (#611 A) adds the raft where the map does
 * not offer it, and the kayak (#659) is on every map once unlocked. Access only:
 * a map's own default (`preferredVehicle`) never changes.
 */
import { allowedVehiclesForMap, type MapRegistryId } from '../../maps/registry';
import { hasUnlock } from './cosmeticsRuntime';
import { VEHICLE_KINDS, type VehicleKind } from '../../vehicles/vehicleKind';
import { VEHICLES } from '../../vehicles/registry';

export const RAFT_EVERYWHERE = 'access.raftEverywhere';

export function playerVehiclesForMap(mapId: MapRegistryId): ReadonlyArray<VehicleKind> {
  const allowed = allowedVehiclesForMap(mapId);
  const out = hasUnlock(RAFT_EVERYWHERE) && !allowed.includes('raft') ? [...allowed, 'raft' as const] : [...allowed];
  for (const kind of VEHICLE_KINDS) {
    const unlock = VEHICLES[kind].unlock;
    if (unlock && hasUnlock(unlock) && !out.includes(kind)) out.push(kind);
  }
  return out;
}
