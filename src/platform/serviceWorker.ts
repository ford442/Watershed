/**
 * serviceWorker.ts — the page side of the service worker (#597 E.2). A lazy chunk,
 * fetched at idle once the game is up (App → `startPlatform`), so registering and
 * the precache download never sit on the boot path. What the worker reports reaches
 * the player through the update toast, which this chunk mounts on its first notice.
 */
import { registerSW } from 'virtual:pwa-register';
import { mountServiceWorkerToast } from '../ui/ServiceWorkerToast';
import { setSwStatus, setSwUpdater } from './swStatus';
import type { CacheUrlsMessage } from './swRoutes';
import { notedOfflineUrls } from './offlineWarmUrls';

/**
 * Same-origin URLs this page fetched before the worker controlled it: the Resource
 * Timing buffer, plus what loaders noted when they started (`offlineWarmUrls.ts`),
 * since a fetch still in flight is not in the buffer yet (#639 C.1).
 */
function fetchedSoFar(): string[] {
  const origin = location.origin;
  const urls = new Set<string>();
  if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
    for (const entry of performance.getEntriesByType('resource')) {
      if (entry.name.startsWith(origin)) urls.add(entry.name);
    }
  }
  for (const url of notedOfflineUrls()) {
    if (url.startsWith(origin)) urls.add(url);
  }
  return [...urls];
}

/**
 * Hand the worker what the first visit already fetched (the menu's lazy chunks, workers,
 * textures) to cache. Waits for the worker to be active: workbox-window reports the first
 * install on `installed`, before activation, when there is no worker to message yet.
 */
function warmRuntimeCaches(): void {
  void navigator.serviceWorker.ready.then((registration) => {
    const message: CacheUrlsMessage = { type: 'WATERSHED_CACHE_URLS', urls: fetchedSoFar() };
    registration.active?.postMessage(message);
  });
}

export function startServiceWorker(): void {
  const updateSW = registerSW({
    immediate: true,
    onRegisterError(error: unknown) {
      console.warn('[ServiceWorker] registration failed; the game runs online only', error);
    },
    onNeedRefresh() {
      setSwStatus({ needRefresh: true });
      mountServiceWorkerToast();
    },
    onOfflineReady() {
      // First install: from here on a reload boots offline.
      warmRuntimeCaches();
      setSwStatus({ offlineReady: true });
      mountServiceWorkerToast();
    },
  });
  setSwUpdater(() => updateSW(true));
}

/** `?sw=0`: unregister this game's worker — only the one scoped to its own directory
 *  (the origin may host other apps with workers of their own). */
export async function stopServiceWorker(): Promise<void> {
  const scope = new URL('./', location.href).href;
  const registrations = await navigator.serviceWorker.getRegistrations();
  await Promise.all(registrations.filter((r) => r.scope === scope).map((r) => r.unregister()));
}
