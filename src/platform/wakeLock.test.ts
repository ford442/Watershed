/** The screen stays awake while asked to, and only while the page is visible. */
import { describe, expect, it, vi } from 'vitest';
import { holdWakeLock, type WakeLockNavigator } from './wakeLock';

function fakes() {
  const held: { release: ReturnType<typeof vi.fn> }[] = [];
  const request = vi.fn(() => {
    const sentinel = { release: vi.fn(() => Promise.resolve()), addEventListener: vi.fn() };
    held.push(sentinel);
    return Promise.resolve(sentinel as unknown as WakeLockSentinel);
  });
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
  const show = (state: DocumentVisibilityState) => {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event('visibilitychange'));
  };
  return { held, request, show, nav: { wakeLock: { request } } as WakeLockNavigator, doc: doc as unknown as Document };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('holdWakeLock', () => {
  it('takes the lock, drops it when hidden, takes it again, and releases at the end', async () => {
    const { held, request, show, nav, doc } = fakes();
    const release = holdWakeLock(nav, doc);
    await settle();
    expect(request).toHaveBeenCalledWith('screen');
    show('hidden');
    expect(held[0].release).toHaveBeenCalled();
    show('visible');
    await settle();
    expect(request).toHaveBeenCalledTimes(2);
    release();
    expect(held[1].release).toHaveBeenCalled();
    show('visible');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('drops a lock that arrives after the release', async () => {
    const { held, nav, doc } = fakes();
    holdWakeLock(nav, doc)();
    await settle();
    expect(held[0].release).toHaveBeenCalled();
  });

  it('does nothing without the API, and survives a refusal', async () => {
    const { doc } = fakes();
    expect(() => holdWakeLock({}, doc)()).not.toThrow();
    const refused = { wakeLock: { request: vi.fn(() => Promise.reject(new Error('low battery'))) } } as WakeLockNavigator;
    const release = holdWakeLock(refused, doc);
    await settle();
    expect(() => release()).not.toThrow();
  });
});
