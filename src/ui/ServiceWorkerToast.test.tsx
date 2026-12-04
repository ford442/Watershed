import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getSwStatus, resetSwStatusForTests, setSwStatus, setSwUpdater } from '../platform/swStatus';
import { ServiceWorkerToast, mountServiceWorkerToast } from './ServiceWorkerToast';

afterEach(() => {
  act(() => resetSwStatusForTests());
});

describe('ServiceWorkerToast (#597 E.2)', () => {
  it('says nothing until the worker has something to say', () => {
    const { container } = render(<ServiceWorkerToast />);
    expect(container.innerHTML).toBe('');
  });

  it('offers a reload for a waiting version; Reload applies it, Later dismisses it', () => {
    const update = vi.fn(async () => {});
    setSwUpdater(update);
    setSwStatus({ needRefresh: true });
    render(<ServiceWorkerToast />);
    expect(screen.getByRole('status', { name: 'Game updates' })).toBeTruthy();
    expect(screen.getByText('A new version of Watershed is ready.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Reload/ }));
    expect(update).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /^Later/ }));
    expect(getSwStatus().needRefresh).toBe(false);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('tells a first visit it now plays offline, until OK', () => {
    setSwStatus({ offlineReady: true });
    render(<ServiceWorkerToast />);
    expect(screen.getByText('Watershed is ready to play offline.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^OK/ }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('every button name starts with its visible label (WCAG 2.5.3)', () => {
    setSwStatus({ needRefresh: true });
    render(<ServiceWorkerToast />);
    for (const button of screen.getAllByRole('button')) {
      expect(button.getAttribute('aria-label')?.toLowerCase().startsWith(button.textContent!.toLowerCase())).toBe(true);
    }
  });

  it('mounts once, in a root of its own outside the game', async () => {
    await act(async () => {
      mountServiceWorkerToast();
      mountServiceWorkerToast();
    });
    expect(document.querySelectorAll('#sw-toast-root')).toHaveLength(1);
    await act(async () => setSwStatus({ offlineReady: true }));
    expect(document.querySelector('#sw-toast-root .sw-toast')).not.toBeNull();
  });
});
