/**
 * awardRun.ts — bank a finished run's River Stones (#611 A). The lazy half of
 * finishStones.ts: the stone rules (stones.ts) and the ledger (journeyStore.ts)
 * load here on the first finish, never on the boot path.
 */
import { dailyDateKey } from '../daily/dailyRiver';
import { nextDailyStreak } from './journeyLedger';
import { bankAward, getLedger, type BankedAward } from './journeyStore';
import { stonesForRun } from './stones';
import type { FinishCapture } from './finishStones';

export interface BankedRunAward extends BankedAward {
  /** The run (finishStones' sequence number) it belongs to. */
  readonly seq: number;
}

// run-state: session — the last finish's award with its run number, for the results screen
let lastRunAward: BankedRunAward | null = null;
// run-state: session — the results screen waiting on its run's award
const awardListeners = new Set<() => void>();

export function awardRun(capture: FinishCapture): BankedRunAward {
  const ledger = getLedger();
  const daily = capture.dailyKey ? nextDailyStreak(ledger.daily, capture.dailyKey) : null;
  const award = stonesForRun(
    {
      map: capture.map,
      finished: true,
      splits: capture.splits,
      hazards: { survived: capture.hazardsSurvived },
      assistBits: capture.assistBits,
      lessons: capture.lessons ?? null,
    },
    {
      firstFinish: !ledger.finishedMaps.includes(capture.map),
      previousSplits: capture.previousSplits,
      dailyStreak: daily?.firstToday ? daily.streak : 0,
    },
  );
  const banked = bankAward(award, {
    map: capture.map,
    date: capture.dailyKey ?? dailyDateKey(),
    // A taught map counts as finished here once it is learned, so its one stone can still be won.
    finished: capture.lessons?.learned ?? true,
    daily: capture.dailyKey !== null,
  });
  lastRunAward = { ...banked, seq: capture.seq };
  for (const listener of awardListeners) listener();
  return lastRunAward;
}

export function subscribeRunAward(listener: () => void): () => void {
  awardListeners.add(listener);
  return () => {
    awardListeners.delete(listener);
  };
}

/** The last banked award, if it belongs to run `seq`. */
export function getRunAward(seq: number): BankedRunAward | null {
  return lastRunAward && lastRunAward.seq === seq ? lastRunAward : null;
}
