/**
 * ExpeditionPanel.tsx — the menu's way into an expedition (#684 B): the river's number, its day, how
 * deep this device has been, and the vehicle. A lazy chunk opened from the start menu.
 */
import './expeditionStrings';
import '../../styles/expedition.css';
import { useEffect, useRef, useState } from 'react';
import { resolveInitialVehicle } from '../../experience/hooks/useInnerExperience';
import { useMenuFocus } from '../../hooks/useMenuFocus';
import { formatLaunchHour, formatNumber } from '../../i18n/format';
import { useT } from '../../i18n/useT';
import { expeditionLaunch } from '../../systems/expedition/channelPlan';
import { getBestDepth, getRiverDepth } from '../../systems/expedition/expeditionLedger';
import { expeditionRuntime } from '../../systems/expedition/expeditionSimSystem';
import { playerVehiclesForMap } from '../../systems/journey/vehicleAccess';
import { launchWeatherOf } from '../../systems/weather/weatherScript';
import { expeditionRunKey } from '../../utils/runContext';
import { VEHICLES } from '../../vehicles/registry';
import type { VehicleKind } from '../../vehicles/vehicleKind';
import type { StartRun } from '../useGamePhase';
import { parseSeed, randomSeed } from './randomSeed';

interface ExpeditionPanelProps {
  bootReady: boolean;
  onStart: StartRun;
  onClose: () => void;
}

export default function ExpeditionPanel({ bootReady, onStart, onClose }: ExpeditionPanelProps) {
  const t = useT();
  const [text, setText] = useState(() => String(randomSeed()));
  const [vehicle, setVehicle] = useState<VehicleKind>(() => resolveInitialVehicle('expedition'));
  const [ready, setReady] = useState(expeditionRuntime.get() !== null);
  const panelRef = useRef<HTMLDivElement>(null);
  useMenuFocus(panelRef, { onBack: onClose });

  useEffect(() => {
    expeditionRuntime.load().then(
      () => setReady(true),
      (error: unknown) => console.warn('[Expedition] its chunk failed to load', error),
    );
  }, []);

  const seed = parseSeed(text);
  const key = expeditionRunKey(vehicle, seed ?? 0);
  const best = getBestDepth(key);
  const here = seed === null ? null : getRiverDepth(key);
  const day = seed === null ? null : expeditionLaunch(seed);
  const weather = launchWeatherOf(day?.conditions.weatherScript ?? []).type;

  const start = () => {
    if (seed !== null && bootReady && ready) onStart('expedition', { expedition: { seed }, vehicle });
  };

  return (
    <div className="journey-panel xp-panel" role="dialog" aria-labelledby="expedition-title" ref={panelRef}>
      <div className="journey-head">
        <h2 id="expedition-title" className="journey-title">{t('expedition.title')}</h2>
      </div>
      <p className="xp-panel__blurb">{t('expedition.blurb')}</p>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          start();
        }}
      >
        <div className="xp-panel__river">
          <label htmlFor="expedition-seed" className="start-menu-map-select-label">{t('expedition.river')}</label>
          <div className="xp-panel__seed">
            <input
              id="expedition-seed"
              className="xp-panel__input"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              value={text}
              aria-invalid={seed === null}
              aria-describedby="expedition-seed-hint"
              onChange={(e) => setText(e.target.value)}
            />
            <button type="button" className="journey-btn" onClick={() => setText(String(randomSeed()))}>
              {t('expedition.river.new')}
            </button>
          </div>
          <p id="expedition-seed-hint" className="start-menu-map-hint">{t('expedition.river.hint')}</p>
          {day && (
            <p className="xp-panel__day">
              {t('expedition.day', {
                hour: formatLaunchHour(day.launchHour),
                weather: t(`weather.${weather}`),
                temperature: formatNumber(Math.round(day.conditions.temperature)),
              })}
            </p>
          )}
        </div>

        <div role="radiogroup" aria-label={t('menu.vehicle')} className="start-menu-mode-select">
          <div className="start-menu-map-select-label">{t('menu.vehicle')}</div>
          <div className="start-menu-mode-options">
            {playerVehiclesForMap('expedition').map((kind) => (
              <button
                key={kind}
                type="button"
                role="radio"
                aria-checked={vehicle === kind}
                className={`start-menu-mode-option ${vehicle === kind ? 'active' : ''}`}
                onClick={() => setVehicle(kind)}
              >
                {t(VEHICLES[kind].labelKey)}
              </button>
            ))}
          </div>
        </div>

        <p className="xp-panel__best">
          {best ? t('expedition.best', { depth: best.depth, seed: String(best.seed) }) : t('expedition.best.none')}
          {here !== null && best && best.seed !== seed && <> {t('expedition.best.here', { depth: here })}</>}
        </p>

        <div className="journey-footer xp-panel__footer">
          <button type="button" className="journey-btn" onClick={onClose}>
            {t('expedition.back')}
          </button>
          <button type="submit" className="xp-panel__launch" disabled={seed === null || !bootReady || !ready} data-testid="expedition-launch">
            {t('expedition.launch')}
          </button>
        </div>
      </form>
    </div>
  );
}
