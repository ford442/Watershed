/**
 * runRewards.ts — what a run is paid, and docked, for besides its speed (#682 B1).
 *
 * Bus and store listeners that live with the run, as segmentEntry.ts's do: the page's SimCoreTick
 * and a headless run register the same ones, so one run has one score wherever it is stepped.
 *
 *   - out of a flooded segment on the river: its survive bonus;
 *   - into the pool below a fall: the waterfall bonus, once a fall;
 *   - a boulder missed by a dodge: the near-miss bonus;
 *   - at the journey's end: points per metre a raft stayed upright.
 *
 * Every one is added on the step that earned it. Saving a best is the page's
 * (`commitJourneyScore`), after the last of them.
 */
import type { Run } from '../sim/core/runScope';
import { runEvents, type SegmentEnterDetail } from '../systems/events/GameEvents';
import { runGameStore } from '../systems/GameState';
import { isElevatedRisk } from '../systems/map/flowForecast';
import { liveSetPieceAt } from '../systems/map/liveChunkManager';
import {
  awardDodgeBonus,
  awardFloodSurviveBonus,
  awardUprightBonus,
  awardWaterfallBonus,
} from '../systems/score/ScoreSystem';

/** The segment the player is in, as it was when they entered it. */
interface EnteredSegment {
  segmentIndex: number;
  state: string;
  surviveBonus: number;
}

/** Listen on `run`; returns what stops it. */
export function listenForRunRewards(run: Run): () => void {
  const events = runEvents(run);
  const store = runGameStore(run).hook;
  /** Null after a wipeout: a segment that killed the player pays nothing for leaving it. */
  let current: EnteredSegment | null = null;
  const paidFalls = new Set<number>();

  const leave = (left: EnteredSegment): void => {
    if (store.getState().isWipeout) return;
    if (isElevatedRisk(left.state) && left.surviveBonus > 0) awardFloodSurviveBonus(left.surviveBonus, left.state);
  };

  const enter = ({ segmentIndex, segmentState, surviveBonus }: SegmentEnterDetail): void => {
    if (current && current.segmentIndex !== segmentIndex) leave(current);
    current = { segmentIndex, state: segmentState, surviveBonus };
    if (liveSetPieceAt(segmentIndex).kind === 'splash' && !paidFalls.has(segmentIndex)) {
      paidFalls.add(segmentIndex);
      awardWaterfallBonus();
    }
  };

  const offs = [
    events.on('segment-enter', enter),
    events.on('player-near-miss', () => awardDodgeBonus()),
    events.on('watershed-run-reset', () => {
      paidFalls.clear();
      // The treadmill enters a run's first segment before or after its reset (a headless run
      // builds it first); a segment of the run before is nowhere the player stands now.
      if (current && current.segmentIndex !== store.getState().currentSegmentIndex) current = null;
    }),
    store.subscribe((state, before) => {
      if (state.isWipeout && !before.isWipeout) current = null;
      if (state.isJourneyComplete && !before.isJourneyComplete) awardUprightBonus();
    }),
  ];
  return () => {
    for (const off of offs) off();
  };
}
