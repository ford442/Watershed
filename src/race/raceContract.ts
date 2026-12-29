/**
 * raceContract.ts — what two players have to have in common for a race to be one (#671).
 *
 * The host sends the terms: the river (a map and its revision, or a player's river and its level),
 * the seed, the launch hour, the day's weather, the assists and the build. The guest judges them
 * against its own page and refuses with a reason both screens show. Once both worlds are up, each
 * sends the key of the run it actually built (`runKey`), and the race starts only if they match:
 * the terms are what was meant, the key is what happened.
 *
 * Not in them: the vehicle (each player's own) and the graphics preset. A preset sets the water
 * window's grid, so two presets run on slightly different water; each run still verifies on its own.
 */
import type { MapDefinition } from '../maps/registry';
import { fnv1a32 } from '../math/hash';
import type { RunConditions } from '../systems/journey/runSessionTypes';
import { isRunConditionsShape } from '../systems/persistence/persistenceShape';
import type { RunRecordBuild, RunRecordSetup } from '../systems/runRecord/wsrunFile';
import { assistBits, type AssistSettings } from '../systems/settings/access';
import { canonicalJson } from '../utils/canonicalJson';

export interface RaceTerms {
  mapId: string;
  mapRevision: string;
  /** A player's river's content hash (its level travels beside the terms), or null on a map of the game. */
  river: string | null;
  seed: number;
  launchHour: number;
  conditions: RunConditions;
  /** `weatherHash(conditions)`. */
  weather: string;
  assists: number;
  /** The game-speed assist, exact: the bits only say it is on. */
  gameSpeed: number;
}

export type RaceRefusal =
  /** Another ABI, WASM binary or set of gameplay numbers: the same inputs are not the same run. */
  | 'build'
  /** A map this page does not have, or has another revision of. */
  | 'map'
  /** A player's river that does not validate, or is not the one the terms name. */
  | 'river'
  | 'weather'
  /** Different assists. The one a player can put right without leaving the room. */
  | 'assists'
  /** Both agreed, and the two worlds still came up different. */
  | 'key';

export const RACE_REFUSALS: readonly RaceRefusal[] = ['build', 'map', 'river', 'weather', 'assists', 'key'];

const hash8 = (value: unknown): string => fnv1a32(canonicalJson(value)).toString(16).padStart(8, '0');

export const weatherHash = (conditions: RunConditions): string => hash8(conditions);

/** Two pages race only on the same one: ABI, WASM binary and gameplay tables (`SIM_FINGERPRINT`). */
export const buildKey = ({ abi, wasm, sim }: Pick<RunRecordBuild, 'abi' | 'wasm' | 'sim'>): string => `${abi}.${wasm.slice(0, 12)}.${sim}`;

const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/** The shape of terms off the wire; what they say is `judgeTerms`'. */
export function isRaceTerms(v: unknown): v is RaceTerms {
  if (!v || typeof v !== 'object') return false;
  const t = v as Record<string, unknown>;
  return (
    isText(t['mapId'], 64) &&
    isText(t['mapRevision'], 16) &&
    (t['river'] === null || isText(t['river'], 16)) &&
    Number.isSafeInteger(t['seed']) &&
    Number.isInteger(t['launchHour']) &&
    (t['launchHour'] as number) >= 0 &&
    (t['launchHour'] as number) <= 23 &&
    isRunConditionsShape(t['conditions']) &&
    isText(t['weather'], 16) &&
    Number.isInteger(t['assists']) &&
    typeof t['gameSpeed'] === 'number' &&
    t['gameSpeed'] > 0 &&
    t['gameSpeed'] <= 1
  );
}

/** What the judging page has. */
export interface RaceSide {
  /** The map (or the river received with the terms, as a map); null when there is none by that id, or it is not valid. */
  map: Pick<MapDefinition, 'id'> | null;
  /** `mapRevisionHash(map)`. */
  mapRevision: string | null;
  /** The received river's own hash; null on a map of the game. */
  river: string | null;
  assists: Readonly<AssistSettings>;
}

/** Why this page cannot race on `terms`, or null when it can. */
export function judgeTerms(terms: RaceTerms, side: RaceSide): RaceRefusal | null {
  if (terms.river !== side.river) return 'river';
  if (!side.map || side.mapRevision !== terms.mapRevision) return terms.river === null ? 'map' : 'river';
  if (terms.weather !== weatherHash(terms.conditions)) return 'weather';
  return sameAssists(terms, side.assists) ? null : 'assists';
}

export const sameAssists = (terms: Pick<RaceTerms, 'assists' | 'gameSpeed'>, mine: Readonly<AssistSettings>): boolean =>
  assistBits(mine) === terms.assists && Math.abs(mine.gameSpeed - terms.gameSpeed) < 1e-6;

/** The run a page built, as one string: what both have to read the same before the countdown. */
export function runKey(setup: RunRecordSetup, sim: string): string {
  const { mapId, mapRevision, river, seed, launchHour, conditions, assists, loadoutId, placedCacheIds, journeyMode } = setup;
  return [mapId, mapRevision, river ?? '-', seed, launchHour, weatherHash(conditions), assists, loadoutId, placedCacheIds.join('+') || '-', journeyMode, sim].join('|');
}
