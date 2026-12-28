/**
 * challengeShare.ts — a challenge: one river, one launch hour, one day's weather and
 * (usually) the challenger's ghost, as a `#challenge=` link or a `.wschallenge` file (#578 D.2).
 *
 *   link   `<page>#challenge=<base64url(deflate(canonical JSON))>`
 *          A fragment, so it never reaches a request log and opens offline from the cached page.
 *   file   `{ "wschallenge": 1, "encoding": "deflate-base64url", "name"?, "data": "…" }`
 *
 * What it carries: the backing map (`map`), a player's river when the map is one
 * (`river`, a level — the same document `.wsriver` carries), the launch hour, the run's
 * conditions (weather script, melt, Today's River date), the vehicle and the ghost
 * (a `.wsghost`, so a ghost keeps its own fairness keys).
 *
 * FAIRNESS IS ENFORCED ON READ, not trusted. A challenge whose ghost was not run under
 * the challenge's own hour, conditions, vehicle and (no) assists is refused outright:
 * a link can only ever put someone in a race the ghost really ran. The ghost's river
 * hash (`hydroEventHash`) is then judged against the live run by the same
 * `judgeStoredRival` every rival goes through, once the run is built.
 *
 * Lazy: fflate and the level validator ride only the chunks that import this.
 */
import { currentHash } from '../../config/queryFlags';
import { decodePayload, encodePayload, ENVELOPE_ENCODING, fragmentParam, isEnvelopeOf, type DecodeLimits } from '../share/payloadCodec';
import { importGhostFromJson, type WsGhostFile } from '../ghost/ghostExport';
import { isRunConditionsShape } from '../persistence/persistenceShape';
import { runConditionsFairnessKey, type RunConditions } from '../journey/runSessionTypes';
import { parseAndValidateUserLevel } from '../map/userLevelStore';
import type { LevelData } from '../map/MapSystem.types';
import { isVehicleKind, type VehicleKind } from '../../vehicles/vehicleKind';

export const CHALLENGE_VERSION = 1;
const NOUN = 'challenge';

/** Link payload cap. A ghost makes a link long; past this the challenge travels as a file. */
export const CHALLENGE_LINK_MAX_CHARS = 96_000;
export const CHALLENGE_PAYLOAD_MAX_CHARS = 1024 * 1024;
export const CHALLENGE_INFLATED_MAX_BYTES = 4 * 1024 * 1024;
const LIMITS: DecodeLimits = { maxChars: CHALLENGE_PAYLOAD_MAX_CHARS, maxInflatedBytes: CHALLENGE_INFLATED_MAX_BYTES };

export interface Challenge {
  /** Backing map id (a campaign map; a player's river runs over its backing map). */
  map: string;
  /** A player's river, when the challenge is on one. */
  river?: LevelData;
  /** What the challenger called it, for the card. */
  name?: string;
  launchHour: number;
  conditions: RunConditions;
  vehicle: VehicleKind;
  /** The challenger's run. Absent: a river-and-hour challenge with nobody to beat. */
  ghost?: WsGhostFile;
}

/** Why a challenge was refused — a stable code the UI words. */
export type ChallengeErrorCode =
  | 'malformed'
  | 'version'
  | 'bad-river'
  | 'bad-ghost'
  | 'ghost-map'
  | 'ghost-hour'
  | 'ghost-conditions'
  | 'ghost-vehicle'
  | 'ghost-assisted'
  | 'ghost-unverified';

export class ChallengeError extends Error {
  readonly code: ChallengeErrorCode;
  constructor(code: ChallengeErrorCode, message: string) {
    super(message);
    this.name = 'ChallengeError';
    this.code = code;
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * `raw` as a challenge, or a `ChallengeError`. Checks the shape, validates the river
 * with the level validator, and holds the ghost to the challenge's own fairness.
 */
export function parseChallenge(raw: unknown): Challenge {
  if (!isObj(raw)) throw new ChallengeError('malformed', 'That challenge is damaged (it is not a challenge).');
  const { map, name, launchHour, conditions, vehicle, river, ghost } = raw;
  if (typeof map !== 'string' || map.length === 0 || map.length > 64) throw new ChallengeError('malformed', 'That challenge names no map.');
  if (typeof launchHour !== 'number' || !Number.isInteger(launchHour) || launchHour < 0 || launchHour > 23) {
    throw new ChallengeError('malformed', 'That challenge has no valid launch hour.');
  }
  if (!isRunConditionsShape(conditions)) throw new ChallengeError('malformed', 'That challenge’s weather is damaged.');
  const vehicleId = vehicle === undefined ? 'runner' : isVehicleKind(vehicle) ? vehicle : null;
  if (!vehicleId) throw new ChallengeError('malformed', 'That challenge names an unknown vehicle.');

  const out: Challenge = { map, launchHour, conditions: conditions as RunConditions, vehicle: vehicleId };
  if (typeof name === 'string' && name.trim()) out.name = name.trim().slice(0, 60);

  if (river !== undefined) {
    try {
      out.river = parseAndValidateUserLevel(river, 'challenge-river');
    } catch (err) {
      throw new ChallengeError('bad-river', `That challenge’s river is not valid: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (ghost !== undefined) {
    const imported = importGhostFromJson(JSON.stringify(ghost), map);
    if (!imported.ok) {
      throw new ChallengeError(imported.reason === 'map_mismatch' ? 'ghost-map' : 'bad-ghost', 'That challenge’s ghost is not one the game can read.');
    }
    out.ghost = imported.file;
    assertGhostFair(out);
  }
  return out;
}

/** The fairness rules: the ghost ran exactly the race the challenge describes. */
function assertGhostFair(c: Challenge): void {
  const g = c.ghost;
  if (!g) return;
  if (g.launchHour === undefined || !g.hydroEventHash) {
    throw new ChallengeError('ghost-unverified', 'That challenge’s ghost has no fairness keys (it predates them), so it cannot be raced fairly.');
  }
  if (g.assists) throw new ChallengeError('ghost-assisted', 'That challenge’s ghost used assists: an assisted run is never raced.');
  if (g.launchHour !== c.launchHour) {
    throw new ChallengeError('ghost-hour', 'That challenge’s ghost ran at a different launch hour than the challenge says.');
  }
  if ((g.vehicle ?? 'runner') !== c.vehicle) {
    throw new ChallengeError('ghost-vehicle', 'That challenge’s ghost used a different vehicle than the challenge says.');
  }
  // A ghost with no conditions ran the default day: it matches only the default day.
  const ghostKey = g.conditions ? runConditionsFairnessKey(g.conditions) : '';
  if (ghostKey !== runConditionsFairnessKey(c.conditions)) {
    throw new ChallengeError('ghost-conditions', 'That challenge’s ghost ran in different weather than the challenge says.');
  }
}

// --- encode / decode --------------------------------------------------------------

/** What goes in the payload: the challenge with its optional parts left out, not nulled. */
function toDocument(c: Challenge): Record<string, unknown> {
  return {
    map: c.map,
    launchHour: c.launchHour,
    conditions: c.conditions,
    vehicle: c.vehicle,
    ...(c.name ? { name: c.name } : {}),
    ...(c.river ? { river: c.river } : {}),
    ...(c.ghost ? { ghost: c.ghost } : {}),
  };
}

/** Build a challenge value (and refuse an unfair one now, not on the friend's machine). */
export function createChallenge(input: Challenge): Challenge {
  assertGhostFair(input);
  return input;
}

export function encodeChallengePayload(c: Challenge): string {
  return encodePayload(toDocument(c));
}

/** A payload (link fragment body) as a validated challenge. */
export function decodeChallengePayload(payload: string): Challenge {
  return parseChallenge(decodePayload(payload, NOUN, LIMITS));
}

/** `#challenge=<payload>`'s payload in a fragment (default: the page's), or null. */
export function challengeFragment(hash: string = currentHash()): string | null {
  return fragmentParam(hash, 'challenge');
}

export type ChallengeShare =
  | { kind: 'link'; url: string; payloadChars: number }
  | { kind: 'too-large'; payloadChars: number };

export function shareChallenge(c: Challenge, pageUrl?: string): ChallengeShare {
  const payload = encodeChallengePayload(c);
  if (payload.length > CHALLENGE_LINK_MAX_CHARS) return { kind: 'too-large', payloadChars: payload.length };
  const base = pageUrl ?? (typeof location !== 'undefined' ? `${location.origin}${location.pathname}` : '');
  return { kind: 'link', url: `${base}#challenge=${payload}`, payloadChars: payload.length };
}

/** A `.wschallenge` as text. */
export function encodeChallengeFile(c: Challenge): string {
  const envelope = {
    wschallenge: CHALLENGE_VERSION,
    encoding: ENVELOPE_ENCODING,
    ...(c.name ? { name: c.name } : {}),
    data: encodeChallengePayload(c),
  };
  return `${JSON.stringify(envelope)}\n`;
}

/** The text of a `.wschallenge` as a validated challenge. */
export function parseChallengeFile(text: string): Challenge {
  if (text.length > CHALLENGE_PAYLOAD_MAX_CHARS * 2) throw new ChallengeError('malformed', 'That file is far too large to be a challenge.');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ChallengeError('malformed', 'That is not a challenge file (not JSON).');
  }
  if (!isEnvelopeOf(raw, 'wschallenge')) throw new ChallengeError('malformed', 'That is not a challenge file.');
  if (raw['wschallenge'] !== CHALLENGE_VERSION) {
    throw new ChallengeError('version', `That challenge is version ${String(raw['wschallenge'])}; this game reads version ${CHALLENGE_VERSION}.`);
  }
  if (raw.encoding !== ENVELOPE_ENCODING || typeof raw.data !== 'string') {
    throw new ChallengeError('malformed', 'That challenge file is damaged (unknown encoding).');
  }
  return decodeChallengePayload(raw.data);
}

/** `meander_H14.wschallenge` */
export function challengeFileName(c: Challenge): string {
  const base = (c.name || c.map).replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'challenge';
  return `${base}_H${String(c.launchHour).padStart(2, '0')}.wschallenge`;
}
