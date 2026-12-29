/**
 * RaceLobby — the room as a screen, in the start menu's place (#671): the river and the invite
 * while it is empty, vehicles and READY once the friend is in it.
 *
 * Every control is one the keyboard, a gamepad and touch reach (`useMenuFocus`), and every state
 * is said in words.
 */
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useMenuFocus } from '../hooks/useMenuFocus';
import { formatLaunchHour } from '../i18n/format';
import { mapLabel } from '../i18n/mapLabel';
import { useT } from '../i18n/useT';
import { listMapsForMenu } from '../maps/campaign';
import { isMapRegistryId } from '../maps/registry';
import { dailyRiverFor } from '../systems/daily/dailyRiver';
import { playerVehiclesForMap } from '../systems/journey/vehicleAccess';
import { listSavedRivers } from '../systems/map/userRiverImport';
import { getLiveAssists } from '../systems/settings/accessRuntime';
import { leagueChunks } from '../ui/league/leagueChunks';
import { VEHICLES } from '../vehicles/registry';
import { race, useRace } from './pageRace';
import { hasBoard, wantsTheBoard, wantTheBoard } from './raceLeague';
import { PasteLink, SendLink } from './RaceLinks';
import { termsFor, type RiverPick } from './raceRiver';
import type { RaceState } from './raceSession';
import { PROBLEM, refusalKey, resultLine, riverName } from './raceText';

/** What the terms were picked as: a rematch, or an assist changed since, picks the same again. */
export function pickOf({ terms, river }: Pick<RaceState, 'terms' | 'river'>): RiverPick | null {
  if (!terms) return null;
  if (river) return { kind: 'river', river };
  if (terms.conditions.dailyKey) return { kind: 'daily', daily: dailyRiverFor(terms.conditions.dailyKey) };
  return isMapRegistryId(terms.mapId) ? { kind: 'map', mapId: terms.mapId } : null;
}

export const setRiver = (pick: RiverPick): void => {
  const { terms, river } = termsFor(pick, getLiveAssists());
  race.setTerms(terms, river);
};

const pickId = (pick: RiverPick): string => (pick.kind === 'map' ? pick.mapId : pick.kind === 'daily' ? 'daily' : `river:${pick.river.hash}`);

/** The host's choice of river: Today's River, the menu's maps, the player's own. */
function RiverPicker() {
  const t = useT();
  const { terms, river } = useRace();
  const saved = useMemo(() => listSavedRivers(), []);
  const now = pickOf({ terms, river });
  const picks: { pick: RiverPick; label: string }[] = [
    { pick: { kind: 'daily', daily: dailyRiverFor() }, label: t('race.river.daily') },
    ...listMapsForMenu().map(({ id }) => ({ pick: { kind: 'map' as const, mapId: id }, label: mapLabel(id) })),
    // A friend's river, from a room this player was the guest in, can be raced again without saving it.
    ...[...(river && !saved.some((it) => it.hash === river.hash) ? [river] : []), ...saved].map((it) => ({
      pick: { kind: 'river' as const, river: it },
      label: it.label,
    })),
  ];
  return (
    <div className="history-maps" role="radiogroup" aria-label={t('race.river.pick')}>
      {picks.map(({ pick, label }) => {
        const on = now !== null && pickId(now) === pickId(pick);
        return (
          <button
            key={pickId(pick)}
            type="button"
            role="radio"
            aria-checked={on}
            className={`start-menu-mode-option ${on ? 'active' : ''}`}
            onClick={() => setRiver(pick)}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

function VehiclePicker() {
  const t = useT();
  const { terms, vehicle } = useRace();
  const mapId = terms && isMapRegistryId(terms.mapId) ? terms.mapId : null;
  const offered = useMemo(() => (mapId ? playerVehiclesForMap(mapId) : []), [mapId]);
  useEffect(() => {
    if (offered[0] && !offered.includes(vehicle)) race.pickVehicle(offered[0]);
  }, [offered, vehicle]);
  return (
    <div className="history-maps" role="radiogroup" aria-label={t('race.vehicle')}>
      {offered.map((kind) => (
        <button
          key={kind}
          type="button"
          role="radio"
          aria-checked={kind === vehicle}
          className={`start-menu-mode-option ${kind === vehicle ? 'active' : ''}`}
          onClick={() => race.pickVehicle(kind)}
        >
          {t(VEHICLES[kind].labelKey)}
        </button>
      ))}
    </div>
  );
}

/** Nobody here yet: join the invite that was opened, or make one. */
function EmptyRoom({ state }: { state: RaceState }) {
  const t = useT();
  if (state.invite) {
    return (
      <section className="journey-section" aria-labelledby="race-join">
        <h3 id="race-join" className="journey-section-title">{t('race.join.title')}</h3>
        <p className="history-line">{t('race.join.line')}</p>
        <button type="button" className="start-menu-start-btn" autoFocus onClick={race.join}>{t('race.join')}</button>
      </section>
    );
  }
  return (
    <>
      <section className="journey-section" aria-labelledby="race-river">
        <h3 id="race-river" className="journey-section-title">{t('race.river')}</h3>
        <RiverPicker />
        <button
          type="button"
          className="start-menu-start-btn"
          disabled={!state.terms}
          onClick={() => {
            // As the menu stands now: the hour and the weather may have been picked since.
            const pick = pickOf(state);
            if (pick) setRiver(pick);
            race.invite();
          }}
        >
          {t('race.invite.make')}
        </button>
      </section>
      <section className="journey-section" aria-labelledby="race-paste">
        <h3 id="race-paste" className="journey-section-title">{t('race.paste.title')}</h3>
        <PasteLink onOpen={race.open} />
      </section>
    </>
  );
}

function Together({ state, bootReady }: { state: RaceState; bootReady: boolean }) {
  const t = useT();
  const { terms, river, friend, ready, refusal, role } = state;
  const [forBoard, setForBoard] = useState(wantsTheBoard);
  return (
    <>
      <section className="journey-section" aria-labelledby="race-river">
        <h3 id="race-river" className="journey-section-title">{t('race.river')}</h3>
        {role === 'host' && <RiverPicker />}
        <p className="history-line" aria-live="polite" data-testid="race-river">
          {terms ? t('race.river.line', { river: riverName(t, terms, river), hour: formatLaunchHour(terms.launchHour) }) : t('race.river.waiting')}
        </p>
      </section>
      <section className="journey-section" aria-labelledby="race-vehicle">
        <h3 id="race-vehicle" className="journey-section-title">{t('race.vehicle')}</h3>
        <VehiclePicker />
        <p className="history-line" role="status" data-testid="race-friend" data-ready={friend?.ready ?? false}>
          <span className="history-strong">{t('race.friend')}: </span>
          {friend
            ? t(friend.ready ? 'race.friend.ready' : 'race.friend.picking', { vehicle: t(VEHICLES[friend.vehicle].labelKey) })
            : t('race.friend.away')}
        </p>
      </section>
      {refusal && (
        <p className="journey-notice race-refused" role="alert" data-testid="race-refusal" data-reason={refusal.reason}>
          <span aria-hidden="true">✖ </span>
          {t(refusalKey(refusal))}
        </p>
      )}
      {leagueChunks && terms && hasBoard(terms) && (
        <Suspense fallback={null}>
          <leagueChunks.FriendRaceBox.Component
            checked={forBoard}
            onChange={(on) => {
              wantTheBoard(on);
              setForBoard(on);
            }}
          />
        </Suspense>
      )}
      <button
        type="button"
        className={`start-menu-start-btn race-ready ${ready ? 'is-ready' : ''}`}
        aria-pressed={ready}
        disabled={!bootReady || !terms || refusal !== null}
        onClick={() => race.setReady(!ready)}
      >
        <span aria-hidden="true">{ready ? '✓ ' : ''}</span>
        {t('race.ready')}
      </button>
      <p className="history-note">{t(bootReady ? 'race.ready.hint' : 'menu.preparing')}</p>
    </>
  );
}

interface RaceLobbyProps {
  /** This page's answer was taken by the tab that holds the room. */
  handedOver: boolean;
  bootReady: boolean;
  onOpenOptions: () => void;
  /** Leave the screen, and the room with it. */
  onClose: () => void;
}

export function RaceLobby({ handedOver, bootReady, onOpenOptions, onClose }: RaceLobbyProps) {
  const t = useT();
  const state = useRace();
  const panelRef = useRef<HTMLDivElement>(null);
  useMenuFocus(panelRef, { onBack: onClose });
  const { phase, link, problem } = state;
  const alone = phase === 'idle' || phase === 'inviting' || phase === 'answering';
  const last = state.race > 0 ? resultLine(t, state) : null;

  return (
    <div className="settings-panel-overlay journey-overlay">
      <div className="journey-panel history-panel race-lobby" role="dialog" aria-labelledby="race-title" data-phase={phase} ref={panelRef}>
        <div className="journey-head">
          <h2 id="race-title" className="journey-title">{t('race.title')}</h2>
          {phase === 'lobby' && (
            <p className="journey-lifetime" role="status">
              <span aria-hidden="true">{state.line === 'quiet' ? '▲ ' : '● '}</span>
              {t(state.line === 'quiet' ? 'race.hud.quiet' : 'race.connected')}
            </p>
          )}
        </div>

        {problem && (
          <p className="journey-notice race-refused" role="alert" data-testid="race-problem" data-problem={problem}>
            <span aria-hidden="true">✖ </span>
            {t(PROBLEM[problem])}
          </p>
        )}
        {handedOver && <p className="journey-notice" role="status">{t('race.handedOver')}</p>}
        {last && (
          <p className="journey-notice" data-testid="race-last">
            <span className="history-strong">{t('race.last.title')}: </span>
            {last}
          </p>
        )}

        {phase === 'idle' && !handedOver && <p className="history-note race-intro">{t('race.intro')}</p>}
        {phase === 'idle' && !handedOver && <EmptyRoom state={state} />}

        {phase === 'inviting' && (
          <section className="journey-section" aria-labelledby="race-invite">
            <h3 id="race-invite" className="journey-section-title">{t('race.invite.title')}</h3>
            <SendLink link={link} label={t('race.invite.link')} qrLabel={t('race.invite.qr')}>{t('race.invite.send')}</SendLink>
            {link && (
              <>
                <p className="history-line">{t('race.invite.answer')}</p>
                <PasteLink onOpen={race.open} />
              </>
            )}
          </section>
        )}

        {phase === 'answering' && (
          <section className="journey-section" aria-labelledby="race-answer">
            <h3 id="race-answer" className="journey-section-title">{t('race.answer.title')}</h3>
            <SendLink link={link} label={t('race.answer.link')} qrLabel={t('race.answer.qr')}>{t('race.answer.send')}</SendLink>
          </section>
        )}

        {phase === 'lobby' && <Together state={state} bootReady={bootReady} />}
        {phase === 'loading' && <p className="history-line" role="status">{t('race.hud.loading')}</p>}

        {alone && <p className="history-note">{t('race.privacy')}</p>}

        <div className="journey-footer race-footer">
          <button type="button" className="journey-btn" onClick={onOpenOptions}>{t('race.options')}</button>
          <button type="button" className="journey-btn" onClick={onClose}>
            {t(phase === 'idle' ? 'race.back' : 'race.leave')}
          </button>
        </div>
      </div>
    </div>
  );
}
