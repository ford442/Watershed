/** F toggles fullscreen unless something else claims it; Esc in fullscreen pauses. */
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onPauseRequest } from '../input/pauseBus';
import { useSettingsStore } from '../systems/settings/useSettingsStore';
import SessionComforts from './SessionComforts';

const requestFullscreen = vi.fn(() => Promise.resolve());
const lock = vi.fn(() => Promise.resolve());
let element: Element | null = null;

beforeEach(() => {
  Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true });
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => element });
  Object.defineProperty(document.documentElement, 'requestFullscreen', { configurable: true, value: requestFullscreen });
  Object.defineProperty(navigator, 'keyboard', { configurable: true, value: { lock, unlock: vi.fn() } });
});

afterEach(() => {
  cleanup();
  element = null;
  vi.clearAllMocks();
  useSettingsStore.getState().resetToDefaults();
});

const press = (code: string, target: EventTarget = window) => {
  const event = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
};

describe('SessionComforts', () => {
  it('F asks for fullscreen and locks Escape', () => {
    render(<SessionComforts playing={false} />);
    press('KeyF');
    expect(requestFullscreen).toHaveBeenCalledWith({ keyboardLock: 'browser' });
    expect(lock).toHaveBeenCalledWith(['Escape']);
  });

  it('leaves F alone while typing, or bound to an action', () => {
    render(<SessionComforts playing={false} />);
    const input = document.body.appendChild(document.createElement('input'));
    press('KeyF', input);
    input.remove();
    useSettingsStore.getState().bindAction('jump', { kind: 'key', code: 'KeyF' });
    press('KeyF');
    expect(requestFullscreen).not.toHaveBeenCalled();
  });

  it('pauses on an Escape that reaches the page in fullscreen, only while playing', () => {
    const pause = vi.fn();
    const off = onPauseRequest(pause);
    const view = render(<SessionComforts playing />);
    press('Escape');
    expect(pause).not.toHaveBeenCalled();
    element = document.documentElement;
    expect(press('Escape').defaultPrevented).toBe(true);
    expect(pause).toHaveBeenCalledTimes(1);
    view.rerender(<SessionComforts playing={false} />);
    press('Escape');
    expect(pause).toHaveBeenCalledTimes(1);
    off();
  });
});
