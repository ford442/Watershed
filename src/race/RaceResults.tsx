/**
 * RaceResults — the race on the results screen (#671): who won and by how much, both times, the
 * splits side by side. It is up as soon as this player finishes and fills in as the friend does.
 */
import { formatNumber, formatSplit } from '../i18n/format';
import { useT } from '../i18n/useT';
import { formatRaceTimeMs } from '../systems/ghost/raceTimeFormat';
import { useRace } from './pageRace';
import { splitTable } from './raceGap';
import { resultLine } from './raceText';

function saveRecord(record: string, name: string): void {
  const url = URL.createObjectURL(new Blob([record], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function RaceResults() {
  const t = useT();
  const state = useRace();
  const { mine, theirs, record, terms, line } = state;
  if (mine.finishMs === null) return null;
  const rows = splitTable(mine.splits, theirs.splits);
  const gapMs = theirs.finishMs === null ? null : mine.finishMs - theirs.finishMs;
  const time = (ms: number | null) => (ms === null ? '—' : formatRaceTimeMs(ms));
  return (
    <section className="race-results" aria-label={t('race.title')} data-testid="race-results" data-gap-ms={gapMs ?? ''}>
      <p className="race-results-line" role="status">{resultLine(t, state)}</p>
      {line === 'lost' && theirs.finishMs === null && <p className="history-note">{t('race.problem.lost')}</p>}
      <dl className="race-results-times">
        <div>
          <dt>{t('race.result.you')}</dt>
          <dd>{time(mine.finishMs)}</dd>
        </div>
        <div>
          <dt>{t('race.result.friend')}</dt>
          <dd>{time(theirs.finishMs)}</dd>
        </div>
      </dl>
      {rows.length > 0 && (
        <details>
          <summary>{t('race.result.splits')}</summary>
          <table className="history-table">
            <thead>
              <tr>
                <th scope="col">{t('race.result.segment')}</th>
                <th scope="col">{t('race.result.you')}</th>
                <th scope="col">{t('race.result.friend')}</th>
                <th scope="col">{t('race.result.gap')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.segment}>
                  <td>{formatNumber(row.segment)}</td>
                  <td>{time(row.mineMs)}</td>
                  <td>{time(row.theirsMs)}</td>
                  <td>{row.gapMs === null ? '—' : formatSplit(row.gapMs / 1000)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {record && (
        <>
          <button type="button" className="journey-btn" onClick={() => saveRecord(record, `watershed-race-${terms?.mapId ?? 'river'}.wsrun`)}>
            {t('race.result.save')}
          </button>
          <p className="history-note">{t('race.result.saveHint')}</p>
        </>
      )}
    </section>
  );
}
