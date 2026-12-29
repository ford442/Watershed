import React from 'react';
import MenuFocusScope from '../MenuFocusScope';
import { isRaceRun } from '../../input/fixedClock';
import { getJourneyResultsSummary } from '../../systems/journey/runSession';
import { useT } from '../../i18n/useT';
import { formatLaunchHour, formatNumber, formatPercent } from '../../i18n/format';
import { HudText, selectHighScoreText, selectScoreText, selectTopSpeedText } from './HudText';
import { RunResultsPanel } from './lazyPanels';

interface JourneyCompleteOverlayProps {
  visible: boolean;
  isNewHighScore: boolean;
  isFinalMap: boolean;
  ghostBestScore: number;
  mapLabel?: string | undefined;
  continueLabel?: string | undefined;
  onLoopMap?: (() => void) | undefined;
  onContinueJourney?: (() => void) | undefined;
  onReturnToMenu?: (() => void) | undefined;
}

export function JourneyCompleteOverlay({
  visible,
  isNewHighScore,
  isFinalMap,
  ghostBestScore,
  mapLabel,
  continueLabel,
  onLoopMap,
  onContinueJourney,
  onReturnToMenu,
}: JourneyCompleteOverlayProps) {
  const t = useT();
  const title = isFinalMap ? t('hud.campaignComplete') : t('hud.journeyComplete');
  const journeyResults = getJourneyResultsSummary();
  return (
    <MenuFocusScope
      className={`hud-overlay journey-complete-overlay ${visible ? 'visible' : ''}`}
      onStart={onContinueJourney ?? onLoopMap}
    >
      <div className="hud-overlay__card">
        <div className="hud-overlay__title hud-overlay__title--complete">
          {title}
        </div>

        <div className="hud-overlay__map">
          {mapLabel ?? t('map.meander')}
        </div>

        <div className="hud-overlay__score">
          <span><HudText select={selectScoreText} /></span>
        </div>

        <div className="hud-overlay__line">
          {isNewHighScore ? (
            <span className="hud-overlay__new-best">{t('hud.newHighScore')}</span>
          ) : (
            <span>
              {t('hud.highScoreLabel')} <span className="hud-val--good"><HudText select={selectHighScoreText} /></span>
            </span>
          )}
        </div>

        <div className="hud-overlay__line hud-overlay__line--dim">
          {t('hud.topSpeedLabel')}{' '}
          <span className="hud-val--white">
            <HudText select={selectTopSpeedText} /> {t('unit.mps')}
          </span>
        </div>

        {journeyResults && (
          <div className="hud-overlay__stats">
            <div>
              {t('hud.statLaunchHour')}{' '}
              <span className="hud-val--amber">
                {formatLaunchHour(journeyResults.launchHour)}
              </span>
            </div>
            <div>
              {t('hud.statPeakWetness')}{' '}
              <span className="hud-val--sky">
                {formatPercent(journeyResults.peakWetness)}
              </span>
            </div>
            <div>
              {t('hud.statUprightDistance')}{' '}
              <span className="hud-val--good">
                {formatNumber(Math.round(journeyResults.uprightDistanceMeters))} {t('unit.m')}
              </span>
            </div>
            <div>
              {t('hud.statCaches')}{' '}
              <span className="hud-val--white">
                {journeyResults.cachesLost > 0
                  ? t('hud.cachesRecoveredLost', {
                      recovered: journeyResults.cachesRetrieved,
                      lost: journeyResults.cachesLost,
                    })
                  : t('hud.cachesRecovered', { recovered: journeyResults.cachesRetrieved })}
              </span>
            </div>
          </div>
        )}

        {isFinalMap && (
          <div className="hud-overlay__line hud-overlay__line--dim">
            {t('hud.ghostBestLabel')}{' '}
            <span className="hud-val--sky">
              {ghostBestScore > 0 ? formatNumber(Math.floor(ghostBestScore)) : '—'}
            </span>
          </div>
        )}

        <React.Suspense fallback={null}>
          <RunResultsPanel outcome="complete" />
        </React.Suspense>

        <div className="hud-overlay__actions">
          <button
            onClick={() => {
              onLoopMap?.();
            }}
            className="hud-btn"
          >
            {/* A race run again is a rematch, agreed in its room (src/race/), where this leads. */}
            {isRaceRun() ? t('race.rematch') : t('hud.retryMap')}
          </button>

          {onContinueJourney && (
            <button
              onClick={() => {
                onContinueJourney();
              }}
              className="hud-btn hud-btn--continue"
            >
              {continueLabel ?? t('hud.continue')}
            </button>
          )}

          {onReturnToMenu && (
            <button
              onClick={() => {
                onReturnToMenu();
              }}
              className="hud-btn hud-btn--ghost"
            >
              {t('hud.menu')}
            </button>
          )}
        </div>

        <p className="hud-overlay__hint">
          {onContinueJourney ? t('hud.completeHintContinue') : isRaceRun() ? t('race.completeHint') : t('hud.completeHintRetry')}
        </p>
      </div>
    </MenuFocusScope>
  );
}

export default JourneyCompleteOverlay;
