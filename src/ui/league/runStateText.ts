/**
 * runStateText.ts — where a queued league run stands, in words (#660 C).
 */
import type { PlainKey, TFunction } from '../../i18n/i18n';
import type { QueuedLeagueRun } from '../../systems/league/submitQueue';
import type { LeagueRejection, LeagueUnranked } from '../../systems/runRecord/leagueContract';

const UNRANKED: Record<LeagueUnranked, PlainKey> = {
  no_finish: 'league.unranked.no_finish',
  no_board: 'league.unranked.no_board',
  not_the_daily: 'league.unranked.not_the_daily',
  not_standard: 'league.unranked.not_standard',
  board_closed: 'league.unranked.board_closed',
  river_not_verified: 'league.unranked.river_not_verified',
};

const REJECTED: Record<LeagueRejection, PlainKey> = {
  mismatch: 'league.rejected.mismatch',
  refused: 'league.rejected.refused',
  too_slow: 'league.rejected.too_slow',
  season_closed: 'league.rejected.season_closed',
};

/** The refusals a player can make sense of; any other code reads as `league.refused`. */
const REFUSED: Partial<Record<string, PlainKey>> = {
  unknown_device: 'league.refused.unknown_device',
  device_blocked: 'league.refused.device_blocked',
  too_old: 'league.refused.too_old',
  too_long: 'league.refused.too_long',
  too_large: 'league.refused.too_long',
  not_that_day: 'league.refused.not_that_day',
};

export interface RunStateLine {
  /** Beside the words, so the state never rests on colour. */
  glyph: string;
  text: string;
}

export function leagueRunState(t: TFunction, run: QueuedLeagueRun): RunStateLine {
  if (run.refused !== undefined) return { glyph: '✖', text: t(REFUSED[run.refused] ?? 'league.refused') };
  const { status } = run;
  if (!status) return { glyph: '…', text: t('league.state.waiting') };
  switch (status.state) {
    case 'queued':
      return { glyph: '…', text: t('league.state.queued') };
    case 'ranked':
      return { glyph: '✓', text: t(status.best ? 'league.state.ranked' : 'league.state.slower', { rank: status.rank }) };
    case 'unranked':
      return { glyph: '–', text: t(UNRANKED[status.reason]) };
    case 'rejected':
      return { glyph: '✖', text: t(REJECTED[status.reason]) };
    case 'failed':
      return { glyph: '✖', text: t('league.state.failed') };
  }
}
