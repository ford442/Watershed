/**
 * SurvivalMarkers — world markers for spatial caches and portage routes.
 *
 * This is the piece that shows the player what the portage/cache state machine
 * offers: one marker per authored waypoint on the active map. Reaching one is the
 * sim's (experience/waypointSimSystem.ts), from the same positions:
 *
 *   - **Cache slot, unplaced** → entering the radius stashes the cache (score slot
 *     spent now, insurance banked for later).
 *   - **Cache slot, placed** → entering the radius retrieves it: score bonus plus
 *     the wetness/warmth relief in `applyCacheRecovery()`.
 *   - **Portage route** → only shown while the segment's forecast state actually
 *     demands it. Reaching it completes the route; leaving the segment without it
 *     is a `PORTAGE FAILED` penalty (`experience/portageRules.ts`).
 *
 * Interaction is proximity-only by design — no interact key. The player is moving
 * at speed down a river; a prompt they must read and press is the wrong verb, and
 * "steer through the marker" is the same verb the rest of the game uses.
 *
 * Markers are cheap (one instanced-free mesh each, a handful per map) and only
 * exist while a run session has authored waypoints.
 */

import { useMemo, useSyncExternalStore } from 'react';
import * as THREE from 'three';
import { DEFAULT_WAYPOINT_RADIUS, portageRouteStatus } from '../../systems/survival/portageCache';
import { resolveLiveWaypoints } from '../../systems/survival/liveWaypoints';
import { getPortageCacheState, getRunSession } from '../../systems/journey/runSession';
import { gameEvents } from '../../systems/events/GameEvents';
import { useGameStore } from '../../systems/GameState';
import { getSegmentFrames, subscribeSegmentFrames } from '../../systems/map/segmentFrames';

const subscribePortageCache = (changed: () => void) => gameEvents.on('portage-cache', changed);

const CACHE_COLOR_UNPLACED = '#f5c542';
const CACHE_COLOR_PLACED = '#6dde7a';
const PORTAGE_COLOR = '#9fd6ff';

interface MarkerVisual {
  key: string;
  position: [number, number, number];
  radius: number;
  color: string;
  label: string;
}

export function SurvivalMarkers() {
  // A new run has a new session: re-read on a segment change.
  useGameStore((s) => s.currentSegmentIndex);
  const mapId = getRunSession()?.mapId;
  // Anchored waypoints follow the live segment geometry; each publish of the frames is a new
  // array, and each change of the run's portage / cache state a new object, so both are snapshots.
  const frames = useSyncExternalStore(subscribeSegmentFrames, getSegmentFrames, getSegmentFrames);
  const portageState = useSyncExternalStore(subscribePortageCache, getPortageCacheState, getPortageCacheState);

  const waypoints = useMemo(() => (mapId ? resolveLiveWaypoints(mapId, frames) : null), [mapId, frames]);

  const markers = useMemo<MarkerVisual[]>(() => {
    const visuals: MarkerVisual[] = [];

    if (!waypoints) return visuals;

    for (const slot of waypoints.caches) {
      const status = portageState?.cacheSlots.find((entry) => entry.id === slot.id)?.status ?? 'unplaced';
      // Retrieved and lost caches leave nothing behind to walk to.
      if (status !== 'unplaced' && status !== 'placed') continue;
      visuals.push({
        key: `cache-${slot.id}`,
        position: slot.position!,
        radius: slot.radius ?? DEFAULT_WAYPOINT_RADIUS,
        color: status === 'placed' ? CACHE_COLOR_PLACED : CACHE_COLOR_UNPLACED,
        label: slot.label,
      });
    }

    for (const route of waypoints.routes) {
      const status = portageRouteStatus(portageState ?? { cacheSlots: [], portageRoutes: [] }, route.segmentIndex);
      // Only draw a portage line the player currently owes — an idle route would
      // read as "go this way" on a segment that is perfectly runnable.
      if (status !== 'required' && status !== 'in_progress') continue;
      visuals.push({
        key: `portage-${route.segmentIndex}`,
        position: route.position!,
        radius: route.radius ?? DEFAULT_WAYPOINT_RADIUS,
        color: PORTAGE_COLOR,
        label: route.label,
      });
    }

    return visuals;
  }, [waypoints, portageState]);

  if (markers.length === 0) return null;

  return (
    <group name="survival-markers">
      {markers.map((marker) => (
        <group key={marker.key} position={marker.position}>
          {/* Ground ring — reads as "stand here" from above and at speed. */}
          <mesh rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[marker.radius * 0.75, marker.radius, 24]} />
            <meshBasicMaterial
              color={marker.color}
              transparent
              opacity={0.35}
              side={THREE.DoubleSide}
              depthWrite={false}
            />
          </mesh>
          {/* Beacon — visible over the canyon lip before the ring is in view. */}
          <mesh position={[0, 3, 0]}>
            <cylinderGeometry args={[0.25, 0.25, 6, 8]} />
            <meshBasicMaterial color={marker.color} transparent opacity={0.5} depthWrite={false} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

export default SurvivalMarkers;
