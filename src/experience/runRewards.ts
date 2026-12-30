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
import { runEvents } from '../systems/events/GameEvents';
import { runGameStore } from '../systems/GameState';
import { isElevatedRisk } from '../systems/map/flowForecast';
import { liveSetPieceAt } from '../systems/map/liveChunkManager';
import {
  awardDodgeBonus,
  awardFloodSurviveBonus,
  awardUprightBonus,
  awardWaterfallBonus,
} from '../systems/score/ScoreSystem';
import { followSegments } from './segmentEntry';

/** Listen on `run`; returns what stops it. */
export function listenForRunRewards(run: Run): () => void {
  const events = runEvents(run);
  const store = runGameStore(run).hook;
  const paidFalls = new Set<number>();
  const offs = [
    // A segment that killed the player is not left, so it pays nothing.
    followSegments(run, {
      enter({ segmentIndex }) {
        if (liveSetPieceAt(segmentIndex).kind !== 'splash' || paidFalls.has(segmentIndex)) return;
        paidFalls.add(segmentIndex);
        awardWaterfallBonus();
      },
      leave({ segmentState, surviveBonus }) {
        if (isElevatedRisk(segmentState)) awardFloodSurviveBonus(surviveBonus, segmentState);
      },
    }),
    events.on('player-near-miss', () => awardDodgeBonus()),
    events.on('watershed-run-reset', () => paidFalls.clear()),
    store.subscribe((state, before) => {
      if (state.isJourneyComplete && !before.isJourneyComplete) awardUprightBonus();
    }),
  ];
  return () => {
    for (const off of offs) off();
  };
}
