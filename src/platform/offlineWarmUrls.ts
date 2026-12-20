/**
 * offlineWarmUrls.ts — URLs the page started fetching that the service worker
 * must cache for an offline boot, whatever the Resource Timing buffer says (#639 C.1).
 *
 * The first visit's warm-up (`serviceWorker.ts`) lists what the page fetched before
 * the worker controlled it from `performance.getEntriesByType('resource')`. A
 * resource lands in that buffer only once its body is read, and the Rock031 set
 * (BootAssetPreloader, started at boot) could still be in flight when the list was
 * taken: the textures were then never cached, and an offline run had no rock maps.
 * A loader notes its URLs here when it starts; the warm-up sends them too.
 *
 * Pure and dependency-free, so any layer may note a URL.
 */
const noted = new Set<string>();

/** Note `urls` (relative to the page) for the offline warm-up. */
export function noteOfflineUrls(urls: readonly string[]): void {
  const base = typeof location === 'undefined' ? undefined : location.href;
  for (const url of urls) {
    try {
      noted.add(new URL(url, base).href);
    } catch {
      // Not resolvable here (no page): nothing to warm.
    }
  }
}

/** Every URL noted so far, absolute. */
export function notedOfflineUrls(): string[] {
  return [...noted];
}

/**
 * A resource entry the service worker did not answer: fetched straight from the
 * network (`workerStart` is 0 when no worker took the fetch), so started before the
 * worker controlled the page, and same-origin. The warm-up sends these as they land.
 */
export function missedByWorker(entry: { name: string; workerStart: number }, origin: string): boolean {
  return entry.workerStart === 0 && entry.name.startsWith(`${origin}/`);
}
