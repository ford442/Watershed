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
import { missedByWorker, notedOfflineUrls } from './offlineWarmUrls';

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
 *
 * A fetch still in flight when the list is taken (or started before `clientsClaim` took
 * the page) lands in the Resource Timing buffer later, and the worker never saw it: the
 * `?screenshot=1` harness's runRecordHarness chunk was one, and an offline visit then
 * failed to load it. So the warm-up keeps watching resource entries and sends each one
 * the worker did not answer as it lands.
 */
function warmRuntimeCaches(): void {
  void navigator.serviceWorker.ready.then((registration) => {
    const sent = new Set<string>();
    const send = (urls: string[]) => {
      const fresh = urls.filter((url) => !sent.has(url));
      if (fresh.length === 0) return;
      for (const url of fresh) sent.add(url);
      const message: CacheUrlsMessage = { type: 'WATERSHED_CACHE_URLS', urls: fresh };
      registration.active?.postMessage(message);
    };
    // Observe before the list is read, in the same task: no entry falls between them.
    if (typeof PerformanceObserver !== 'undefined') {
      try {
        new PerformanceObserver((list) => {
          const origin = location.origin;
          send(
            (list.getEntries() as PerformanceResourceTiming[])
              .filter((entry) => missedByWorker(entry, origin))
              .map((entry) => entry.name),
          );
        }).observe({ type: 'resource' });
      } catch {
        // No resource observer here: the first list is all the worker gets.
      }
    }
    send(fetchedSoFar());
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
