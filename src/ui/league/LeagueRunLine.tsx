/**
 * LeagueRunLine — on the results screen: what became of the league run that just ended (#660 C).
 */
import { useSyncExternalStore } from 'react';
import { getLeagueRunStatus, subscribeLeagueRunStatus, type LeagueVoid } from '../../experience/league/leagueRunStatus';
import { registerEnglish, type PlainKey } from '../../i18n/i18n';
import { league } from '../../i18n/en/lazy/league';
import { useT } from '../../i18n/useT';
import { leagueRunState } from './runStateText';
import { useLeagueRuns } from './useLeague';
import '../../styles/league.css';

registerEnglish(league);

const VOID: Record<LeagueVoid, PlainKey> = {
  settings: 'league.void.settings',
  'no-record': 'league.void.no-record',
  'not-ready': 'league.void.not-ready',
};

export default function LeagueRunLine() {
  const t = useT();
  const status = useSyncExternalStore(subscribeLeagueRunStatus, getLeagueRunStatus);
  const runs = useLeagueRuns();
  if (status.state !== 'finished' && status.state !== 'void') return null;
  const run = status.state === 'finished' ? runs.find((it) => it.id === status.queued) : undefined;
  if (status.state === 'finished' && !run) return null;
  const line = run ? leagueRunState(t, run) : { glyph: '✖', text: t(VOID[(status as { reason: LeagueVoid }).reason]) };
  return (
    <p className="run-results-panel__league" data-testid="results-league" role="status">
      <span aria-hidden="true">{line.glyph} </span>
      {t('league.title')}: {line.text}
    </p>
  );
}
