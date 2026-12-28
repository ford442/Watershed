/**
 * LeaguePanel — the Ghost League's boards (#660 C): Today's River, yesterday's, and the Workshop
 * rivers raced this week. A lazy chunk opened from the start menu; reading a board needs no key and
 * no opt-in, racing for one does.
 *
 * Every row says its rank and time in text, the player's own row carries a word besides its tint,
 * and every control is a button the keyboard, a gamepad and touch reach (`useMenuFocus`).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useMenuFocus } from '../../hooks/useMenuFocus';
import { formatLaunchHour, formatNumber } from '../../i18n/format';
import { registerEnglish, type PlainKey } from '../../i18n/i18n';
import { league } from '../../i18n/en/lazy/league';
import { mapLabel } from '../../i18n/mapLabel';
import { useT } from '../../i18n/useT';
import { dailyDateKey, dailyRiverFor, type DailyRiver } from '../../systems/daily/dailyRiver';
import { formatRaceTimeMs } from '../../systems/ghost/raceTimeFormat';
import { playerVehiclesForMap } from '../../systems/journey/vehicleAccess';
import type { LeagueResult } from '../../systems/league/leagueApi';
import { fetchBoard, fetchRival, fetchRiver, fetchRivers, loadLeagueRival } from '../../systems/league/leagueBoards';
import { parseRiverText } from '../../systems/map/userRiverImport';
import {
  LEAGUE_RIVER_BACKING_MAP,
  leagueBoardKey,
  parseLeagueBoardKey,
  type LeagueBoard,
  type LeagueBoardReply,
  type LeagueEntry,
  type LeagueRiverSummary,
} from '../../systems/runRecord/leagueContract';
import { assistBits } from '../../systems/settings/access';
import { getLiveAssists } from '../../systems/settings/accessRuntime';
import { wallClockEpochMs } from '../../utils/wallClock';
import { isVehicleKind, type VehicleKind } from '../../vehicles/vehicleKind';
import { VEHICLES } from '../../vehicles/registry';
import type { StartRun } from '../useGamePhase';
import { raceDaily, raceRiver } from './leagueStarts';
import { leagueRunState } from './runStateText';
import { useLeagueClockReady, useLeagueDevice, useLeagueRuns } from './useLeague';
import '../../styles/league.css';

registerEnglish(league);

const DAY_MS = 24 * 60 * 60 * 1000;
type Tab = 'today' | 'yesterday' | 'rivers';
const TABS = [
  ['today', 'league.tab.today'],
  ['yesterday', 'league.tab.yesterday'],
  ['rivers', 'league.tab.rivers'],
] as const satisfies readonly (readonly [Tab, PlainKey])[];

/** A GET as render state; asks again when `ask` changes identity. */
function useReply<T>(ask: (() => Promise<LeagueResult<T>>) | null): LeagueResult<T> | null {
  const [reply, setReply] = useState<{ ask: unknown; result: LeagueResult<T> } | null>(null);
  useEffect(() => {
    if (!ask) return undefined;
    let live = true;
    void ask().then((result) => live && setReply({ ask, result }));
    return () => {
      live = false;
    };
  }, [ask]);
  return reply && reply.ask === ask ? reply.result : null;
}

function BoardTable({ board, onRace, busy }: { board: LeagueBoardReply; onRace: ((entry: LeagueEntry) => void) | null; busy: boolean }) {
  const t = useT();
  const rows = board.mine ? [...board.entries, board.mine] : board.entries;
  if (rows.length === 0) return <p className="history-note">{t('league.board.empty')}</p>;
  return (
    <table className="history-table league-table">
      <thead>
        <tr>
          <th scope="col">{t('league.col.rank')}</th>
          <th scope="col">{t('league.col.name')}</th>
          <th scope="col">{t('league.col.time')}</th>
          <th scope="col">{t('league.col.ghost')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((entry) => (
          <tr key={entry.id} className={entry.mine ? 'is-mine' : undefined}>
            <td>{formatNumber(entry.rank)}</td>
            <td className="league-name">
              <bdi>{entry.name}</bdi>
              {entry.mine && ` (${t('league.you')})`}
            </td>
            <td>{formatRaceTimeMs(entry.timeMs)}</td>
            <td>
              {entry.ghost && !entry.mine && onRace ? (
                <button
                  type="button"
                  className="start-menu-mode-option"
                  disabled={busy}
                  onClick={() => onRace(entry)}
                  aria-label={t('league.raceEntryAria', { name: entry.name, rank: entry.rank })}
                >
                  {t('league.raceEntry')}
                </button>
              ) : (
                <span aria-hidden="true">–</span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

interface LeaguePanelProps {
  onClose: () => void;
  onStart: StartRun;
}

export default function LeaguePanel({ onClose, onStart }: LeaguePanelProps) {
  const t = useT();
  const panelRef = useRef<HTMLDivElement>(null);
  useMenuFocus(panelRef, { onBack: onClose });
  const device = useLeagueDevice();
  const ready = useLeagueClockReady();
  const runs = useLeagueRuns();
  const [tab, setTab] = useState<Tab>('today');
  const [vehiclePick, setVehiclePick] = useState<VehicleKind | null>(null);
  const [riverKey, setRiverKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PlainKey | null>(null);
  const [now] = useState(wallClockEpochMs);

  const daily: DailyRiver = dailyRiverFor(dailyDateKey(tab === 'yesterday' ? now - DAY_MS : now));
  const vehicles = playerVehiclesForMap(daily.mapId);
  const vehicle = vehiclePick && vehicles.includes(vehiclePick) ? vehiclePick : (vehicles[0] ?? 'runner');
  const dailyKey = leagueBoardKey({
    kind: 'daily',
    date: daily.dateKey,
    vehicle,
    assists: assistBits(getLiveAssists()),
    launchHour: daily.launchHour,
  });

  const rivers = useReply(tab === 'rivers' ? fetchRivers : null);
  const key = tab === 'rivers' ? riverKey : dailyKey;
  // A run of this device's settling is news for the board on screen.
  const settled = runs.map((run) => run.status?.state ?? run.refused ?? '').join();
  const askBoard = useCallback(() => {
    void settled;
    return fetchBoard(key!);
  }, [key, settled]);
  const board = useReply(key === null ? null : askBoard);

  const canRace = device !== null && ready && tab !== 'yesterday' && key !== null;

  /** Race this board, against `entry` or (none given) the time just above this device's own. */
  const race = async (entry?: LeagueEntry) => {
    const target = key === null ? null : parseLeagueBoardKey(key);
    if (!target || !isVehicleKind(target.vehicle)) return;
    setBusy(true);
    setError(null);
    const failed = (message: PlainKey) => {
      setBusy(false);
      setError(message);
    };
    const rival = entry ? { ok: true as const, value: { rival: entry } } : await fetchRival(key!);
    if (!rival.ok) return failed('league.error.offline');
    const river = target.kind === 'river' ? await downloadRiver(target) : null;
    if (target.kind === 'river' && !river) return failed('league.error.river');
    const mapId = river ? LEAGUE_RIVER_BACKING_MAP : daily.mapId;
    // First on the board, or nobody there yet: the run has no rival, only the clock.
    if (rival.value.rival && !(await loadLeagueRival(rival.value.rival.id, mapId))) return failed('league.error.ghost');
    setBusy(false);
    onClose();
    if (river) raceRiver(onStart, river, target.launchHour, target.vehicle);
    else raceDaily(onStart, daily, target.vehicle);
    return undefined;
  };

  const classLabel = (name: string): string => {
    const cls = parseLeagueBoardKey(name);
    if (!cls || !isVehicleKind(cls.vehicle)) return name;
    const text = t('league.class', { vehicle: t(VEHICLES[cls.vehicle].labelKey), hour: formatLaunchHour(cls.launchHour) });
    return cls.assists === 0 ? text : `${text} · ${t('league.assisted')}`;
  };

  return (
    <div className="settings-panel-overlay journey-overlay">
      <div className="journey-panel history-panel league-panel" role="dialog" aria-labelledby="league-heading" ref={panelRef}>
        <div className="journey-head">
          <h2 id="league-heading" className="journey-title">{t('league.title')}</h2>
          <p className="journey-lifetime">{device ? t('league.joinedAs', { name: device.name }) : t('league.boards.notJoined')}</p>
        </div>

        <div className="history-maps" role="radiogroup" aria-label={t('league.tabs')}>
          {TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={tab === id}
              className={`start-menu-mode-option${tab === id ? ' active' : ''}`}
              onClick={() => {
                setTab(id);
                setError(null);
              }}
            >
              {t(label)}
            </button>
          ))}
        </div>

        {tab === 'rivers' ? (
          <RiverList reply={rivers} picked={riverKey} onPick={setRiverKey} classLabel={classLabel} />
        ) : (
          <section className="journey-section" aria-labelledby="league-river">
            <h3 id="league-river" className="journey-section-title">
              {t('league.daily', { date: daily.dateKey, map: mapLabel(daily.mapId), hour: formatLaunchHour(daily.launchHour) })}
            </h3>
            {vehicles.length > 1 && (
              <div className="history-maps" role="radiogroup" aria-label={t('menu.vehicle')}>
                {vehicles.map((id) => (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={vehicle === id}
                    className={`start-menu-mode-option${vehicle === id ? ' active' : ''}`}
                    onClick={() => setVehiclePick(id)}
                  >
                    {t(VEHICLES[id].labelKey)}
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        {key !== null && (
          <section className="journey-section" aria-label={classLabel(key)} aria-live="polite" aria-busy={board === null}>
            <h3 className="journey-section-title">{classLabel(key)}</h3>
            {board === null ? (
              <p className="history-note">{t('league.loading')}</p>
            ) : board.ok ? (
              <>
                <p className="history-note">
                  {t('league.board.meta', { count: board.value.total, season: board.value.season })}
                </p>
                {board.value.state === 'frozen' && <p className="history-note">{t('league.board.frozen')}</p>}
                <BoardTable board={board.value} busy={busy} onRace={canRace ? (entry) => void race(entry) : null} />
              </>
            ) : (
              <p className="history-note" role="alert">{t('league.error.offline')}</p>
            )}
            {canRace && (
              <button type="button" className="start-menu-daily-btn" disabled={busy} onClick={() => void race()}>
                {t('league.raceNext')}
              </button>
            )}
          </section>
        )}
        {error && (
          <p className="history-note" role="alert">
            <span aria-hidden="true">⚠ </span>
            {t(error)}
          </p>
        )}

        {runs.length > 0 && (
          <section className="journey-section" aria-labelledby="league-runs">
            <h3 id="league-runs" className="journey-section-title">{t('league.runs')}</h3>
            <ul className="league-runs">
              {[...runs].reverse().map((run) => {
                const line = leagueRunState(t, run);
                return (
                  <li key={run.id}>
                    <span aria-hidden="true">{line.glyph} </span>
                    {formatRaceTimeMs(run.timeMs)} · {line.text}
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <div className="journey-footer">
          <button type="button" className="settings-panel-close-btn journey-close-btn" onClick={onClose}>
            {t('league.back')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The river a board names, from the service, checked as a stranger's file is; null when it is not that river. */
async function downloadRiver(board: Extract<LeagueBoard, { kind: 'river' }>) {
  const level = await fetchRiver(board.river);
  if (!level.ok) return null;
  try {
    const river = parseRiverText(JSON.stringify(level.value), `league-${board.river}`);
    return river.hash === board.river ? river : null;
  } catch {
    return null;
  }
}

interface RiverListProps {
  reply: LeagueResult<{ rivers: LeagueRiverSummary[] }> | null;
  picked: string | null;
  onPick: (key: string) => void;
  classLabel: (key: string) => string;
}

function RiverList({ reply, picked, onPick, classLabel }: RiverListProps) {
  const t = useT();
  if (reply === null) return <p className="history-note" role="status">{t('league.loading')}</p>;
  if (!reply.ok) return <p className="history-note" role="alert">{t('league.error.offline')}</p>;
  if (reply.value.rivers.length === 0) return <p className="history-note">{t('league.rivers.empty')}</p>;
  return (
    <ul className="league-rivers">
      {reply.value.rivers.map((river) => (
        <li key={river.river}>
          <span className="history-strong">
            <bdi>{river.name}</bdi>
          </span>{' '}
          <span className="history-note">{t('league.rivers.entries', { count: river.entries })}</span>
          <div className="history-maps" role="radiogroup" aria-label={river.name}>
            {river.boards.map(({ board }) => (
              <button
                key={board}
                type="button"
                role="radio"
                aria-checked={picked === board}
                className={`start-menu-mode-option${picked === board ? ' active' : ''}`}
                onClick={() => onPick(board)}
              >
                {classLabel(board)}
              </button>
            ))}
          </div>
        </li>
      ))}
    </ul>
  );
}
