/**
 * raceProtocol.ts — what the two pages say to each other on the reliable channel (#671).
 *
 * One JSON object per message, checked field by field on the way in: the other side is another
 * person's browser. A message this page does not know, or one that is not shaped as it should be,
 * reads as null and is dropped. Poses go on the other channel (poseStream.ts).
 *
 * `race` counts the room's races, so a late split of the last one is not taken for this one's.
 */
import { isVehicleKind, type VehicleKind } from '../vehicles/vehicleKind';
import { RACE_REFUSALS, isRaceTerms, type RaceRefusal, type RaceTerms } from './raceContract';

/** How the other player's run is going, beyond its splits. */
export type RunStanding =
  | 'racing'
  | 'paused'
  /** Tumbled, and not yet respawned: the clock runs on. */
  | 'wipeout'
  /** Quit before the finish. */
  | 'left'
  /** The run stopped counting: its settings changed, or its world never came up. */
  | 'void';
const STANDINGS: readonly RunStanding[] = ['racing', 'paused', 'wipeout', 'left', 'void'];

export type RaceMessage =
  /** First thing on an open channel. */
  | { t: 'hello'; build: string }
  /** Host → guest, and again whenever they change. `level`: the player's river they name, as its JSON. */
  | { t: 'terms'; terms: RaceTerms; level: string | null }
  | { t: 'refuse'; reason: RaceRefusal }
  /** In the lobby, with these picks. */
  | { t: 'lobby'; vehicle: VehicleKind; ready: boolean }
  /** Host → guest, once both are ready: build the world. */
  | { t: 'load'; race: number }
  /** This side's world is up; `key` is `runKey()` of it. */
  | { t: 'loaded'; race: number; key: string }
  /** Host → guest: the first step is due at `at` on the host's clock. */
  | { t: 'start'; race: number; at: number }
  | { t: 'split'; race: number; segment: number; tMs: number }
  | { t: 'finish'; race: number; timeMs: number }
  | { t: 'standing'; race: number; standing: RunStanding }
  /** Clock and heartbeat: the sender's clock, then both. */
  | { t: 'ping'; at: number }
  | { t: 'pong'; at: number; now: number }
  /** Leaving the room. */
  | { t: 'bye' };

const isMs = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;

const CHECKS: { [T in RaceMessage['t']]: (m: Record<string, unknown>) => boolean } = {
  hello: (m) => isText(m['build'], 64),
  terms: (m) => isRaceTerms(m['terms']) && (m['level'] === null || typeof m['level'] === 'string'),
  refuse: (m) => (RACE_REFUSALS as readonly unknown[]).includes(m['reason']),
  lobby: (m) => isVehicleKind(m['vehicle']) && typeof m['ready'] === 'boolean',
  load: (m) => isCount(m['race']),
  loaded: (m) => isCount(m['race']) && isText(m['key'], 512),
  start: (m) => isCount(m['race']) && isMs(m['at']),
  split: (m) => isCount(m['race']) && isCount(m['segment']) && isMs(m['tMs']),
  finish: (m) => isCount(m['race']) && isMs(m['timeMs']),
  standing: (m) => isCount(m['race']) && (STANDINGS as readonly unknown[]).includes(m['standing']),
  ping: (m) => isMs(m['at']),
  pong: (m) => isMs(m['at']) && isMs(m['now']),
  bye: () => true,
};

export function readRaceMessage(text: string): RaceMessage | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const message = raw as Record<string, unknown>;
  const type = message['t'];
  if (typeof type !== 'string' || !Object.hasOwn(CHECKS, type)) return null;
  return CHECKS[type as RaceMessage['t']](message) ? (raw as RaceMessage) : null;
}
