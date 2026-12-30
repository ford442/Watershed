/**
 * segmentEntry.ts — what a segment's own events do to the run (#682 B1).
 *
 * Bus listeners that live with the run, not with a component: the page's SimCoreTick and a
 * headless run (sim/headless/createHeadlessRun.ts) put the same ones on their own bus. The
 * treadmill says what happened (`segment-enter`, `segment-spawn`, `segment-spawns`); this
 * writes it into the run's store: which segment the player is in, where a wipeout stands them up
 * again (the map's last checkpoint at or behind them), how hard gravity pulls here.
 */
import { getMapSurvivalMetadata } from '../maps/survivalMetadata';
import type { Run } from '../sim/core/runScope';
import { runEvents, type SegmentEnterDetail } from '../systems/events/GameEvents';
import { runGameStore } from '../systems/GameState';
import { getRunSession } from '../systems/journey/runSession';
import { segmentGravity } from '../systems/map/setPiece';
import { resolveRespawnSegment } from '../systems/survival';

/** Listen on `run`'s bus; returns what stops it. */
export function listenForSegmentEntry(run: Run): () => void {
  const events = runEvents(run);
  const store = runGameStore(run).hook;
  const offs = [
    events.on('segment-enter', ({ segmentIndex, gravityMultiplier }) => {
      const session = getRunSession();
      const checkpoints = session ? getMapSurvivalMetadata(session.mapId).checkpoints : undefined;
      const game = store.getState();
      game.setCurrentSegmentIndex(segmentIndex);
      game.setRespawnSegmentIndex(resolveRespawnSegment(checkpoints ?? [], segmentIndex));
      game.setWaterfallGravityMultiplier(segmentGravity(gravityMultiplier));
    }),
    events.on('segment-spawn', ({ segmentIndex, spawnPoint }) => {
      store.getState().setSpawnPoint(segmentIndex, spawnPoint);
    }),
    events.on('segment-spawns', ({ points }) => {
      if (Object.keys(points).length > 0) store.getState().setSpawnPoints(points);
    }),
  ];
  return () => {
    for (const off of offs) off();
  };
}

/** What a run's rules hear about the segment the player is in. */
export interface SegmentVisitor {
  /** The player entered it (also when the treadmill says so again for the same one). */
  enter(entered: SegmentEnterDetail): void;
  /** They went on into another one; called before that one's `enter`. */
  leave(left: SegmentEnterDetail): void;
  /** They wiped out in it (null: nothing entered since the last wipeout). It is not left afterwards. */
  wipeout?(where: SegmentEnterDetail | null): void;
}

/** Tell `visitor` which segment the player is in, was in, or died in; returns what stops it. */
export function followSegments(run: Run, visitor: SegmentVisitor): () => void {
  const store = runGameStore(run).hook;
  let current: SegmentEnterDetail | null = null;
  const offs = [
    runEvents(run).on('segment-enter', (entered) => {
      if (current && current.segmentIndex !== entered.segmentIndex) visitor.leave(current);
      current = entered;
      visitor.enter(entered);
    }),
    runEvents(run).on('watershed-run-reset', () => {
      // The treadmill enters a run's first segment before or after its reset (a headless run
      // builds it first); a segment of the run before is nowhere the player stands now.
      if (current && current.segmentIndex !== store.getState().currentSegmentIndex) current = null;
    }),
    store.subscribe((state, before) => {
      if (!state.isWipeout || before.isWipeout) return;
      visitor.wipeout?.(current);
      current = null;
    }),
  ];
  return () => {
    for (const off of offs) off();
  };
}
