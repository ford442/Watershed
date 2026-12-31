import React, { Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { usePlayerBiome, useGameStore } from '../systems/GameState';
import MovementReadout from './MovementReadout';
import { VEHICLES } from '../vehicles/registry';
import { useHazardsUp } from '../hooks/useHazardsUp';
import { whenIdle } from '../utils/whenIdle';
import type { BiomeId } from '../configs/biomes';
import { useT } from '../i18n/useT';
import type { PlainKey } from '../i18n/i18n';
import { multiplierGrade } from '../systems/settings/access';
import { getRunAssistBits, subscribeAccess } from '../systems/settings/accessRuntime';
import { useSettingsStore } from '../systems/settings/useSettingsStore';
import { CaptionLayer, HazardBanner, JourneyCompleteChunk, JourneyCompleteOverlay, RaftModeHud, RunResultsChunk, WaterReadingHud, CoachHud, ExpeditionOverlay } from './hud/lazyPanels';
import {
  HudText,
  selectDistanceKmText,
  selectHighScoreText,
  selectScoreText,
  selectSpeedText,
  selectTopSpeedText,
} from './hud/HudText';
import { WipeoutOverlay } from './hud/WipeoutOverlay';
import { LaunchPopups } from './hud/LaunchPopups';
import { LoadoutBadgeLabel } from './hud/LoadoutBadgeLabel';
import { SurvivalBars } from './hud/SurvivalBars';
import { NativeStatusRow, WasmInitBanner, useHudNativeStatus } from './hud/NativeStatusViews';

/** HUD badge names for the biomes that have one (BIOME_HUD_LABELS' ids). */
const HUD_BIOME_KEYS: Partial<Record<BiomeId, PlainKey>> = {
  canyonSummer: 'biome.canyonSummer',
  canyonAutumn: 'biome.canyonAutumn',
  delta: 'biome.delta',
  slotCanyon: 'biome.slotCanyon',
  glacier: 'biome.glacier',
  glacialMelt: 'biome.glacialMelt',
  cavern: 'biome.cavern',
  lumberFlume: 'biome.lumberFlume',
  hydroDam: 'biome.hydroDam',
};

interface GameHUDProps {
  isWipeout?: boolean;
  onRespawn?: () => void;
  /** Default Enter action (continue when available, else retry). */
  onRestartJourney?: () => void;
  onLoopMap?: () => void;
  onContinueJourney?: (() => void) | undefined;
  onReturnToMenu?: (() => void) | undefined;
  mapLabel?: string;
  continueLabel?: string | undefined;
  /** Final-map journey summary — show ghost best when no continuation. */
  isFinalMap?: boolean;
  ghostBestScore?: number;
  /** The run is an expedition (#684): its reserves and forks on the HUD, its route in the results. */
  expedition?: boolean;
  onNewExpedition?: ((seed: number) => void) | undefined;
}

export const GameHUD: React.FC<GameHUDProps> = ({
  isWipeout = false,
  onRespawn,
  onRestartJourney,
  onLoopMap,
  onContinueJourney,
  onReturnToMenu,
  mapLabel,
  continueLabel,
  isFinalMap = false,
  ghostBestScore = 0,
  expedition = false,
  onNewExpedition,
}) => {
  const t = useT();
  // The latest `t` for the combo-flash effect, which outlives renders.
  const tRef = useRef(t);
  useEffect(
    () =>
      whenIdle(() => {
        RunResultsChunk.preload();
        JourneyCompleteChunk.preload();
      }),
    [],
  );
  const currentBiome = usePlayerBiome();
  const multiplier = useGameStore((s) => s.multiplier);
  const comboLabelKey = useGameStore((s) => s.comboLabelKey);
  const isNewHighScore = useGameStore((s) => s.score >= s.highScore && s.score > 0);
  const isJourneyComplete = useGameStore((s) => s.isJourneyComplete);
  const vehicleType = useGameStore((s) => s.vehicleType);
  const captionsOn = useSettingsStore((st) => st.captions && st._hasHydrated);
  const readWaterOn = useSettingsStore((st) => st.readWater && st._hasHydrated);
  const hazardsUp = useHazardsUp();
  // Sticky per run: turning an assist on mid-run marks the run there and then.
  const assisted = useSyncExternalStore(subscribeAccess, getRunAssistBits, getRunAssistBits) !== 0;

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const [comboFlash, setComboFlash] = useState('');
  const [overlayVisible, setOverlayVisible] = useState(false);
  const [native, setNative] = useHudNativeStatus();

  const biomeLabel = t(HUD_BIOME_KEYS[currentBiome] ?? 'biome.canyonSummer');

  useEffect(() => {
    if (!comboLabelKey) return;
    setComboFlash(tRef.current(comboLabelKey));
    const timeout = window.setTimeout(() => setComboFlash(''), 1200);
    return () => window.clearTimeout(timeout);
  }, [comboLabelKey]);

  useEffect(() => {
    if (isJourneyComplete) {
      const t = window.setTimeout(() => setOverlayVisible(true), 50);
      return () => window.clearTimeout(t);
    }
    setOverlayVisible(false);
  }, [isJourneyComplete]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isJourneyComplete && e.key === 'Enter') {
        onRestartJourney?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isJourneyComplete, onRestartJourney]);


  // Over the line is over: a tumble past it does not take the results away.
  if (isWipeout && !isJourneyComplete) {
    return <WipeoutOverlay onRespawn={onRespawn} expedition={expedition} />;
  }

  if (isJourneyComplete && expedition) {
    return (
      <Suspense fallback={null}>
        <ExpeditionOverlay part="results" onAgain={onLoopMap} onNewRiver={onNewExpedition} onReturnToMenu={onReturnToMenu} />
      </Suspense>
    );
  }

  if (isJourneyComplete) {
    return (
      <Suspense fallback={null}>
        <JourneyCompleteOverlay
          visible={overlayVisible}
          isNewHighScore={isNewHighScore}
          isFinalMap={isFinalMap}
          ghostBestScore={ghostBestScore}
          mapLabel={mapLabel}
          continueLabel={continueLabel}
          onLoopMap={onLoopMap}
          onContinueJourney={onContinueJourney}
          onReturnToMenu={onReturnToMenu}
        />
      </Suspense>
    );
  }

  const multiplierTier = multiplierGrade(multiplier);
  const multiplierColor =
    multiplierTier === 'bad'
      ? 'var(--a11y-bad, #ef4444)'
      : multiplierTier === 'warn'
        ? 'var(--a11y-warn, #fbbf24)'
        : 'var(--a11y-neutral, #f8fafc)';

  return (
    <>
      <WasmInitBanner native={native} onDismiss={() => setNative((prev) => ({ ...prev, dismissed: true }))} />
      <div className={expedition ? 'hud-biome hud-biome--expedition' : 'hud-biome'}>
        <div>{biomeLabel}</div>
        {assisted && (
          <div className="hud-assisted-badge" data-testid="hud-assisted">
            {t('hud.assisted')}
          </div>
        )}
        <div className="survival-loadout-badge">
          {t('hud.loadoutBadge')} <LoadoutBadgeLabel />
        </div>
      </div>

      <MovementReadout />

      <div className="hud-readout" data-testid="hud-readout">
        <div className="hud-readout__speed"><HudText select={selectSpeedText} /> <span className="hud-readout__unit">{t('unit.mps')}</span></div>
        <div className="hud-readout__distance"><HudText select={selectDistanceKmText} /> <span className="hud-readout__unit">{t('unit.km')}</span></div>
        <div className="hud-readout__label">{t('hud.scoreReadout')}</div>
        <div className="hud-readout__score"><HudText select={selectScoreText} /></div>
      </div>

      {multiplier > 1 && (
        <div
          className="hud-multiplier"
          style={{
            color: multiplierColor,
            fontSize: multiplier >= 7 ? '3rem' : '2.25rem',
            textShadow: multiplier >= 3 ? '0 0 18px rgba(251,191,36,0.35)' : '0 0 12px rgba(255,255,255,0.2)',
          }}
        >
          ×{multiplier}
        </div>
      )}

      {comboFlash && (
        <div
          className="hud-combo"
          style={{
            color: 'var(--a11y-warn, #fbbf24)',
            fontSize: '1.1rem',
            textShadow: '0 0 12px rgba(251,191,36,0.6)',
          }}
        >
          {comboFlash}
        </div>
      )}

      <LaunchPopups />

      {expedition && (
        <Suspense fallback={null}>
          <ExpeditionOverlay part="hud" />
        </Suspense>
      )}

      <div className="hud-best">
        {t('hud.bestLabel')} <strong><HudText select={selectHighScoreText} /></strong>
        <span className="hud-best__top">
          {t('hud.topLabel')} <HudText select={selectTopSpeedText} /> {t('unit.mps')}
        </span>
      </div>

      <NativeStatusRow native={native} />

      {VEHICLES[vehicleType].hud === 'survival' && <SurvivalBars />}
      {VEHICLES[vehicleType].swims && (
        <React.Suspense fallback={null}>
          <RaftModeHud />
        </React.Suspense>
      )}

      {readWaterOn && (
        <React.Suspense fallback={null}>
          <WaterReadingHud />
        </React.Suspense>
      )}

      {captionsOn && (
        <React.Suspense fallback={null}>
          <CaptionLayer />
        </React.Suspense>
      )}
      {hazardsUp && (
        <React.Suspense fallback={null}>
          <HazardBanner />
        </React.Suspense>
      )}
      <React.Suspense fallback={null}>
        <CoachHud />
      </React.Suspense>
    </>
  );
};

export default GameHUD;
