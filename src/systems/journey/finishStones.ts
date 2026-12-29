/**
 * finishStones.ts — the page's half of the River Stones award (#611 A).
 *
 * On the boot path, kept small: a per-run tally of the hazards the player
 * outlived (the `hazard-phase` / `hazard-hit` events the headless report counts
 * the same way) and `queueFinishStones`, which the finish commit calls
 * synchronously (runFinish.commitTimedFinish, the seamless map handoff) to
 * capture the run before anything resets, then hands it to the lazy award
 * module (awardRun.ts: the stone rules and the ledger).
 *
 * Only a player's own campaign or Today's River run earns: a replay, a scripted
 * run and a player's river (a Workshop test run included — a one-segment river
 * would be a stone farm) bank nothing.
 */
import { gameEvents } from '../events/GameEvents';
import { defineRunState } from '../../sim/core/runScope';
import { getRunAssistBits } from '../settings/accessRuntime';
import { getActiveUserRiver } from '../map/userRiverSession';
import { getRunSession } from './runSession';
import { getLessonTally } from '../lessons/lessonRun';
import { queryFlags } from '../../config/queryFlags';
import { isScriptedInputMode } from '../../input/scriptedRun';
import type { RunSplitEntry } from '../ghost/ghostCodec';
import type { StoneSplit } from './stones';

const tallyState = defineRunState('stone-tally', () => ({
  activated: new Set<string>(),
  hit: new Set<string>(),
  /** Hazards already paid by an earlier map of this journey. */
  paid: new Set<string>(),
  /** Splits already paid by an earlier map of this journey. */
  paidSplits: 0,
  listening: false,
}));

// run-state: session — counts run resets, so a results screen shows only its own run's award
let runSeq = 0;

/** What the lazy award reads: the run as the finish saw it. */
export interface FinishCapture {
  readonly map: string;
  readonly seq: number;
  readonly splits: ReadonlyArray<StoneSplit>;
  readonly previousSplits: ReadonlyArray<StoneSplit> | null;
  readonly hazardsSurvived: number;
  readonly assistBits: number;
  /** Today's River date key, when the run is one. */
  readonly dailyKey: string | null;
  /** How the run's lessons stood (systems/lessons); null on a run with none. */
  readonly lessons?: { readonly learned: boolean } | null;
}

const toStoneSplits = (splits: ReadonlyArray<RunSplitEntry>): StoneSplit[] =>
  splits.map((s) => ({ segmentIndex: s.segmentIndex, tSec: s.tMs / 1000 }));

/** Wire the hazard tally (call once at app boot, beside the split recorder's). */
export function initStoneTallyListener(): void {
  const t = tallyState();
  if (t.listening) return;
  t.listening = true;
  gameEvents.on('hazard-phase', ({ hazardId, phase }) => {
    if (phase === 'active') tallyState().activated.add(hazardId);
  });
  gameEvents.on('hazard-hit', ({ hazardId }) => {
    tallyState().hit.add(hazardId);
  });
  gameEvents.on('watershed-run-reset', () => {
    const s = tallyState();
    s.activated.clear();
    s.hit.clear();
    s.paid.clear();
    s.paidSplits = 0;
    runSeq += 1;
  });
}

/** The current run's sequence number (bumped by every run reset). */
export function currentStoneRunSeq(): number {
  return runSeq;
}

/** Whether this run may earn stones at all (see the header). */
export function runEarnsStones(): boolean {
  return !getActiveUserRiver() && !queryFlags().replay && !isScriptedInputMode();
}

/**
 * Capture the run that just finished `map` and bank its stones (asynchronously:
 * the rules load on first use). `previousSplits`: the PB's before this run's
 * commit, when the finish is a timed one; a journey's intermediate map has none.
 */
export function queueFinishStones(
  map: string,
  splits: ReadonlyArray<RunSplitEntry>,
  previousSplits: ReadonlyArray<RunSplitEntry> | null = null,
): void {
  if (!runEarnsStones()) return;
  const t = tallyState();
  const survived = [...t.activated].filter((id) => !t.hit.has(id) && !t.paid.has(id));
  for (const id of t.activated) t.paid.add(id);
  const fresh = splits.slice(t.paidSplits);
  t.paidSplits = splits.length;
  const capture: FinishCapture = {
    map,
    seq: runSeq,
    splits: toStoneSplits(fresh),
    previousSplits: previousSplits ? toStoneSplits(previousSplits) : null,
    hazardsSurvived: survived.length,
    assistBits: getRunAssistBits(),
    dailyKey: getRunSession()?.conditions.dailyKey ?? null,
    lessons: getLessonTally(),
  };
  void import('./awardRun').then(
    (m) => m.awardRun(capture),
    (err: unknown) => console.warn('[Journey] could not bank this run’s stones', err),
  );
}
