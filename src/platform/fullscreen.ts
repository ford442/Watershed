/**
 * fullscreen.ts — the fullscreen toggle, with Escape kept for the game where the
 * browser allows it: Keyboard Lock (`navigator.keyboard`, or the
 * `keyboardLock` fullscreen option) makes a press of Esc reach the page, so it
 * pauses, and holding Esc leaves. Elsewhere Esc leaves fullscreen as usual,
 * which drops pointer lock and pauses that way.
 */

interface LockableKeyboard {
  lock?: (codes: string[]) => Promise<void>;
  unlock?: () => void;
}

const keyboard = (): LockableKeyboard | undefined => (navigator as Navigator & { keyboard?: LockableKeyboard }).keyboard;

/** False where the browser cannot put an element fullscreen (iPhone). */
export const fullscreenAvailable = (): boolean => document.fullscreenEnabled === true;

export const isFullscreen = (): boolean => Boolean(document.fullscreenElement);

/** Enter or leave. Call from a user gesture: the browser refuses otherwise. */
export function toggleFullscreen(): void {
  if (!fullscreenAvailable()) return;
  if (isFullscreen()) {
    keyboard()?.unlock?.();
    void document.exitFullscreen().catch(() => {});
    return;
  }
  // Both asks are made inside the gesture; a browser ignores the one it does not know.
  void document.documentElement.requestFullscreen({ keyboardLock: 'browser' } as FullscreenOptions)?.catch(() => {});
  void keyboard()
    ?.lock?.(['Escape'])
    .catch(() => {});
}

/** Hear every change, however it was made (the toggle, held Esc, the browser). */
export function subscribeFullscreen(listener: () => void): () => void {
  const onChange = () => {
    if (!isFullscreen()) keyboard()?.unlock?.();
    listener();
  };
  document.addEventListener('fullscreenchange', onChange);
  return () => document.removeEventListener('fullscreenchange', onChange);
}
