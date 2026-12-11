/**
 * ChallengeCard — the StartMenu's "Challenge" (#578 D.2): a friend's river, launch hour,
 * weather and ghost, from a `#challenge=` link in the address or a `.wschallenge` file.
 *
 * Lazy (the decoder, fflate and the level validator ride this chunk, never the entry).
 * Everything it shows has been through `parseChallenge`, which refuses a ghost that did not run
 * the challenge's own hour, weather and vehicle; a refusal is worded here and nothing starts.
 * Racing makes the challenger's ghost this map's rival (the existing rival slot, judged against
 * the live run by `judgeStoredRival`) and starts a run on their river at their hour.
 *
 * Offline: a link is a fragment on the cached page; a file is read locally. No request is made.
 */
import React, { useEffect, useRef, useState } from 'react';
import { registerEnglish, type MessageKey } from '../i18n/i18n';
import { history } from '../i18n/en/lazy/history';
import { useT } from '../i18n/useT';
import { formatLaunchHour } from '../i18n/format';
import { mapLabel } from '../i18n/mapLabel';
import { isMapRegistryId } from '../maps/registry';
import { formatRaceTimeMs } from '../systems/ghost/raceTimeFormat';
import {
  ChallengeError,
  challengeFragment,
  decodeChallengePayload,
  parseChallengeFile,
  type Challenge,
  type ChallengeErrorCode,
} from '../systems/challenge/challengeShare';
import type { MapRegistryId } from '../maps/registry';
import type { LoadoutId } from '../systems/survival';
import { setRivalGhost } from '../systems/persistence/PersistenceSystem';
import type { VehicleType } from '../experience/types';
import type { RunConditions } from '../systems/journey/runSessionTypes';
import { currentSearch } from '../config/queryFlags';
import { readFileText } from '../utils/readFileText';
import { createUserRiver, type UserRiver } from '../systems/map/userRiverSession';

registerEnglish(history);

const ERROR_KEYS = {
  malformed: 'challenge.error.malformed',
  version: 'challenge.error.version',
  'bad-river': 'challenge.error.river',
  'bad-ghost': 'challenge.error.ghost',
  'ghost-map': 'challenge.error.ghostMap',
  'ghost-hour': 'challenge.error.ghostHour',
  'ghost-conditions': 'challenge.error.ghostConditions',
  'ghost-vehicle': 'challenge.error.ghostVehicle',
  'ghost-assisted': 'challenge.error.ghostAssisted',
  'ghost-unverified': 'challenge.error.ghostUnverified',
} as const satisfies Record<ChallengeErrorCode, MessageKey>;

type ErrorKey = (typeof ERROR_KEYS)[ChallengeErrorCode];

/** The challenge's river as a playable one, id-ed by its content so its bests are its own. */
export function riverOfChallenge(c: Challenge): UserRiver | undefined {
  if (!c.river) return undefined;
  const probe = createUserRiver('shared', c.river);
  return createUserRiver(`shared-${probe.hash}`, c.river);
}

export interface ChallengeCardProps {
  bootReady: boolean;
  /** The StartMenu's run start (the Daily River's path): the challenge's map, hour, weather, vehicle and river. */
  onStart: (
    mapId: MapRegistryId,
    options: {
      launchHour: number;
      placedCacheIds: string[];
      loadoutId: LoadoutId;
      journeyMode: 'single' | 'journey';
      vehicle?: VehicleType | null;
      conditions?: Partial<RunConditions>;
      userRiver?: UserRiver;
    },
  ) => void;
  /** The menu's gear pick, which a challenge does not set. */
  loadoutId: LoadoutId;
}

/** A weather step's label key, or null for a type the catalog does not name. */
const weatherKey = (weather: string): 'weather.clear' | 'weather.rain' | 'weather.storm' | 'weather.fog' | 'weather.snow' | null =>
  weather === 'clear' || weather === 'rain' || weather === 'storm' || weather === 'fog' || weather === 'snow'
    ? `weather.${weather}`
    : null;

export default function ChallengeCard({ bootReady, onStart, loadoutId }: ChallengeCardProps) {
  const t = useT();
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [error, setError] = useState<ErrorKey | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const fail = (err: unknown) => {
    setChallenge(null);
    // A payload that does not even decode is a plain Error from the codec: the same words as a damaged file.
    setError(err instanceof ChallengeError ? ERROR_KEYS[err.code] : 'challenge.error.malformed');
  };

  // The page's own `#challenge=` (at load, and when a link is pasted into the same tab).
  useEffect(() => {
    const read = () => {
      const payload = challengeFragment();
      if (!payload) return;
      try {
        setChallenge(decodeChallengePayload(payload));
        setError(null);
      } catch (err) {
        fail(err);
      }
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);

  const clearFragment = () => {
    if (challengeFragment()) window.history.replaceState({}, '', `${window.location.pathname}${currentSearch()}`);
  };

  const dismiss = () => {
    clearFragment();
    setChallenge(null);
    setError(null);
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      setChallenge(parseChallengeFile(await readFileText(file)));
      setError(null);
    } catch (err) {
      fail(err);
    }
  };

  const race = () => {
    if (!challenge) return;
    // Their ghost becomes this map's rival (the save's rival slot); judgeStoredRival still checks it against the live run.
    if (challenge.ghost) setRivalGhost(challenge.map, challenge.ghost);
    clearFragment();
    const userRiver = riverOfChallenge(challenge);
    onStart(challenge.map as MapRegistryId, {
      launchHour: challenge.launchHour,
      placedCacheIds: [],
      loadoutId,
      journeyMode: 'single',
      conditions: challenge.conditions,
      vehicle: challenge.vehicle,
      ...(userRiver ? { userRiver } : {}),
    });
  };

  const mapName = challenge ? (isMapRegistryId(challenge.map) ? mapLabel(challenge.map) : challenge.map) : '';
  const weather = challenge
    ? challenge.conditions.weatherScript
        .map((step) => {
          const key = weatherKey(step.weather);
          return key ? t(key) : step.weather;
        })
        .join(' → ')
    : '';

  return (
    <div
      className={challenge || error ? 'start-menu-daily start-menu-challenge' : 'start-menu-challenge-load'}
      aria-label={t('challenge.title')}
    >
      {challenge && (
        <>
          <div className="start-menu-daily-head">
            <span className="start-menu-map-select-label">{t('challenge.title')}</span>
            {challenge.name && <span className="start-menu-daily-date">{t('challenge.named', { name: challenge.name })}</span>}
          </div>
          <div className="start-menu-daily-title">
            {t('challenge.summary', { map: mapName, hour: formatLaunchHour(challenge.launchHour), weather })}
          </div>
          {challenge.river && (
            <p className="start-menu-map-hint">{t('challenge.river', { name: challenge.river.metadata?.name || mapName })}</p>
          )}
          <p className="start-menu-map-hint">
            {challenge.ghost ? t('challenge.ghost', { time: formatRaceTimeMs(challenge.ghost.timeMs) }) : t('challenge.noGhost')}
          </p>
          {challenge.ghost && <p className="start-menu-map-hint">{t('challenge.rivalNote')}</p>}
          <button type="button" className="start-menu-daily-btn" disabled={!bootReady} onClick={race}>
            {t('challenge.race')}
          </button>
          <button type="button" className="start-menu-settings-btn" onClick={dismiss}>
            {t('challenge.dismiss')}
          </button>
        </>
      )}
      {error && (
        <p className="start-menu-map-hint start-menu-challenge-error" role="alert">
          <span aria-hidden="true">⚠ </span>
          {t(error)}
        </p>
      )}
      <input
        ref={fileRef}
        type="file"
        accept=".wschallenge,application/json"
        className="start-menu-file-input"
        hidden
        tabIndex={-1}
        onChange={(e) => {
          void onFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      {!challenge && (
        <button
          type="button"
          className="start-menu-settings-btn"
          aria-label={t('challenge.load.aria')}
          onClick={() => fileRef.current?.click()}
        >
          {t('challenge.load')}
        </button>
      )}
    </div>
  );
}
