import React from 'react';
import MenuFocusScope from '../MenuFocusScope';
import { useT } from '../../i18n/useT';
import { HudText, selectHighScoreText, selectScoreText } from './HudText';
import { ExpeditionOverlay, RunResultsPanel } from './lazyPanels';

export function WipeoutOverlay({ onRespawn, expedition }: { onRespawn?: (() => void) | undefined; expedition: boolean }) {
  const t = useT();
  return (
    <MenuFocusScope className="hud-overlay" onStart={onRespawn}>
      <div className="hud-overlay__card">
        <div className="hud-overlay__title hud-overlay__title--wipeout">
          {t('hud.wipeout')}
        </div>

        <div className="hud-overlay__score">
          {t('hud.scoreLabel')} <span><HudText select={selectScoreText} /></span>
        </div>
        <div className="hud-overlay__line">
          {t('hud.highScoreLabel')} <span className="hud-val--good"><HudText select={selectHighScoreText} /></span>
        </div>

        <button
          onClick={onRespawn}
          className="hud-btn hud-btn--primary"
          autoFocus
        >
          {t('hud.respawn')}
        </button>

        <React.Suspense fallback={null}>
          {expedition ? <ExpeditionOverlay part="wipeout" /> : <RunResultsPanel outcome="wipeout" />}
        </React.Suspense>

        <p className="hud-overlay__hint">
          {t('hud.wipeoutHint')}
        </p>
      </div>
    </MenuFocusScope>
  );
}
