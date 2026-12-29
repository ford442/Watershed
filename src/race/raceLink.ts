/**
 * raceLink.ts — `#race=`: the two halves of a race's signalling as links (#671).
 *
 * The host's link carries an offer, the guest's an answer to it. There is no server in between: a
 * link goes by whatever the two already talk over, or as a QR code. Besides the connection
 * (sdp.ts) it carries the room's id, which ties an answer to the invite it is for, and the build's
 * key, so a page of another version says so before it connects.
 *
 * Nothing of the river or the player is in a link: that is agreed once the two are connected
 * (raceContract.ts).
 */
import { decodePayload, encodePayload, fragmentParam } from '../systems/share/payloadCodec';
import { isPackedSdp, type PackedSdp } from './sdp';

export const RACE_LINK_VERSION = 1;
const LIMITS = { maxChars: 8_000, maxInflatedBytes: 16_000 };

export interface RaceSignal {
  kind: 'offer' | 'answer';
  /** The room: eight hex digits, the host's to pick. */
  room: string;
  /** `buildKey()` of the page that made it. */
  build: string;
  sdp: PackedSdp;
}

export function newRoomId(): string {
  return [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const encodeRaceSignal = ({ kind, room, build, sdp }: RaceSignal): string =>
  encodePayload({ v: RACE_LINK_VERSION, k: kind === 'offer' ? 'o' : 'a', r: room, b: build, s: sdp });

/** `page`: where the friend opens it; its own query and fragment stay behind. */
export const raceLink = (signal: RaceSignal, page: { origin: string; pathname: string }): string =>
  `${page.origin}${page.pathname}#race=${encodeRaceSignal(signal)}`;

/** The payload in a fragment, a pasted link or a bare paste; null when there is none. */
export function raceFragment(text: string): string | null {
  const trimmed = text.trim();
  const at = trimmed.indexOf('#');
  if (at >= 0) return fragmentParam(trimmed.slice(at), 'race');
  return trimmed.startsWith('race=') ? fragmentParam(trimmed, 'race') : trimmed || null;
}

export type RaceLinkProblem = 'damaged' | 'version';
export type RaceLinkResult = { ok: true; signal: RaceSignal } | { ok: false; problem: RaceLinkProblem };

/** What a pasted or opened link says, checked: it is somebody else's text. */
export function readRaceLink(text: string): RaceLinkResult {
  const payload = raceFragment(text);
  if (payload === null) return { ok: false, problem: 'damaged' };
  let raw: unknown;
  try {
    raw = decodePayload(payload, 'race link', LIMITS);
  } catch {
    return { ok: false, problem: 'damaged' };
  }
  if (!raw || typeof raw !== 'object') return { ok: false, problem: 'damaged' };
  const { v, k, r, b, s } = raw as Record<string, unknown>;
  if (typeof v === 'number' && v !== RACE_LINK_VERSION) return { ok: false, problem: 'version' };
  if ((k !== 'o' && k !== 'a') || typeof r !== 'string' || !/^[0-9a-f]{8}$/.test(r) || typeof b !== 'string' || b.length > 64 || !isPackedSdp(s)) {
    return { ok: false, problem: 'damaged' };
  }
  return { ok: true, signal: { kind: k === 'o' ? 'offer' : 'answer', room: r, build: b, sdp: s } };
}
