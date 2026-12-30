/**
 * waypointSimSystem.ts — steering to a cache or a portage line, as a SimCore system (#682 B1).
 *
 * The player against the map's spatial waypoints at 10 Hz of sim time, after the step that moved
 * them. Reaching an empty cache stashes the kit, reaching it again on a later pass picks it up
 * (score, warmth and dry gear: systems/journey/runSession.ts), and standing on a portage line the
 * river asks for walks it. SurvivalMarkers draws the same waypoints.
 */
import type { SimSystem } from '../sim/core/SimCore';
import { applyCacheRecovery, dispatchPortageCacheEvent, getPortageCacheState, getRunSession } from '../systems/journey/runSession';
import { getSegmentFrames, type SegmentFrame } from '../systems/map/segmentFrames';
import type { MapRegistryId } from '../maps/registry';
import { awardCacheRetrievalBonus } from '../systems/score/ScoreSystem';
import { resolveLiveWaypoints, type LiveWaypoints } from '../systems/survival/liveWaypoints';
import { findCacheSlotAt, findPortageRouteAt, portageRouteStatus } from '../systems/survival/portageCache';
import type { PlayerBody } from './outOfBoundsSimSystem';

export const WAYPOINT_SIM_ORDER = 105;

const PROXIMITY_INTERVAL_SEC = 0.1;
const NONE: LiveWaypoints = { caches: [], routes: [] };

export function createWaypointSimSystem(getBody: () => PlayerBody | null): SimSystem {
  let elapsed = 0;
  let waypoints = NONE;
  /** What `waypoints` was resolved from: each publish of the frames is a new array. */
  let frames: ReadonlyArray<SegmentFrame> | null = null;
  let mapId: MapRegistryId | null = null;
  /**
   * The waypoints the player is inside. Interactions fire on entry: without the latch a cache was
   * stashed and picked up on consecutive ticks of one pass, not on a later one.
   */
  let insideCache: string | null = null;
  let insideRoute: number | null = null;

  const refresh = (): void => {
    const session = getRunSession();
    const live = getSegmentFrames();
    if (session?.mapId === mapId && live === frames) return;
    mapId = session?.mapId ?? null;
    frames = live;
    waypoints = mapId ? resolveLiveWaypoints(mapId, live) : NONE;
  };

  return {
    id: 'waypoints',
    order: WAYPOINT_SIM_ORDER,
    reset() {
      elapsed = 0;
      insideCache = null;
      insideRoute = null;
    },
    step(_ctx, dt) {
      refresh();
      if (waypoints.caches.length === 0 && waypoints.routes.length === 0) return;
      elapsed += dt;
      if (elapsed < PROXIMITY_INTERVAL_SEC) return;
      elapsed = 0;

      const position = getBody()?.translation();
      const run = getPortageCacheState();
      if (!position || !run) return;

      const cache = findCacheSlotAt(waypoints.caches, position);
      const route = findPortageRouteAt(waypoints.routes, position);
      const reachedCache = cache !== null && cache.id !== insideCache;
      const reachedRoute = route !== null && route.segmentIndex !== insideRoute;
      insideCache = cache?.id ?? null;
      insideRoute = route?.segmentIndex ?? null;

      if (cache && reachedCache) {
        const slot = run.cacheSlots.find((entry) => entry.id === cache.id);
        if (slot?.status === 'unplaced') {
          dispatchPortageCacheEvent({ type: 'PLACE_CACHE', slotId: cache.id });
        } else if (slot?.status === 'placed') {
          dispatchPortageCacheEvent({ type: 'RETRIEVE_CACHE', slotId: cache.id });
          awardCacheRetrievalBonus(slot.segmentIndex);
          applyCacheRecovery();
        }
      }

      if (route && reachedRoute) {
        const status = portageRouteStatus(run, route.segmentIndex);
        if (status === 'required' || status === 'in_progress') {
          dispatchPortageCacheEvent({ type: 'REACH_PORTAGE_WAYPOINT', segmentIndex: route.segmentIndex });
        }
      }
    },
  };
}
