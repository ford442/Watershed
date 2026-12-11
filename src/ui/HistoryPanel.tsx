/**
 * HistoryPanel.tsx — the History screen (#578 C.2): the last runs per map as a finish-time
 * trend, a heat strip of where you fall, and your best time per launch hour. A lazy chunk
 * opened from the start menu; the aggregates are `systems/history/runHistory.ts` (pure).
 *
 * Nothing here relies on colour alone: every cell of the strip carries its count, the
 * deadliest segment is said in words, assisted runs are hollow dots and a legend says so.
 * Keyboard, gamepad and touch reach every control (they are all buttons, walked by
 * `useMenuFocus`); the charts are read-only.
 */
import React, { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useMenuFocus } from '../hooks/useMenuFocus';
import { registerEnglish } from '../i18n/i18n';
import { history } from '../i18n/en/lazy/history';
import { useT } from '../i18n/useT';
import { formatFixed, formatLaunchHour, formatNumber } from '../i18n/format';
import { mapLabel } from '../i18n/mapLabel';
import { isMapRegistryId } from '../maps/registry';
import { formatRaceTimeMs } from '../systems/ghost/raceTimeFormat';
import { getHistory, subscribeHistory } from '../systems/history/historyStore';
import { bestByHour, deathsBySegment, timeTrend, type HistoryEntry, type TrendPoint } from '../systems/history/runHistory';

registerEnglish(history);

const label = (id: string): string => (isMapRegistryId(id) ? mapLabel(id) : id);

const CHART = { w: 320, h: 110, padX: 14, padY: 14 } as const;

/** Finish times in play order: x is the run, y the time (faster is higher). */
function TrendChart({ points }: { points: TrendPoint[] }) {
  const t = useT();
  const times = points.map((p) => p.timeMs);
  const min = Math.min(...times);
  const max = Math.max(...times);
  const span = Math.max(1, max - min);
  const x = (i: number) =>
    points.length === 1 ? CHART.w / 2 : CHART.padX + (i * (CHART.w - 2 * CHART.padX)) / (points.length - 1);
  const y = (ms: number) => CHART.padY + ((ms - min) / span) * (CHART.h - 2 * CHART.padY);
  const best = min;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const prev = points.length > 1 ? points[points.length - 2]! : null;
  const delta = prev ? (last.timeMs - prev.timeMs) / 1000 : 0;
  return (
    <div className="history-trend">
      <svg
        className="history-trend-chart"
        viewBox={`0 0 ${CHART.w} ${CHART.h}`}
        role="img"
        aria-label={t('history.trend.aria', {
          count: points.length,
          first: formatRaceTimeMs(first.timeMs),
          last: formatRaceTimeMs(last.timeMs),
          best: formatRaceTimeMs(best),
        })}
      >
        <polyline
          className="history-trend-line"
          fill="none"
          points={points.map((p, i) => `${x(i)},${y(p.timeMs)}`).join(' ')}
        />
        {points.map((p, i) => (
          <circle
            key={p.at}
            className={`history-trend-dot${p.assisted ? ' is-assisted' : ''}${p.timeMs === best ? ' is-best' : ''}`}
            cx={x(i)}
            cy={y(p.timeMs)}
            r={p.timeMs === best ? 5 : 3.5}
          />
        ))}
      </svg>
      <p className="history-line">
        <span className="history-strong">{t('history.trend.best', { time: formatRaceTimeMs(best) })}</span>
        {' · '}
        {t('history.trend.latest', { time: formatRaceTimeMs(last.timeMs) })}
        {prev && delta !== 0 && (
          <>
            {' · '}
            <span aria-hidden="true">{delta < 0 ? '▼ ' : '▲ '}</span>
            {t(delta < 0 ? 'history.trend.faster' : 'history.trend.slower', { seconds: formatFixed(Math.abs(delta), 2) })}
          </>
        )}
      </p>
      <p className="history-note">{t('history.trend.legend')}</p>
    </div>
  );
}

function DeathStrip({ entries }: { entries: HistoryEntry[] }) {
  const t = useT();
  const strip = useMemo(() => deathsBySegment(entries), [entries]);
  if (strip.total === 0) return <p className="history-note">{t('history.deaths.none')}</p>;
  return (
    <>
      <ol className="history-strip" aria-label={t('history.deaths.aria')}>
        {strip.counts.map((count, segment) => (
          <li
            key={segment}
            className={`history-cell${count > 0 ? ' has-deaths' : ''}${segment === strip.worst ? ' is-worst' : ''}`}
            style={count > 0 ? ({ '--heat': String(count / strip.worstCount) } as React.CSSProperties) : undefined}
            aria-label={t('history.deaths.cell', { segment, count })}
          >
            <span className="history-cell-count" aria-hidden="true">{count > 0 ? count : '·'}</span>
            <span className="history-cell-index" aria-hidden="true">{segment}</span>
          </li>
        ))}
      </ol>
      <p className="history-line">
        <span aria-hidden="true">✖ </span>
        {t('history.deaths.worst', { segment: strip.worst, count: strip.worstCount })}
      </p>
    </>
  );
}

function HourTable({ entries }: { entries: HistoryEntry[] }) {
  const t = useT();
  const rows = useMemo(() => bestByHour(entries), [entries]);
  if (rows.length === 0) return <p className="history-note">{t('history.hours.empty')}</p>;
  return (
    <>
      <table className="history-table">
        <thead>
          <tr>
            <th scope="col">{t('history.hours.col.hour')}</th>
            <th scope="col">{t('history.hours.col.runs')}</th>
            <th scope="col">{t('history.hours.col.best')}</th>
            <th scope="col">{t('history.hours.col.segment')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.hour}>
              <th scope="row">{formatLaunchHour(r.hour)}</th>
              <td>{formatNumber(r.runs)}</td>
              <td>{formatRaceTimeMs(r.bestTimeMs)}</td>
              <td>
                {r.bestSegment
                  ? t('history.hours.segment', { segment: r.bestSegment.index, time: formatRaceTimeMs(r.bestSegment.ms) })
                  : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="history-note">{t('history.hours.note')}</p>
    </>
  );
}

export function HistoryPanel({ onClose }: { onClose: () => void }) {
  const t = useT();
  const file = useSyncExternalStore(subscribeHistory, getHistory, getHistory);
  const panelRef = useRef<HTMLDivElement>(null);
  useMenuFocus(panelRef, { onBack: onClose });

  // Newest-played map first.
  const mapIds = useMemo(
    () => Object.keys(file.maps).sort((a, b) => file.maps[b]![file.maps[b]!.length - 1]!.at - file.maps[a]![file.maps[a]!.length - 1]!.at),
    [file],
  );
  const [picked, setPicked] = useState<string | null>(null);
  const mapId = picked && file.maps[picked] ? picked : mapIds[0] ?? null;
  const entries = useMemo(() => (mapId ? file.maps[mapId] ?? [] : []), [file, mapId]);
  const trend = useMemo(() => timeTrend(entries), [entries]);
  const finishes = trend.length;
  const deaths = useMemo(() => deathsBySegment(entries).total, [entries]);

  return (
    <div className="settings-panel-overlay journey-overlay">
      <div className="journey-panel history-panel" role="dialog" aria-labelledby="history-title" ref={panelRef}>
        <div className="journey-head">
          <h2 id="history-title" className="journey-title">{t('history.title')}</h2>
          {mapId && (
            <p className="journey-lifetime">
              {t('history.count.runs', { count: entries.length })} · {t('history.count.finishes', { count: finishes })} ·{' '}
              {t('history.count.deaths', { count: deaths })}
            </p>
          )}
        </div>

        {!mapId ? (
          <p className="journey-note">{t('history.empty')}</p>
        ) : (
          <>
            <div className="history-maps" role="radiogroup" aria-label={t('history.map.aria')}>
              {mapIds.map((id) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={id === mapId}
                  className={`start-menu-mode-option${id === mapId ? ' active' : ''}`}
                  onClick={() => setPicked(id)}
                >
                  {label(id)}
                </button>
              ))}
            </div>

            <section className="journey-section" aria-labelledby="history-trend">
              <h3 id="history-trend" className="journey-section-title">{t('history.trend.title')}</h3>
              {trend.length === 0 ? <p className="history-note">{t('history.trend.empty')}</p> : <TrendChart points={trend} />}
            </section>

            <section className="journey-section" aria-labelledby="history-deaths">
              <h3 id="history-deaths" className="journey-section-title">{t('history.deaths.title')}</h3>
              <DeathStrip entries={entries} />
            </section>

            <section className="journey-section" aria-labelledby="history-hours">
              <h3 id="history-hours" className="journey-section-title">{t('history.hours.title')}</h3>
              <HourTable entries={entries} />
            </section>
          </>
        )}

        <div className="journey-footer">
          <button type="button" className="settings-panel-close-btn journey-close-btn" onClick={onClose}>
            {t('history.back')}
          </button>
        </div>
      </div>
    </div>
  );
}

export default HistoryPanel;
