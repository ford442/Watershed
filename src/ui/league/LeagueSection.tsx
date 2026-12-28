/**
 * Options → General → Ghost League (#660 C): join, change the name, leave. Off until the player
 * joins, and nothing is sent before that; what joining sends is said here, in short, and in full in
 * docs/reference/LEAGUE_PRIVACY.md.
 */
import { useState } from 'react';
import { registerEnglish, type PlainKey } from '../../i18n/i18n';
import { league } from '../../i18n/en/lazy/league';
import { useT } from '../../i18n/useT';
import { joinLeague } from '../../systems/league/leagueDevice';
import { leaveLeague } from '../../systems/league/leaveLeague';
import { LEAGUE_NAME_MAX } from '../../systems/runRecord/leagueContract';
import { useLeagueDevice, useLeavingLeague } from './useLeague';
import '../../styles/league.css';

registerEnglish(league);

type Notice = { tone: 'status' | 'alert'; key: PlainKey };

const JOIN_ERRORS: Partial<Record<string, PlainKey>> = {
  bad_name: 'league.join.badName',
  offline: 'league.join.offline',
  device_blocked: 'league.refused.device_blocked',
};

export default function LeagueSection() {
  const t = useT();
  const device = useLeagueDevice();
  const leaving = useLeavingLeague();
  const [name, setName] = useState(device?.name ?? '');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  const join = async () => {
    setBusy(true);
    const reply = await joinLeague(name);
    setBusy(false);
    if (reply.ok) {
      setName(reply.value.name);
      setNotice({ tone: 'status', key: device ? 'league.join.renamed' : 'league.join.done' });
    } else setNotice({ tone: 'alert', key: JOIN_ERRORS[reply.error] ?? 'league.join.failed' });
  };

  const leave = async () => {
    setConfirming(false);
    setBusy(true);
    const erased = await leaveLeague();
    setBusy(false);
    setName('');
    setNotice({ tone: 'status', key: erased ? 'league.leave.done' : 'league.leave.pending' });
  };

  return (
    <section className="settings-panel-section" aria-label={t('league.title')}>
      <h3 className="settings-panel-section-title">{t('league.title')}</h3>
      <p className="settings-panel-note">{device ? t('league.joinedAs', { name: device.name }) : t('league.off')}</p>
      <p className="settings-panel-note">{t('league.privacy')}</p>
      <form
        className="settings-panel-row"
        onSubmit={(e) => {
          e.preventDefault();
          void join();
        }}
      >
        <label className="settings-panel-label" htmlFor="league-name">
          {t('league.name')}
        </label>
        <input
          id="league-name"
          className="league-name-input"
          type="text"
          autoComplete="off"
          spellCheck={false}
          maxLength={LEAGUE_NAME_MAX}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit" className="settings-panel-quality-btn" disabled={busy || name.trim() === '' || name === device?.name}>
          {device ? t('league.rename') : t('league.join')}
        </button>
      </form>
      {device && !confirming && (
        <button type="button" className="settings-panel-quality-btn" disabled={busy} onClick={() => setConfirming(true)}>
          {t('league.leave')}
        </button>
      )}
      {device && confirming && (
        <div role="group" aria-label={t('league.leave')}>
          <p className="settings-panel-note">
            <span aria-hidden="true">⚠ </span>
            {t('league.leave.warn')}
          </p>
          <div className="settings-panel-row">
            <button type="button" className="settings-panel-quality-btn" onClick={() => void leave()}>
              {t('league.leave.confirm')}
            </button>
            <button type="button" className="settings-panel-quality-btn" onClick={() => setConfirming(false)}>
              {t('league.leave.cancel')}
            </button>
          </div>
        </div>
      )}
      {(notice || leaving) && (
        <p className="settings-panel-note" role={notice?.tone ?? 'status'}>
          {t(notice?.key ?? 'league.leave.pending')}
        </p>
      )}
    </section>
  );
}
