/**
 * leaveLeague.ts — out of the league (#660 C): nothing is sent from here on, what was waiting to be
 * sent is dropped (the page's queue and the service worker's), and the service is asked to erase
 * the device. True once it has confirmed; until then every visit asks again (startLeague.ts).
 */
import { LEAGUE_FORGET_MESSAGE } from '../../platform/swRoutes';
import { finishLeaving, startLeaving } from './leagueDevice';
import { clearLeagueRuns } from './submitQueue';

export function leaveLeague(): Promise<boolean> {
  startLeaving();
  clearLeagueRuns();
  // Absent on http:// and where no worker controls the page: then there is no queue there either.
  navigator.serviceWorker?.controller?.postMessage({ type: LEAGUE_FORGET_MESSAGE });
  return finishLeaving();
}
