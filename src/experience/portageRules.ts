/**
 * portageRules.ts — caches and portages as the player moves down the river (#682 B1): the run's
 * portage / cache state machine (systems/survival/portageCache.ts) told what segment was entered,
 * left or died in, and what that costs or pays. Registered with the run by the page and by a
 * headless run; what is reached by steering to it is waypointSimSystem.ts's.
 */
import { getMapSurvivalMetadata } from '../maps/survivalMetadata';
import type { Run } from '../sim/core/runScope';
import type { SegmentEnterDetail } from '../systems/events/GameEvents';
import { runGameStore } from '../systems/GameState';
import { dispatchPortageCacheEvent, getPortageCacheState, getRunSession } from '../systems/journey/runSession';
import { applyCacheLostPenalty, applyPortageFailPenalty, awardCacheRetrievalBonus } from '../systems/score/ScoreSystem';
import { countLostCaches, portageRouteStatus, requiresPortageForSegment } from '../systems/survival/portageCache';
import { followSegments } from './segmentEntry';

/** Whether the river is up on a segment with a portage line. */
function asksForPortage({ segmentIndex, segmentState }: Pick<SegmentEnterDetail, 'segmentIndex' | 'segmentState'>): boolean {
  const session = getRunSession();
  return requiresPortageForSegment((session && getMapSurvivalMetadata(session.mapId).portageRoutes) ?? [], segmentIndex, segmentState);
}

/** Listen on `run`; returns what stops it. */
export function listenForPortage(run: Run): () => void {
  const store = runGameStore(run).hook;
  return followSegments(run, {
    enter(entered) {
      if (!getRunSession()) return;
      const { segmentIndex } = entered;
      dispatchPortageCacheEvent({ type: 'ENTER_SEGMENT', segmentIndex, requiresPortage: asksForPortage(entered) });
      awardCacheRetrievalBonus(segmentIndex);
    },
    leave(left) {
      const { segmentIndex } = left;
      const after = dispatchPortageCacheEvent({ type: 'EXIT_SEGMENT', segmentIndex, survived: !store.getState().isWipeout });
      // A required portage fails by being skipped, not only by wiping out: running the flooded line
      // instead of walking around it is the choice the penalty is pricing.
      if (after && asksForPortage(left) && portageRouteStatus(after, segmentIndex) === 'failed') applyPortageFailPenalty();
    },
    wipeout(where) {
      const before = getPortageCacheState();
      if (!before) return;
      const segmentIndex = store.getState().currentSegmentIndex;
      const after = dispatchPortageCacheEvent({ type: 'WIPEOUT', segmentIndex });
      // Neither reaches the score today: ScoreSystem takes nothing from a player who is down, and
      // the respawn starts it from zero.
      if (after) applyCacheLostPenalty(countLostCaches(after) - countLostCaches(before));
      if (where && asksForPortage(where)) applyPortageFailPenalty();
    },
  });
}
