/**
 * leagueApi.ts — the page's calls to the league service (#660 C; docs/reference/LEAGUE_SERVICE.md).
 *
 * One function, so what leaves the page is in one place: the device key in `Authorization` when a
 * call needs it, never in a URL, no cookies, no referrer. An answer is the value or a code; a
 * network that is not there is the code `offline`, never an exception.
 */
import { LEAGUE_URL } from '../../config/league';
import type { LeagueErrorReply } from '../runRecord/leagueContract';

export type LeagueResult<T> =
  | { ok: true; value: T }
  /** `error` is the service's code, or `offline`. */
  | { ok: false; error: string; retryAfterSec?: number };

const READ_TIMEOUT_MS = 15_000;
/** A long run is a few megabytes on a phone's uplink. */
const SEND_TIMEOUT_MS = 120_000;

export async function leagueCall<T>(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  { key, body }: { key?: string | undefined; body?: string } = {},
): Promise<LeagueResult<T>> {
  let response: Response;
  try {
    response = await fetch(`${LEAGUE_URL}${path}`, {
      method,
      headers: {
        ...(key !== undefined && { authorization: `Bearer ${key}` }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body }),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(body === undefined ? READ_TIMEOUT_MS : SEND_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, error: 'offline' };
  }
  const text = await response.text().catch(() => '');
  let answer: unknown;
  try {
    answer = text === '' ? null : JSON.parse(text);
  } catch {
    // A proxy's error page, not the service.
    return { ok: false, error: 'internal' };
  }
  if (response.ok) return { ok: true, value: answer as T };
  const { error, retryAfterSec } = (answer ?? {}) as Partial<LeagueErrorReply>;
  return {
    ok: false,
    error: typeof error === 'string' ? error : 'internal',
    ...(typeof retryAfterSec === 'number' && { retryAfterSec }),
  };
}
