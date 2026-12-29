/**
 * FirstDescentMenu — the Start menu's two ways into the taught reach, from one
 * lazy chunk: the offer card (first launch, and the first time a vehicle is
 * picked) and the standing "First Descent" button.
 */
import { useSyncExternalStore } from 'react';
import './coachStrings';
import { useT } from '../../i18n/useT';
import { queryFlags } from '../../config/queryFlags';
import { isScriptedInputMode } from '../../input/scriptedRun';
import { FIRST_DESCENT_LAUNCH_HOUR, FIRST_DESCENT_MAP_ID } from '../../maps/first_descent';
import { getCoachMemory, markOfferAnswered, subscribeCoachMemory } from '../../systems/coach/coachStore';
import { getCompletedMaps, getLastMapId } from '../../systems/persistence/PersistenceSystem';
import { playerVehiclesForMap } from '../../systems/journey/vehicleAccess';
import { constantWeatherScript } from '../../systems/weather/weatherScript';
import { VEHICLES } from '../../vehicles/registry';
import type { VehicleKind } from '../../vehicles/vehicleKind';
import type { StartRun } from '../useGamePhase';

export interface FirstDescentMenuProps {
  slot: 'offer' | 'button';
  bootReady: boolean;
  /** The Start menu's vehicle pick; null for "River decides". */
  vehicle: VehicleKind | null;
  loadoutId: string;
  onStart: StartRun;
}

/** A profile that has not played: nothing finished, no map ever picked. */
function isFirstLaunch(offered: boolean): boolean {
  return !offered && getCompletedMaps().length === 0 && getLastMapId() == null;
}

export default function FirstDescentMenu({ slot, bootReady, vehicle, loadoutId, onStart }: FirstDescentMenuProps) {
  const t = useT();
  const memory = useSyncExternalStore(subscribeCoachMemory, getCoachMemory);
  const picked = vehicle && playerVehiclesForMap(FIRST_DESCENT_MAP_ID).includes(vehicle) ? vehicle : null;

  const start = (kind: VehicleKind) => {
    markOfferAnswered(kind);
    onStart(FIRST_DESCENT_MAP_ID, {
      vehicle: kind,
      journeyMode: 'single',
      launchHour: FIRST_DESCENT_LAUNCH_HOUR,
      conditions: { weatherScript: constantWeatherScript() },
      placedCacheIds: [],
      loadoutId,
    });
  };

  if (slot === 'button') {
    return (
      <button
        type="button"
        className="start-menu-settings-btn start-menu-descent-btn"
        disabled={!bootReady}
        onClick={() => start(picked ?? 'runner')}
        aria-label={t('coach.menu.buttonAria')}
      >
        {t('coach.menu.button')}
      </button>
    );
  }

  // A pixel-gate capture or a replay is not a player meeting the menu.
  if ((queryFlags().screenshot && !isScriptedInputMode()) || queryFlags().replay) return null;
  const firstLaunch = isFirstLaunch(memory.offered);
  const offer = picked && !memory.taught.includes(picked) ? picked : firstLaunch ? 'runner' : null;
  if (!offer) return null;

  return (
    <section className="start-menu-offer" aria-labelledby="start-menu-offer-title" data-vehicle={offer}>
      <h2 id="start-menu-offer-title" className="start-menu-offer-title">
        {firstLaunch && !picked
          ? t('coach.offer.firstTitle')
          : t('coach.offer.vehicleTitle', { vehicle: t(VEHICLES[offer].labelKey) })}
      </h2>
      <p className="start-menu-offer-body">{t('coach.offer.body')}</p>
      <div className="start-menu-offer-actions">
        <button type="button" className="start-menu-offer-take" disabled={!bootReady} onClick={() => start(offer)}>
          {t('coach.offer.take')}
        </button>
        <button type="button" className="start-menu-offer-skip" onClick={() => markOfferAnswered(offer)}>
          {t('coach.offer.skip')}
        </button>
      </div>
    </section>
  );
}
