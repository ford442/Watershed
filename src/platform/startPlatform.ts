/**
 * startPlatform.ts — the installable, offline shell (#597 E). A lazy chunk of a few
 * hundred bytes that App fetches at idle once the game is up. Decides (swPolicy) and
 * fetches the registration chunk (workbox-window, the update toast) only when it has
 * work to do: a player's production page registers, a harness or dev page does nothing.
 */
import { queryFlags, queryParam } from '../config/queryFlags';
import { decideServiceWorker } from './swPolicy';

export function startPlatform(): void {
  // Filling the precache would be in the benchmark's numbers; the next page does it.
  if (queryFlags().bench) return;
  const decision = decideServiceWorker({
    prod: import.meta.env.PROD,
    hasServiceWorker: typeof navigator !== 'undefined' && 'serviceWorker' in navigator,
    webdriver: typeof navigator !== 'undefined' && navigator.webdriver === true,
    swParam: queryParam('sw'),
  });
  if (decision === 'skip') return;
  void import('./serviceWorker')
    .then((m) => (decision === 'register' ? m.startServiceWorker() : m.stopServiceWorker()))
    .catch((error: unknown) => console.warn('[platform] service worker setup failed', error));
}
