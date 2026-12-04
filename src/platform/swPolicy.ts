/**
 * swPolicy.ts — whether this page registers the service worker (#597 E.2). Pure.
 *
 * Production builds register it. Dev never does (Vite serves modules, not a
 * build). A browser driven by automation (`navigator.webdriver`: the visual,
 * input, replay, a11y and perf smokes) skips it, so those runs fetch exactly
 * what they always fetched and never race a precache download; `?sw=1` opts one
 * in (verification/offline_smoke.mjs). `?sw=0` unregisters it — the escape hatch
 * for a player or a bug report.
 */

export interface SwEnvironment {
  /** `import.meta.env.PROD`. */
  prod: boolean;
  /** `'serviceWorker' in navigator` (false on http:// other than localhost, and in jsdom). */
  hasServiceWorker: boolean;
  /** `navigator.webdriver`. */
  webdriver: boolean;
  /** `?sw=` (`queryParam('sw')`). */
  swParam: string | null;
}

export type SwDecision = 'register' | 'unregister' | 'skip';

export function decideServiceWorker(env: SwEnvironment): SwDecision {
  if (!env.hasServiceWorker) return 'skip';
  if (env.swParam === '0') return 'unregister';
  if (!env.prod) return 'skip';
  if (env.swParam === '1') return 'register';
  return env.webdriver ? 'skip' : 'register';
}
