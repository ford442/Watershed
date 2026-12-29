/**
 * fixedClock.ts — is this run on the fixed clock, where one frame is one sim step?
 *
 * Two kinds of run are:
 *   - a scripted or replay page (`?input=script:`, `?replay=`): `stepScripted` steps it, and the
 *     whole page is one (`isScriptedInputMode`, a boot-time constant);
 *   - a clocked run: a player's run that has to verify headless, stepped in real time by the run
 *     clock (experience/runClock/). One run of the page, not the page. Two things start one: the
 *     Ghost League (#660 C) and a live race with a friend (#671).
 *
 * Whatever makes a run depend on the machine it is played on asks `isFixedClockRun()` and takes
 * its deterministic side: the SWE field and the raft's Rapier world on the main thread, segment
 * tiles built in the frame that needs them, the bed as built (no erosion memory), the quality
 * preset left where the player put it. RUN_RECORD.md, "The run clock", has the list.
 */
import { isScriptedInputMode } from './scriptedRun';

/** What a clocked run was started for. */
export type RunClockOwner = 'league' | 'race';

/**
 * off      no clocked run
 * holding  a clocked run is mounting: no frame advances until it can start at step 0
 * running  the run clock steps it
 * done     finished, void or left: the frame loop is the page's again. The run is still a clocked
 *          run (its water is on the main thread), so the next start needs a fresh one.
 */
export type RunClockPhase = 'off' | 'holding' | 'running' | 'done';

// run-state: session — which clock the page's run is on; set as a run starts, before its world mounts
let phase: RunClockPhase = 'off';
// run-state: session — what the page's clocked run is for
let owner: RunClockOwner | null = null;
// run-state: session — the page's subscribers
const listeners = new Set<() => void>();

export const runClockPhase = (): RunClockPhase => phase;

/** Move the clock on; `by` is given as a run starts, and stays its owner until the next one. */
export function setRunClock(next: RunClockPhase, by: RunClockOwner | null = owner): void {
  if (next === phase && by === owner) return;
  phase = next;
  owner = next === 'off' ? null : by;
  for (const listener of [...listeners]) listener();
}

export function subscribeRunClock(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** What the page's current run was started for, when it is a clocked one (finished and left ones included). */
export const clockedRunOwner = (): RunClockOwner | null => owner;

/** The page's current run is a live race with a friend. */
export const isRaceRun = (): boolean => owner === 'race';

/** The page's current run is stepped by the run clock. */
export const isClockedRun = (): boolean => owner !== null;

/** The run clock owns the frame loop: R3F's own must not run. */
export const runClockHoldsFrames = (): boolean => phase === 'holding' || phase === 'running';

/** One frame is one fixed step, in this run: scripted, replayed, for the league or a race. */
export const isFixedClockRun = (): boolean => isScriptedInputMode() || isClockedRun();
