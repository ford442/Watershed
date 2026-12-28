/**
 * fixedClock.ts — is this run on the fixed clock, where one frame is one sim step?
 *
 * Two kinds of run are:
 *   - a scripted or replay page (`?input=script:`, `?replay=`): `stepScripted` steps it, and the
 *     whole page is one (`isScriptedInputMode`, a boot-time constant);
 *   - a league run (#660 C): a player's run that has to verify headless, stepped in real time by
 *     the league clock (experience/league/leagueClock.ts). One run of the page, not the page.
 *
 * Whatever makes a run depend on the machine it is played on asks `isFixedClockRun()` and takes
 * its deterministic side: the SWE field and the raft's Rapier world on the main thread, segment
 * tiles built in the frame that needs them, the bed as built (no erosion memory), the quality
 * preset left where the player put it. RUN_RECORD.md, "The league clock", has the list.
 */
import { LEAGUE_URL } from '../config/league';
import { isScriptedInputMode } from './scriptedRun';

/**
 * off      no league run
 * holding  a league run is mounting: no frame advances until it can start at step 0
 * running  the league clock steps it
 * done     finished, void or left: the frame loop is the page's again. The run is still a league
 *          run (its water is on the main thread), so the next start needs a fresh one.
 */
export type LeagueClockPhase = 'off' | 'holding' | 'running' | 'done';

// run-state: session — which clock the page's run is on; set as a run starts, before its world mounts
let phase: LeagueClockPhase = 'off';
// run-state: session — the page's subscribers
const listeners = new Set<() => void>();

export const leagueClockPhase = (): LeagueClockPhase => phase;

export function setLeagueClockPhase(next: LeagueClockPhase): void {
  if (LEAGUE_URL === '' || next === phase) return;
  phase = next;
  for (const listener of [...listeners]) listener();
}

export function subscribeLeagueClock(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The page's current run was started as a league run (finished and left ones included). */
export const isLeagueRun = (): boolean => LEAGUE_URL !== '' && phase !== 'off';

/** The league clock owns the frame loop: R3F's own must not run. */
export const leagueClockHoldsFrames = (): boolean => LEAGUE_URL !== '' && (phase === 'holding' || phase === 'running');

/** One frame is one fixed step, in this run: scripted, replayed or for the league. */
export const isFixedClockRun = (): boolean => isScriptedInputMode() || isLeagueRun();
