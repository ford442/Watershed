import { afterEach, describe, expect, it, vi } from 'vitest';
import { canPromptInstall, captureInstallPrompt, promptInstall, resetInstallPromptForTests } from './installPrompt';

function offer(outcome: 'accepted' | 'dismissed' = 'accepted') {
  const event = new Event('beforeinstallprompt', { cancelable: true });
  const prompt = vi.fn(async () => {});
  Object.assign(event, { prompt, userChoice: Promise.resolve({ outcome }) });
  return { event, prompt };
}

afterEach(() => {
  resetInstallPromptForTests();
  vi.unstubAllGlobals();
});

describe('install prompt (#597 E.3)', () => {
  it('keeps the offer for the menu button and suppresses the browser infobar', async () => {
    const target = new EventTarget() as Window;
    captureInstallPrompt(target);
    expect(canPromptInstall()).toBe(false);
    const { event, prompt } = offer('accepted');
    target.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(canPromptInstall()).toBe(true);
    await expect(promptInstall()).resolves.toBe('accepted');
    expect(prompt).toHaveBeenCalledTimes(1);
    // Single-use: the button goes away until the browser offers again.
    expect(canPromptInstall()).toBe(false);
    await expect(promptInstall()).resolves.toBe('unavailable');
  });

  it('reports a dismissal', async () => {
    const target = new EventTarget() as Window;
    captureInstallPrompt(target);
    target.dispatchEvent(offer('dismissed').event);
    await expect(promptInstall()).resolves.toBe('dismissed');
  });

  it('attaches its listeners once', () => {
    const target = new EventTarget() as Window;
    const add = vi.spyOn(target, 'addEventListener');
    captureInstallPrompt(target);
    captureInstallPrompt(target);
    expect(add).toHaveBeenCalledTimes(2); // beforeinstallprompt + appinstalled
  });

  it('once installed, drops the offer and asks to keep the save from eviction', () => {
    const persist = vi.fn(async () => true);
    vi.stubGlobal('navigator', { ...navigator, storage: { persist } });
    const target = new EventTarget() as Window;
    captureInstallPrompt(target);
    target.dispatchEvent(offer().event);
    target.dispatchEvent(new Event('appinstalled'));
    expect(canPromptInstall()).toBe(false);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('a tab never asks for persistent storage (it would prompt)', () => {
    const persist = vi.fn(async () => true);
    vi.stubGlobal('navigator', { ...navigator, storage: { persist } });
    captureInstallPrompt(new EventTarget() as Window);
    expect(persist).not.toHaveBeenCalled();
  });
});
