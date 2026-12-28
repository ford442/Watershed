/**
 * RaceButton — start this river as a league run (#660 C). Nothing at all for a device that has not
 * joined: league play is opt-in (Options → General → Ghost League).
 */
import { registerEnglish } from '../../i18n/i18n';
import { league } from '../../i18n/en/lazy/league';
import { useT } from '../../i18n/useT';
import { useLeagueClockReady, useLeagueDevice } from './useLeague';

registerEnglish(league);

interface RaceButtonProps {
  className: string;
  disabled: boolean;
  /** The river, for a list with a button per river. */
  river?: string;
  onRace: () => void;
}

export default function RaceButton({ className, disabled, river, onRace }: RaceButtonProps) {
  const t = useT();
  const joined = useLeagueDevice() !== null;
  const ready = useLeagueClockReady();
  if (!joined) return null;
  return (
    <button
      type="button"
      className={className}
      disabled={disabled || !ready}
      onClick={onRace}
      {...(river !== undefined && { 'aria-label': t('league.race.riverAria', { river }) })}
    >
      {river === undefined ? t('league.race.daily') : t('league.race.river')}
    </button>
  );
}
