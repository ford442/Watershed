/**
 * leagueChunks.ts — the league's screens, each a lazy chunk; null in a build with no league, so
 * nothing of them is in it (#660 C, config/league.ts).
 */
import { LEAGUE_URL } from '../../config/league';
import { withLevels } from '../../maps/levelStore';
import { lazyComponent } from '../../utils/lazyComponent';

export const leagueChunks =
  LEAGUE_URL !== ''
    ? {
        /** Options → General → Ghost League. */
        Options: lazyComponent(() => import('./LeagueSection')),
        /** The start menu's button for the boards. */
        MenuButton: lazyComponent(() => import('./MenuButton')),
        Boards: lazyComponent(() => withLevels(import('./LeaguePanel'))),
        /** "Race for the board" beside a river's own start button. */
        RaceButton: lazyComponent(() => import('./RaceButton')),
        /** "Also for the board" in the race lobby (#671). */
        FriendRaceBox: lazyComponent(() => import('./FriendRaceBox')),
        /** How the run that just ended stands, on the results screen. */
        RunLine: lazyComponent(() => import('./LeagueRunLine')),
      }
    : null;
