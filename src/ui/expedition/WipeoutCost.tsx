/** WipeoutCost.tsx — on the wipeout screen: what this one was paid with, and what is left. */
import { formatPercent } from '../../i18n/format';
import { useT } from '../../i18n/useT';
import { RESERVES } from '../../systems/expedition/expeditionTables';
import { clockText } from './reserveGrades';
import { useExpeditionView } from './useExpeditionView';

export function WipeoutCost() {
  const t = useT();
  const { charged, warmth, time } = useExpeditionView();
  // Under the non-lethal assist a wipeout costs nothing.
  if (!charged) return null;
  return (
    <div className="hud-overlay__line xp-cost" role="status">
      <p>
        {charged === 'cache'
          ? t('expedition.wipeout.cache')
          : t('expedition.wipeout.reserves', { warmth: formatPercent(RESERVES.warmth.wipeout), time: RESERVES.time.wipeout })}
      </p>
      <p>{t('expedition.wipeout.left', { warmth: formatPercent(warmth), time: clockText(time) })}</p>
    </div>
  );
}
