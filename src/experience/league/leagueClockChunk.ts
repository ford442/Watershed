/**
 * leagueClockChunk.ts — the league clock's lazy chunk; null in a build with no league (#660 C).
 *
 * A league run needs it loaded before it starts (its frames are held from the mount on), so what
 * offers one loads this first and `useGamePhase` starts an ordinary run when it is not there.
 */
import { LEAGUE_URL } from '../../config/league';
import { lazyModule } from '../../utils/lazyModule';

export const leagueClockChunk = LEAGUE_URL !== '' ? lazyModule(() => import('./LeagueClock')) : null;
