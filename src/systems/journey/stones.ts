/**
 * stones.ts — River Stones: what one run earns (#611 A).
 *
 * A pure function of the run and the little context the device holds about it
 * (did this map ever finish here, the PB splits that stood before it, the daily
 * streak this finish makes). No store, no clock, no React: the page calls it at a
 * finish (runStones.ts), the headless harness can call it on a `RunReport`, and a
 * test can call it on a baseline.
 *
 * `StoneRun` is the slice of `RunReport` (src/sim/headless/report/runReport.ts) the
 * award reads, with the report's own field names and units, so a report *is* a
 * `StoneRun` (stonesReport.campaign.test.ts pins the assignment). The page builds
 * one from its split recorder and hazard tally.
 *
 * What a stone buys is cosmetic or access only (unlocks.ts): nothing here can move
 * a balance baseline.
 */

/** One checkpoint split: first entry into a segment, on the run's clock. */
export interface StoneSplit {
  readonly segmentIndex: number;
  /** Seconds from the run's start. */
  readonly tSec: number;
}

/** The part of a run the award reads (a `RunReport` is one). */
export interface StoneRun {
  readonly map: string;
  readonly finished: boolean;
  /** First entry into each segment, in order. */
  readonly splits: ReadonlyArray<StoneSplit>;
  /** Hazards that went active and never hit the player. */
  readonly hazards: { readonly survived: number };
  /** The run's assist bits (0 = unassisted). */
  readonly assistBits: number;
  /** A taught run (systems/lessons): it earns the "learned" stone and nothing else. */
  readonly lessons?: { readonly learned: boolean } | null;
}

export interface StoneContext {
  /** No finish of this map was ever recorded on this device. */
  readonly firstFinish: boolean;
  /** The PB's splits as they stood before this run; absent when there was none. */
  readonly previousSplits?: ReadonlyArray<StoneSplit> | null;
  /**
   * Today's River only, on the day's first finish: the streak this finish makes
   * (1 = no finish yesterday). Absent or 0 for every other run.
   */
  readonly dailyStreak?: number;
}

export type StoneReason = 'learned' | 'finish' | 'firstFinish' | 'distance' | 'goldSplits' | 'hazards' | 'noAssist' | 'dailyStreak';

export interface StoneLine {
  readonly reason: StoneReason;
  /** How many of the thing (segments, splits, hazards, streak days) earned it. */
  readonly count: number;
  readonly stones: number;
}

export interface StoneAward {
  readonly total: number;
  /** Non-zero lines only, in `STONE_REASONS` order. */
  readonly lines: ReadonlyArray<StoneLine>;
}

/** The order lines are listed in (results screen, Journey history). */
export const STONE_REASONS: ReadonlyArray<StoneReason> = [
  'learned',
  'finish',
  'firstFinish',
  'distance',
  'goldSplits',
  'hazards',
  'noAssist',
  'dailyStreak',
];

/** The rates. Changing one changes what future runs earn, never what was banked. */
export const STONE_RULES = Object.freeze({
  /** Reaching the end of the map. */
  finish: 3,
  /** The first finish of a map on this device. */
  firstFinish: 5,
  /** One stone per this many segments entered. */
  segmentsPerStone: 5,
  /** At most this many distance stones per run. */
  distanceCap: 10,
  /** Each split faster than the PB's split at the same segment. */
  goldSplit: 1,
  goldSplitCap: 5,
  /** Each hazard that went active and missed. */
  hazardSurvived: 2,
  hazardCap: 8,
  /** A finish with every assist off. */
  noAssist: 2,
  /** Today's River: one stone per streak day, up to a week. */
  dailyStreakCap: 7,
  /** A taught run finished with every lesson done, once. */
  learned: 1,
});

/** Splits faster than the stored PB's at the same segment (the start segment never counts). */
export function countGoldSplits(splits: ReadonlyArray<StoneSplit>, previous: ReadonlyArray<StoneSplit> | null | undefined): number {
  if (!previous || previous.length === 0) return 0;
  const best = new Map<number, number>();
  for (const s of previous) best.set(s.segmentIndex, s.tSec);
  let gold = 0;
  for (const s of splits) {
    const pb = best.get(s.segmentIndex);
    if (pb !== undefined && pb > 0 && s.tSec < pb) gold += 1;
  }
  return gold;
}

const whole = (n: number): number => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

/** What `run` earns. Same run and context, same award. */
export function stonesForRun(run: StoneRun, ctx: StoneContext): StoneAward {
  const r = STONE_RULES;
  const lines: StoneLine[] = [];
  const add = (reason: StoneReason, count: number, stones: number) => {
    if (stones > 0) lines.push({ reason, count, stones });
  };

  // A taught run is worth one stone, the first time every beat of it is done.
  if (run.lessons) {
    if (run.finished && run.lessons.learned && ctx.firstFinish) add('learned', 1, r.learned);
    return { total: lines.reduce((n, l) => n + l.stones, 0), lines };
  }

  if (run.finished) add('finish', 1, r.finish);
  if (run.finished && ctx.firstFinish) add('firstFinish', 1, r.firstFinish);

  const segments = new Set(run.splits.map((s) => s.segmentIndex)).size;
  add('distance', segments, Math.min(r.distanceCap, Math.floor(segments / r.segmentsPerStone)));

  const gold = countGoldSplits(run.splits, ctx.previousSplits);
  add('goldSplits', gold, Math.min(r.goldSplitCap, gold) * r.goldSplit);

  const survived = whole(run.hazards.survived);
  add('hazards', survived, Math.min(r.hazardCap, survived * r.hazardSurvived));

  if (run.finished && run.assistBits === 0) add('noAssist', 1, r.noAssist);

  const streak = whole(ctx.dailyStreak ?? 0);
  if (run.finished && streak > 0) add('dailyStreak', streak, Math.min(r.dailyStreakCap, streak));

  lines.sort((a, b) => STONE_REASONS.indexOf(a.reason) - STONE_REASONS.indexOf(b.reason));
  return { total: lines.reduce((n, l) => n + l.stones, 0), lines };
}
