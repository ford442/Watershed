/**
 * FriendRaceBox — the race lobby's box for a race that is also submitted for the board (#671).
 * Nothing for a device that has not joined, and unticked until the player ticks it: only runs a
 * player starts for the board are sent (docs/reference/LEAGUE_PRIVACY.md).
 */
import { registerEnglish } from '../../i18n/i18n';
import { league } from '../../i18n/en/lazy/league';
import { useT } from '../../i18n/useT';
import { useLeagueClockReady, useLeagueDevice } from './useLeague';
import '../../styles/league.css';

registerEnglish(league);

export default function FriendRaceBox({ checked, onChange }: { checked: boolean; onChange: (on: boolean) => void }) {
  const t = useT();
  const joined = useLeagueDevice() !== null;
  const ready = useLeagueClockReady();
  if (!joined) return null;
  return (
    <label className="league-friend-race">
      <input type="checkbox" checked={checked} disabled={!ready} onChange={(e) => onChange(e.target.checked)} />
      {t('league.race.friend')}
    </label>
  );
}
