/**
 * pageRace.ts — this page's race room, and React's way to it (#671). It outlives every panel and
 * every run: a rematch is the same room, on the same line.
 */
import { useSyncExternalStore } from 'react';
import { currentRunRecordBuild } from '../experience/runRecordFile';
import { SIM_FINGERPRINT } from '../experience/simFingerprint.generated';
import { getLiveAssists } from '../systems/settings/accessRuntime';
import { buildKey } from './raceContract';
import { createRacePeer } from './racePeer';
import { resolveTerms } from './raceRiver';
import { createRaceSession, type RaceState } from './raceSession';

export const race = createRaceSession({
  now: () => performance.now(),
  build: buildKey(currentRunRecordBuild(SIM_FINGERPRINT)),
  page: { origin: window.location.origin, pathname: window.location.pathname },
  createPeer: createRacePeer,
  assists: getLiveAssists,
  resolve: resolveTerms,
});

// A closed tab says so; without this the friend waits out the silence.
window.addEventListener('pagehide', () => race.leave(true));

export const useRace = (): RaceState => useSyncExternalStore(race.subscribe, race.getState);
