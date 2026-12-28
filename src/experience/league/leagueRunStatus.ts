/**
 * leagueRunStatus.ts — how the page's league run is going, for whoever shows it (#660 C). The
 * league clock writes it; the results screen reads it.
 */

/** Why a run the player started for the league cannot be submitted. */
export type LeagueVoid =
  /** Quality or an assist changed after the first step: the record holds one setup. */
  | 'settings'
  /** Past the record's length (RUN_RECORD_MAX_FRAMES), or the finish left no record. */
  | 'no-record'
  /** The world never came up in a state the run could start from. */
  | 'not-ready';

export type LeagueRunStatus =
  | { state: 'none' }
  | { state: 'waiting' }
  | { state: 'racing' }
  /** `queued`: its id in the submit queue (systems/league/submitQueue.ts); null when the player had left the league. */
  | { state: 'finished'; queued: string | null }
  | { state: 'void'; reason: LeagueVoid };

// run-state: session — the page's current league run; the clock starts each one at 'waiting'
let status: LeagueRunStatus = { state: 'none' };
// run-state: session — the page's subscribers
const listeners = new Set<() => void>();

export const getLeagueRunStatus = (): LeagueRunStatus => status;

export function setLeagueRunStatus(next: LeagueRunStatus): void {
  status = next;
  for (const listener of [...listeners]) listener();
}

export function subscribeLeagueRunStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
