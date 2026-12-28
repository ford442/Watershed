/**
 * leagueContract.ts — what the Ghost League's client and its service agree on (#660).
 *
 * The board keys, the submission envelope, the limits both sides apply and the shapes the
 * service answers with. One leaf module with no imports that survive type erasure: the page's
 * league client (systems/league/), the per-build verifier (sim/headless/league/) and the Node
 * service (server/, which runs it with Node's type stripping) all read this file, so a key cannot
 * be spelled two ways.
 *
 * A board is a river, a class and a season:
 *
 *   daily_2026-12-28_runner_a0_h07         Today's River of that UTC date
 *   river_1a2b3c4d_2026-W53_runner_a0_h18  a Workshop river (content hash) in that ISO week
 *
 * The class is what already keeps bests apart on the device: vehicle, assists bits (hex), launch
 * hour. The season is the service's (docs/reference/LEAGUE_SERVICE.md), never part of the key.
 */
import type { WsRunFile } from './wsrunFile';

/** The submission envelope's version. */
export const LEAGUE_ENVELOPE_VERSION = 1;
/** A submission body larger than this is refused unread (an hour of mouse look is ~8.5 MB of record). */
export const LEAGUE_MAX_BODY_BYTES = 10 * 1024 * 1024;
/** A river's level JSON inside a submission: the Workshop's own import limit. */
export const LEAGUE_MAX_RIVER_CHARS = 2 * 1024 * 1024;
/** Longest record the league takes, in steps (30 min of play). */
export const LEAGUE_MAX_STEPS = 30 * 60 * 60;
/** How long after its UTC day a daily run may still arrive (a run flushed when the network returns). */
export const LEAGUE_DAILY_GRACE_MS = 48 * 60 * 60 * 1000;
export const LEAGUE_NAME_MAX = 20;
export const LEAGUE_NAME_MIN = 2;
/** The campaign map behind every player river the league ranks (its fallback past the river's end; the Workshop's Verify uses it too). */
export const LEAGUE_RIVER_BACKING_MAP = 'meander';
/** A Workshop river's name on a board, in characters. */
export const LEAGUE_RIVER_NAME_MAX = 40;
/** Entries a board page holds. */
export const LEAGUE_BOARD_LIMIT = 50;

export interface LeagueClass {
  vehicle: string;
  /** `getRunAssistBits()`. */
  assists: number;
  launchHour: number;
}

export type LeagueBoard =
  | ({ kind: 'daily'; date: string } & LeagueClass)
  | ({ kind: 'river'; river: string; week: string } & LeagueClass);

/** A board before the service puts a river run in its week. */
export type LeagueBoardClaim = ({ kind: 'daily'; date: string } & LeagueClass) | ({ kind: 'river'; river: string } & LeagueClass);

const BOARD_RE =
  /^(?:daily_(\d{4}-\d{2}-\d{2})|river_([0-9a-f]{8})_(\d{4}-W\d{2}))_([a-z]{1,16})_a([0-9a-f]{1,4})_h(\d{2})$/;

export function leagueBoardKey(board: LeagueBoard): string {
  const river = board.kind === 'daily' ? `daily_${board.date}` : `river_${board.river}_${board.week}`;
  return `${river}_${board.vehicle}_a${board.assists.toString(16)}_h${String(board.launchHour).padStart(2, '0')}`;
}

/** The board a key names, or null when it is not one. */
export function parseLeagueBoardKey(key: string): LeagueBoard | null {
  const m = BOARD_RE.exec(key);
  if (!m) return null;
  const launchHour = Number(m[6]);
  if (launchHour > 23) return null;
  const cls = { vehicle: m[4]!, assists: Number.parseInt(m[5]!, 16), launchHour };
  if (m[1] !== undefined) return isUtcDate(m[1]) ? { kind: 'daily', date: m[1], ...cls } : null;
  return { kind: 'river', river: m[2]!, week: m[3]!, ...cls };
}

/** True for a real calendar date written `YYYY-MM-DD`. */
export function isUtcDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const at = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The ISO 8601 week (`2026-W53`) of an instant, in UTC: weeks start on Monday and belong to their Thursday's year. */
export function isoWeekKey(epochMs: number): string {
  const day = new Date(epochMs);
  const midnight = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
  const weekday = (day.getUTCDay() + 6) % 7; // Monday 0
  const thursday = midnight + (3 - weekday) * DAY_MS;
  const year = new Date(thursday).getUTCFullYear();
  const week = 1 + Math.floor((thursday - Date.UTC(year, 0, 1)) / (7 * DAY_MS));
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** The instant a daily board stops taking runs. */
export function dailyBoardClosesAt(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) + DAY_MS + LEAGUE_DAILY_GRACE_MS;
}

/**
 * Text a stranger wrote, as a board shows it: NFKC, letters / marks / digits / space / `.` `_` `-`
 * `'` only, runs of space folded, cut to `max` characters. Control, bidi-override and zero-width
 * characters fall out with everything else not listed. May be empty.
 */
export function leagueLabel(raw: string, max: number): string {
  const clean = raw
    .slice(0, 200)
    .normalize('NFKC')
    .replace(/[^\p{L}\p{M}\p{Nd} ._'-]/gu, '')
    // Three marks on one letter is as many as any script needs; more is a tower across the board.
    .replace(/(\p{M}{3})\p{M}+/gu, '$1')
    .replace(/ +/g, ' ')
    .trim();
  return [...clean].slice(0, max).join('').trim();
}

/** A player's display name (2–20 characters, a letter or digit among them), or null when none is left. */
export function leagueName(raw: string): string | null {
  const name = leagueLabel(raw, LEAGUE_NAME_MAX);
  return [...name].length >= LEAGUE_NAME_MIN && /[\p{L}\p{Nd}]/u.test(name) ? name : null;
}

/** What a client posts to `/v1/submissions` (src/formats/run.schema.json validates it). */
export interface LeagueSubmission {
  envelope: typeof LEAGUE_ENVELOPE_VERSION;
  /** The `.wsrun`, as JSON. */
  run: WsRunFile;
  /** The level a player-river run was on (`run.setup.river` is its hash), else null. */
  river: Record<string, unknown> | null;
  /** The device's clock when the run's first step was taken and when its last was, epoch ms. */
  startedAt: number;
  finishedAt: number;
  /** The same clock as the request leaves; the two above are read as ages against it. */
  sentAt: number;
}

/** Why a verified run is on no board. */
export type LeagueUnranked =
  /** It never reached the map's end. */
  | 'no_finish'
  /** An authored map outside Today's River: the league keeps no board for those. */
  | 'no_board'
  /** It says it is a day's river but was set up differently. */
  | 'not_the_daily'
  /** The seed, the backing map or the day's conditions were not the board's. */
  | 'not_standard'
  /** The day's (or week's) board has closed. */
  | 'board_closed'
  /** The server's novice could not finish the river. */
  | 'river_not_verified';

export type LeagueRejection =
  /** The re-simulation does not reach the claim. */
  | 'mismatch'
  /** The verifier could not check the record. */
  | 'refused'
  /** The verification ran out of its CPU allowance. */
  | 'too_slow'
  /** The season moved on to a sim this run was not made on. */
  | 'season_closed';

export type LeagueSubmissionStatus =
  | { state: 'queued' }
  | { state: 'ranked'; board: string; season: number; rank: number; timeMs: number; best: boolean }
  | { state: 'unranked'; reason: LeagueUnranked }
  | { state: 'rejected'; reason: LeagueRejection }
  /** The service failed, not the run: it will not be retried by itself. */
  | { state: 'failed' };

export interface LeagueSubmissionReply {
  id: string;
  status: LeagueSubmissionStatus;
  /** What the re-simulation found, once the run is verified: the numbers the claim had to equal. */
  verified: { steps: number; timeMs: number | null; finalChecksum: string | null; build: string } | null;
}

export interface LeagueEntry {
  id: string;
  rank: number;
  name: string;
  timeMs: number;
  /** The entry has a ghost to race (a run with no respawn in it). */
  ghost: boolean;
  /** Epoch ms the service accepted it. */
  at: number;
  /** The asking device's own entry (only when it asked with its key). */
  mine: boolean;
}

export interface LeagueBoardReply {
  board: string;
  season: number;
  /** `open`, or `frozen` once its season closed (its entries never move again). */
  state: 'open' | 'frozen';
  total: number;
  entries: LeagueEntry[];
  /** The asking device's entry when it is below the page. */
  mine: LeagueEntry | null;
}

/** The entry to race next: the nearest time above the asking device's with a ghost, or the slowest when it has none. */
export interface LeagueRivalReply {
  rival: LeagueEntry | null;
}

/** A Workshop river with a board this week. */
export interface LeagueRiverSummary {
  river: string;
  name: string;
  week: string;
  entries: number;
  /** Its boards, one per class that has an entry, busiest first. */
  boards: Array<{ board: string; entries: number }>;
}

export interface LeagueRiversReply {
  week: string;
  rivers: LeagueRiverSummary[];
}

/** What the service answers at `/healthz`; `builds` are the game builds it can verify, newest first. */
export interface LeagueHealthReply {
  ok: boolean;
  /** `starting` while a new build is being checked against the open boards: runs are taken and wait. */
  state: 'starting' | 'verifying' | 'superseded';
  season: number | null;
  queued: number;
  builds: Array<{ key: string; abi: number; wasm: string; sim: string }>;
}

/** An error body: `error` is a stable code, `retryAfterSec` set on a 429 / 503. */
export interface LeagueErrorReply {
  error: string;
  retryAfterSec?: number;
}
