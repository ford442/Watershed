/**
 * startLeague.ts — the league's part of a page visit (#660 C). A lazy chunk App fetches at idle in
 * a build with a league: sends what an earlier visit could not, again whenever the network comes
 * back, and asks again for an erasure the service has not confirmed. A device that never joined
 * makes no request.
 */
import { finishLeaving } from './leagueDevice';
import { flushLeagueRuns } from './submitQueue';

export function startLeague(): void {
  const catchUp = () => {
    void finishLeaving();
    void flushLeagueRuns();
  };
  window.addEventListener('online', catchUp);
  catchUp();
}
