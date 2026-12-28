/// <reference lib="webworker" />
/**
 * sw.ts — the game's service worker (#597 E.2), built by vite-plugin-pwa
 * (`injectManifest`) to build/sw.js; `self.__WB_MANIFEST` is the precache list
 * vite.config.ts computes (index.html, the entry and its modulepreloads, the CSS,
 * the WASM pair, Rapier's wasm, the `core` pack, the manifest and the icons).
 *
 * After one online visit the game boots offline: the precache holds the boot path,
 * and everything else a visit fetched (lazy chunks, workers, biome packs,
 * textures, sounds) sits in a runtime cache — including what the first visit
 * fetched before this worker took control, which the page lists for it
 * (`WATERSHED_CACHE_URLS`, platform/serviceWorker.ts).
 *
 * Updates wait: a new worker installs beside the old one and the page offers a
 * reload (the update toast); `SKIP_WAITING` from that button activates it. No
 * cross-origin isolation is involved anywhere (no COOP/COEP — owner rule).
 */
import { clientsClaim } from 'workbox-core';
import { ExpirationPlugin } from 'workbox-expiration';
import { cleanupOutdatedCaches, createHandlerBoundToURL, getCacheKeyForURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst, NetworkFirst, StaleWhileRevalidate, type Strategy, type StrategyOptions } from 'workbox-strategies';
import { LEAGUE_URL } from '../config/league';
import { registerLeagueSync } from './swLeague';
import { PRECACHE_IGNORED_PARAMS, RUNTIME_CACHES, classifyRequest, isCacheUrlsMessage, type RuntimeRoute } from './swRoutes';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<string | { url: string; revision: string | null }>;
};

const scope = self.registration.scope;

// eslint-disable-next-line no-restricted-syntax -- workbox's build-time injection point, not a harness global
precacheAndRoute(self.__WB_MANIFEST, { ignoreURLParametersMatching: [...PRECACHE_IGNORED_PARAMS] });
cleanupOutdatedCaches();

// Every navigation in scope (`?map=`, `?debug=1`, `#river=` …) is the one page.
registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html')));

// `ignoreVary`: the server may vary on Origin (vite preview does) or Accept-Encoding, but
// what these routes serve never depends on a request header — and a module script's
// request carries `Origin` while the warm-up's (below) does not, which would make every
// chunk the first visit fetched a cache miss offline.
const MATCH = { ignoreVary: true } as const;

// workbox-expiration's class and workbox-core's plugin type disagree only about explicit
// `undefined` callbacks, which exactOptionalPropertyTypes tells apart; the class is a plugin.
type Plugin = NonNullable<StrategyOptions['plugins']>[number];
const expiring = (maxEntries: number): Plugin =>
  new ExpirationPlugin({ maxEntries, purgeOnQuotaError: true }) as Plugin;

const STRATEGIES: Record<RuntimeRoute, Strategy> = {
  assets: new CacheFirst({
    cacheName: RUNTIME_CACHES.assets,
    matchOptions: MATCH,
    plugins: [expiring(400)],
  }),
  'pack-manifest': new NetworkFirst({ cacheName: RUNTIME_CACHES['pack-manifest'], matchOptions: MATCH, networkTimeoutSeconds: 4 }),
  'pack-file': new CacheFirst({
    cacheName: RUNTIME_CACHES['pack-file'],
    matchOptions: MATCH,
    plugins: [expiring(200)],
  }),
  media: new StaleWhileRevalidate({
    cacheName: RUNTIME_CACHES.media,
    matchOptions: MATCH,
    plugins: [expiring(300)],
  }),
};

for (const route of Object.keys(STRATEGIES) as RuntimeRoute[]) {
  registerRoute(({ url, request }) => classifyRequest(url, scope, request.method) === route, STRATEGIES[route]);
}

// The Ghost League's background sync (#660 C), in a build that has a league.
if (LEAGUE_URL !== '') registerLeagueSync(LEAGUE_URL);

/** In the precache already (the page asks with the URL it fetched, `?v=<stamp>` and all). */
function isPrecached(url: URL): boolean {
  const bare = new URL(url.href);
  for (const key of [...bare.searchParams.keys()]) {
    if (PRECACHE_IGNORED_PARAMS.some((re) => re.test(key))) bare.searchParams.delete(key);
  }
  return getCacheKeyForURL(bare.href) !== undefined;
}

self.addEventListener('message', (event) => {
  const data: unknown = event.data;
  if (data && typeof data === 'object' && (data as { type?: unknown }).type === 'SKIP_WAITING') {
    void self.skipWaiting();
    return;
  }
  if (!isCacheUrlsMessage(data)) return;
  // What the page fetched before this worker controlled it: each through its route's
  // strategy, so it lands in the cache that route reads (the boot path is precached).
  event.waitUntil(
    Promise.allSettled(
      data.urls.map(async (href) => {
        const url = new URL(href, scope);
        const route = classifyRequest(url, scope);
        if (route && !isPrecached(url)) await STRATEGIES[route].handle({ event, request: new Request(url.href) });
      }),
    ),
  );
});

// The first install takes the page that registered it (so that visit's later fetches
// are cached too); an update still waits for the toast.
clientsClaim();
