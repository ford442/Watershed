/**
 * rivalGhostUrl.ts — a rival ghost from a URL: the optional `?ghost=<same-origin-url>`,
 * and an entry's ghost off a league board (systems/league/leagueBoards.ts).
 *
 * `?ghost=` has no backend: it fetches a same-origin JSON file (e.g. one a player hosts
 * next to a shared replay) and imports it exactly like a dropped `.wsghost`
 * file. A missing file, a cross-origin URL, or an invalid payload is ignored
 * — this is a nice-to-have, never a hard dependency for booting the game.
 */

import { importGhostFromJson } from './ghostExport';
import { setRivalGhost } from '../persistence/PersistenceSystem';
import { queryParam } from '../../config/queryFlags';

/** Reads `?ghost=` from the URL; same-origin only (rejects absolute cross-origin URLs). */
function parseSameOriginGhostUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const raw = queryParam('ghost');
  if (!raw) return null;

  try {
    const resolved = new URL(raw, window.location.origin);
    if (resolved.origin !== window.location.origin) return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

/** Fetch a `.wsghost` and store it as the rival for `mapId`. True when it was one of that map; never throws. */
export async function importRivalGhost(url: string, mapId: string): Promise<boolean> {
  try {
    const response = await fetch(url);
    if (!response.ok) return false;
    const json = await response.text();
    const result = importGhostFromJson(json, mapId);
    if (result.ok) setRivalGhost(mapId, result.file);
    return result.ok;
  } catch {
    // Offline, 404, malformed JSON — silently ignore; this is opt-in sharing.
    return false;
  }
}

/**
 * Fetch `?ghost=` (if present) and store it as the rival for `activeMapId`.
 * Fire-and-forget: never throws, never blocks boot.
 */
export async function loadRivalGhostFromUrl(activeMapId: string): Promise<void> {
  const url = parseSameOriginGhostUrl();
  if (url) await importRivalGhost(url, activeMapId);
}
