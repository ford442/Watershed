/**
 * ExpeditionResults.tsx — the end of an expedition (#684 B): how deep, why it ended, whether that is
 * the deepest yet, and the route as a line that branches. It takes the place of the campaign's
 * results: an expedition has no finish line, no splits and no next map.
 */
import { useState } from 'react';
import MenuFocusScope from '../../components/MenuFocusScope';
import { formatFixed, formatNumber } from '../../i18n/format';
import { useT } from '../../i18n/useT';
import { RouteLine } from './RouteLine';
import { getForkReadout } from './forkReadout';
import { randomSeed } from './randomSeed';
import { useExpeditionView } from './useExpeditionView';

export interface ExpeditionResultsProps {
  onAgain?: (() => void) | undefined;
  onNewRiver?: ((seed: number) => void) | undefined;
  onReturnToMenu?: (() => void) | undefined;
}

export function ExpeditionResults({ onAgain, onNewRiver, onReturnToMenu }: ExpeditionResultsProps) {
  const t = useT();
  const view = useExpeditionView();
  // As the run ended: the stage goes on measuring under this screen.
  const [{ metres, best }] = useState(getForkReadout);
  const { reaches, depth } = view;
  const last = reaches[reaches.length - 1];
  if (!last) return null;
  const progress = metres === null ? 1 : 1 - metres / last.length;
  const sum = (of: 'length' | 'drop') => reaches.reduce((total, reach) => total + reach[of] * (reach === last ? Math.max(0, progress) : 1), 0);
  const deepest = !best || depth > best.depth;
  return (
    <MenuFocusScope className="hud-overlay" onStart={onAgain}>
      <div className="hud-overlay__card xp-results" data-testid="expedition-results">
        <div className="hud-overlay__title hud-overlay__title--complete">{t('expedition.depth', { depth })}</div>
        {view.over && <div className="hud-overlay__line">{t(`expedition.over.${view.over}`)}</div>}
        <div className="hud-overlay__line">
          {deepest ? <span className="hud-overlay__new-best">{t('expedition.newBest')}</span> : <span>{t('expedition.was', { depth: best.depth })}</span>}
        </div>

        <RouteLine reaches={reaches} progress={progress} />

        <div className="hud-overlay__line hud-overlay__line--dim xp-results__facts">
          <span>{t('expedition.results.river', { seed: String(view.seed) })}</span>
          <span>{t('expedition.results.length', { km: formatFixed(sum('length') / 1000, 1) })}</span>
          <span>{t('expedition.results.drop', { metres: formatNumber(Math.round(sum('drop'))) })}</span>
          <span>{t('expedition.results.wipeouts', { count: view.wipeouts })}</span>
        </div>

        <div className="hud-overlay__actions">
          {onAgain && (
            <button type="button" className="hud-btn" onClick={onAgain}>
              {t('expedition.again')}
            </button>
          )}
          {onNewRiver && (
            <button type="button" className="hud-btn hud-btn--continue" onClick={() => onNewRiver(randomSeed())}>
              {t('expedition.new')}
            </button>
          )}
          {onReturnToMenu && (
            <button type="button" className="hud-btn hud-btn--ghost" onClick={onReturnToMenu}>
              {t('expedition.menu')}
            </button>
          )}
        </div>
        <p className="hud-overlay__hint">{t('expedition.hint')}</p>
      </div>
    </MenuFocusScope>
  );
}
