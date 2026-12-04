/**
 * installPrompt.ts — the Start menu's INSTALL button (#597 E.3).
 *
 * Chromium browsers fire `beforeinstallprompt` once the page is installable
 * (manifest + icons + a service worker). It can fire before React has mounted,
 * so index.tsx calls `captureInstallPrompt()` first thing; the event is kept and
 * replayed from the button. Browsers without the event (Safari, Firefox) never
 * show the button: their own "Add to Home Screen" menus still work from the
 * manifest.
 *
 * An installed game also asks for persistent storage, so the browser does not
 * evict the IndexedDB save (ghosts, rivers) under disk pressure. Asked only when
 * installed: Chromium grants an installed app silently; asking a tab would prompt.
 */
import { useSyncExternalStore } from 'react';

/** The non-standard event (Chromium). */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export type InstallOutcome = 'accepted' | 'dismissed' | 'unavailable';

// run-state: session — the browser offers install once per page
let deferred: BeforeInstallPromptEvent | null = null;
// run-state: session — the Start menu's subscribers
const listeners = new Set<() => void>();
// run-state: session — listeners attached once
let captured = false;

function notify(): void {
  for (const listener of listeners) listener();
}

/** Running as the installed app (its own window), not in a browser tab. */
export function isInstalledDisplay(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return ['standalone', 'fullscreen', 'minimal-ui'].some((mode) => window.matchMedia(`(display-mode: ${mode})`).matches);
}

function requestPersistentStorage(): void {
  if (typeof navigator === 'undefined') return;
  void navigator.storage?.persist?.().catch(() => false);
}

/** Attach the listeners (idempotent). Call before React mounts. */
export function captureInstallPrompt(target: Window = window): void {
  if (captured) return;
  captured = true;
  target.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault(); // keep the mini-infobar away; the menu button offers it
    deferred = event as BeforeInstallPromptEvent;
    notify();
  });
  target.addEventListener('appinstalled', () => {
    deferred = null;
    notify();
    requestPersistentStorage();
  });
  if (isInstalledDisplay()) requestPersistentStorage();
}

export function canPromptInstall(): boolean {
  return deferred !== null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True while the browser has an install prompt to show. */
export function useCanInstall(): boolean {
  return useSyncExternalStore(subscribe, canPromptInstall, () => false);
}

/** Show the browser's install dialog. The event is single-use either way. */
export async function promptInstall(): Promise<InstallOutcome> {
  const event = deferred;
  if (!event) return 'unavailable';
  deferred = null;
  notify();
  await event.prompt();
  const { outcome } = await event.userChoice;
  return outcome;
}

/** Test helper. */
export function resetInstallPromptForTests(): void {
  deferred = null;
  captured = false;
  listeners.clear();
}
