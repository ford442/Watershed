/**
 * raceRoom — the race room's chunk (#671, raceRoomChunk.ts): the room over the menu and over the
 * run (`RaceRoom`), its part of the scene (`RaceStage`) and of the results (`RaceResults`).
 *
 * This component is where the room and the page's own phases meet: a race that starts loading
 * starts a run, a run that ends or is left leads back to the lobby, and the friend hears of both.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { currentHash } from '../config/queryFlags';
import { registerEnglish } from '../i18n/i18n';
import { race as raceEnglish } from '../i18n/en/lazy/race';
import { isRaceRun } from '../input/fixedClock';
import { useGameStore } from '../systems/GameState';
import { subscribeAccess } from '../systems/settings/accessRuntime';
import { isMapRegistryId } from '../maps/registry';
import type { GamePhaseState } from '../ui/useGamePhase';
import { handOver, onHandOver } from './answerHandoff';
import { race, useRace } from './pageRace';
import { raceFragment } from './raceLink';
import { RaceHud } from './RaceHud';
import { pickOf, RaceLobby, setRiver } from './RaceLobby';
import { raceableMap, startOptionsFor } from './raceRiver';
import '../styles/race.css';

registerEnglish(raceEnglish);

export { RaceStage } from './RaceStage';
export { RaceResults } from './RaceResults';

/** The race link the page was opened with, once: a reload is not another try at a room that is gone. */
function takeRaceLink(): string | null {
  const link = raceFragment(currentHash());
  if (link !== null) window.history.replaceState(null, '', '#');
  return link;
}

/** Links that reach this page: in its address, or from another tab of the game. True: the answer in the address went to one. */
function useRaceLinks(): boolean {
  const [handedOver, setHandedOver] = useState(false);
  useEffect(() => {
    const take = () => {
      const link = takeRaceLink();
      if (link === null) return;
      if (race.awaits(link)) race.open(link);
      else if (race.isAnswer(link)) void handOver(link).then((taken) => (taken ? setHandedOver(true) : race.open(link)));
      else race.open(link);
    };
    take();
    window.addEventListener('hashchange', take);
    const stop = onHandOver(race.awaits, race.open);
    return () => {
      window.removeEventListener('hashchange', take);
      stop();
    };
  }, []);
  return handedOver;
}

interface RaceRoomProps {
  game: GamePhaseState;
  /** The engine is up: a run can be started. */
  bootReady: boolean;
}

export function RaceRoom({ game, bootReady }: RaceRoomProps) {
  const state = useRace();
  const { phase: roomPhase, terms, river, vehicle, race: raceNumber } = state;
  const { phase, handleStart, handleReturnToMenu, closeRace, selectedMapId } = game;
  const handedOver = useRaceLinks();
  const isWipeout = useGameStore((s) => s.isWipeout);

  // A room starts on the river the menu was on.
  useEffect(() => {
    if (!terms && state.role !== 'guest') setRiver({ kind: 'map', mapId: raceableMap(selectedMapId) });
  }, [selectedMapId, state.role, terms]);

  // Assists are part of the terms: the host's are sent again, the guest's judged again.
  useEffect(
    () =>
      subscribeAccess(() => {
        const pick = race.termsAreStale() ? pickOf(race.getState()) : null;
        if (pick) setRiver(pick);
        else race.assistsChanged();
      }),
    [],
  );

  const started = useRef(0);
  useEffect(() => {
    if (roomPhase !== 'loading' || started.current === raceNumber) return;
    if (!terms || !isMapRegistryId(terms.mapId)) return;
    started.current = raceNumber;
    handleStart(terms.mapId, startOptionsFor(terms, river, vehicle));
  }, [handleStart, raceNumber, river, roomPhase, terms, vehicle]);

  const inRace = phase !== 'menu' && isRaceRun();
  const wasInRace = useRef(false);
  useEffect(() => {
    if (wasInRace.current && phase === 'menu') race.returned();
    wasInRace.current = inRace;
  }, [inRace, phase]);

  // The start fell through (a river that did not load, a friend who left): there is no race to be in.
  const startIsOff = inRace && (roomPhase === 'lobby' || roomPhase === 'idle');
  useEffect(() => {
    if (startIsOff) handleReturnToMenu();
  }, [handleReturnToMenu, startIsOff]);

  useEffect(() => {
    if (inRace) race.standing(phase === 'paused' ? 'paused' : isWipeout ? 'wipeout' : 'racing');
  }, [inRace, isWipeout, phase, roomPhase]);

  const close = useCallback(() => {
    race.leave();
    closeRace();
  }, [closeRace]);

  if (inRace) return <RaceHud paused={phase === 'paused'} />;
  if (phase !== 'menu' || game.settingsOpen) return null;
  return <RaceLobby handedOver={handedOver} bootReady={bootReady} onOpenOptions={() => game.setSettingsOpen(true)} onClose={close} />;
}
