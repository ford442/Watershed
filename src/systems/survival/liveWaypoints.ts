/**
 * liveWaypoints.ts — a map's spatial caches and portage lines, in world space, on the segments the
 * treadmill has up (a waypoint on any other has no place yet). SurvivalMarkers draws them and
 * waypointSimSystem.ts tests the player against them, from the one resolution.
 */
import { getMapSurvivalMetadata } from '../../maps/survivalMetadata';
import type { MapRegistryId } from '../../maps/registry';
import { resolveSegmentAnchor, type SegmentFrame } from '../map/segmentFrames';
import {
  isSpatialWaypoint,
  resolveWaypointPositions,
  type CacheSlotDefinition,
  type PortageRouteDefinition,
  type WaypointAnchor,
} from './portageCache';

export interface LiveWaypoints {
  caches: CacheSlotDefinition[];
  routes: PortageRouteDefinition[];
}

export function resolveLiveWaypoints(mapId: MapRegistryId, frames: ReadonlyArray<SegmentFrame>): LiveWaypoints {
  const { cacheSlots = [], portageRoutes = [] } = getMapSurvivalMetadata(mapId);
  const place = (segmentIndex: number, anchor: WaypointAnchor): [number, number, number] | null => {
    const frame = frames.find((f) => f.index === segmentIndex);
    return frame ? resolveSegmentAnchor(frame, anchor) : null;
  };
  return {
    caches: resolveWaypointPositions(cacheSlots.filter(isSpatialWaypoint), place),
    routes: resolveWaypointPositions(portageRoutes.filter(isSpatialWaypoint), place),
  };
}
