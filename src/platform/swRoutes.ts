/**
 * swRoutes.ts — which runtime cache a request belongs in (#597 E.2).
 *
 * Pure, so the service worker (`sw.ts`) and its unit test read the same table.
 * Everything here is same-origin and under the worker's scope; anything else is
 * left to the network. The precache (index.html, the entry and its modulepreloads,
 * the CSS, the WASM pair, Rapier's wasm, the `core` pack, the manifest and icons)
 * is matched before these routes and never reaches them.
 */

export type RuntimeRoute =
  /** A content-hashed chunk / asset (lazy JS, workers, the Basis transcoder): never changes. */
  | 'assets'
  /** A pack manifest: small, revalidated, names the stamped files. */
  | 'pack-manifest'
  /** A pack file under its content stamp (`?v=`): never changes. */
  | 'pack-file'
  /** Unhashed media from public/ (textures, sounds, levels): revalidated in the background. */
  | 'media';

/** Runtime cache name per route. Precache names are workbox's own (`workbox-precache-v2-…`). */
export const RUNTIME_CACHES: Readonly<Record<RuntimeRoute, string>> = {
  assets: 'watershed-assets',
  'pack-manifest': 'watershed-packs',
  'pack-file': 'watershed-packs',
  media: 'watershed-media',
};

/** Query parameters that never change what a URL serves for the precache (`?v=<stamp>` on the WASM pair and pack files). */
export const PRECACHE_IGNORED_PARAMS: readonly RegExp[] = [/^utm_/, /^fbclid$/, /^v$/];

/** The 8-char Rollup hash before the extension — the same expression public/.htaccess pins as immutable. */
const HASHED = /-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/;
const PACK = /^packs\/[a-z][a-z0-9-]*\//;
const MEDIA = /^(textures|sounds|levels)\/|^Rock031[^/]*\.(png|jpe?g)$|^[^/]+\.(wav|mp3|ogg)$/;

/**
 * The runtime route for `url`, or null to leave it to the network. `scope` is the
 * worker's registration scope (the directory index.html is served from).
 */
export function classifyRequest(url: URL, scope: string, method = 'GET'): RuntimeRoute | null {
  if (method !== 'GET') return null;
  if (!url.href.startsWith(scope)) return null; // cross-origin, or outside the game's directory
  const rel = url.pathname.slice(new URL(scope).pathname.length);
  if (rel.startsWith('assets/')) return HASHED.test(rel) ? 'assets' : null;
  if (PACK.test(rel)) {
    if (rel.endsWith('/manifest.json')) return 'pack-manifest';
    return url.searchParams.has('v') ? 'pack-file' : 'pack-manifest';
  }
  if (MEDIA.test(rel)) return 'media';
  return null;
}

/** Message the page posts so the worker caches what it fetched before it took control. */
export interface CacheUrlsMessage {
  type: 'WATERSHED_CACHE_URLS';
  urls: string[];
}

export function isCacheUrlsMessage(data: unknown): data is CacheUrlsMessage {
  if (!data || typeof data !== 'object') return false;
  const m = data as Partial<CacheUrlsMessage>;
  return m.type === 'WATERSHED_CACHE_URLS' && Array.isArray(m.urls) && m.urls.every((u) => typeof u === 'string');
}

/** Message the page posts when the player leaves the league: drop the submissions waiting for a network (swLeague.ts). */
export const LEAGUE_FORGET_MESSAGE = 'WATERSHED_LEAGUE_FORGET';
