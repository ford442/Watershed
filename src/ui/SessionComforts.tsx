/**
 * SessionComforts.tsx — what a session should do without being asked, its own
 * lazy chunk (MenuShell mounts it; it draws nothing):
 *
 *   - the screen stays awake while a run is being played (platform/wakeLock.ts);
 *   - F toggles fullscreen (platform/fullscreen.ts; `?debug=1` keeps F for the
 *     collider draw, and a player who bound F to an action keeps it too);
 *   - in fullscreen, an Esc that reaches the page pauses the run.
 */
import { useEffect } from 'react';
import { holdWakeLock } from '../platform/wakeLock';
import { isFullscreen, subscribeFullscreen, toggleFullscreen } from '../platform/fullscreen';
import { emitPauseRequest } from '../input/pauseBus';
import { useSettingsStore } from '../systems/settings/useSettingsStore';
import { queryFlags } from '../config/queryFlags';
import { FULLSCREEN_KEY } from './coach/controlTable';

const TYPING = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

const isTyping = (target: EventTarget | null): boolean => {
  const el = target as HTMLElement | null;
  return Boolean(el) && (el!.isContentEditable === true || TYPING.has(el!.tagName));
};

/** The fullscreen key, unless something else has a claim on it. */
function wantsFullscreen(e: KeyboardEvent): boolean {
  if (e.code !== FULLSCREEN_KEY || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return false;
  if (queryFlags().debug || isTyping(e.target)) return false;
  return !Object.values(useSettingsStore.getState().bindings).some((b) => b.kind === 'key' && b.code === FULLSCREEN_KEY);
}

export default function SessionComforts({ playing }: { playing: boolean }): null {
  useEffect(() => (playing ? holdWakeLock() : undefined), [playing]);

  // Unlocks the keyboard however fullscreen ends.
  useEffect(() => subscribeFullscreen(() => {}), []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (wantsFullscreen(e)) {
        e.preventDefault();
        toggleFullscreen();
        return;
      }
      if (playing && e.code === 'Escape' && !e.repeat && isFullscreen()) {
        e.preventDefault();
        emitPauseRequest();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [playing]);

  return null;
}
