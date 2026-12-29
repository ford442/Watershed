/**
 * raceGap.ts — who is ahead, and by how much (#671). Pure.
 *
 * Both runs count time in their own steps from the shared start, so times at the same split are
 * comparable whatever the two machines and the line between them did. A gap is mine minus theirs:
 * negative is ahead.
 *
 * Between splits the last common one stands, until the clock says more: once one boat has passed a
 * split the other has not, the other is behind by at least the time since. That is the reading that
 * keeps growing behind a boat that is stuck.
 */
export interface RaceSplit {
  segment: number;
  tMs: number;
}

export interface RaceProgress {
  splits: readonly RaceSplit[];
  /** The run's own clock now, ms. */
  nowMs: number;
  /** Set once over the line. */
  finishMs: number | null;
}

export interface RaceGap {
  /** `split`: at the last common split. `open`: at least this, and growing. `finish`: both are over the line. */
  kind: 'split' | 'open' | 'finish';
  gapMs: number;
  /** The split it was read at; null at the finish. */
  segment: number | null;
}

const last = <T>(list: readonly T[]): T | null => list[list.length - 1] ?? null;

/** The time since `ahead` passed the first split past everything `behind` has reached, on the clock of the one behind. */
function overdue(ahead: RaceProgress, behind: RaceProgress): { ms: number; segment: number | null } | null {
  if (behind.finishMs !== null) return null;
  const reached = Math.max(-1, ...behind.splits.map((s) => s.segment));
  const next = ahead.splits.find((s) => s.segment > reached);
  const due = next?.tMs ?? ahead.finishMs;
  return due === null || behind.nowMs <= due ? null : { ms: behind.nowMs - due, segment: next?.segment ?? null };
}

/** The gap to show; null before anything can be said. */
export function raceGap(mine: RaceProgress, theirs: RaceProgress): RaceGap | null {
  if (mine.finishMs !== null && theirs.finishMs !== null) return { kind: 'finish', gapMs: mine.finishMs - theirs.finishMs, segment: null };
  const theirTimes = new Map(theirs.splits.map((s) => [s.segment, s.tMs]));
  const common = last(mine.splits.filter((s) => theirTimes.has(s.segment)));
  const gapMs = common ? common.tMs - theirTimes.get(common.segment)! : 0;
  const late = overdue(theirs, mine);
  if (late && late.ms > gapMs) return { kind: 'open', gapMs: late.ms, segment: late.segment };
  const lateForThem = overdue(mine, theirs);
  if (lateForThem && lateForThem.ms > -gapMs) return { kind: 'open', gapMs: -lateForThem.ms, segment: lateForThem.segment };
  return common && { kind: 'split', gapMs, segment: common.segment };
}

export interface SplitRow {
  segment: number;
  mineMs: number;
  theirsMs: number | null;
  gapMs: number | null;
}

/** My splits with theirs beside them, for the results. */
export function splitTable(mine: readonly RaceSplit[], theirs: readonly RaceSplit[]): SplitRow[] {
  const times = new Map(theirs.map((s) => [s.segment, s.tMs]));
  return mine.map(({ segment, tMs }) => {
    const theirsMs = times.get(segment) ?? null;
    return { segment, mineMs: tMs, theirsMs, gapMs: theirsMs === null ? null : tMs - theirsMs };
  });
}
