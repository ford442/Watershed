/**
 * Options → Saved data (#578 D.1): export, and an import that shows its plan and writes nothing
 * until it is confirmed.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataSection } from './DataSection';
import { resetStoreForTests, STORE_KEYS, storeGet } from '../../systems/persistence/store';
import { buildRunKey, getDefaultPersistence, getRunBest, loadPersistence, resetPersistenceForTests, savePersistence } from '../../systems/persistence/PersistenceSystem';
import { resetHistoryStoreForTests } from '../../systems/history/historyStore';
import { encodeProfile } from '../../systems/profile/profile';

const KEY = buildRunKey('meander', 7);
const incoming = () =>
  encodeProfile(
    {
      save: { ...getDefaultPersistence(), runs: { [KEY]: { bestScore: 10, bestAirTime: 1, bestTimeMs: 61_000, ghostData: 'G' } }, completedMaps: ['meander'] },
      settings: { state: { fov: 101 }, version: 4 },
    },
    1,
  );

const pick = async (container: HTMLElement, text: string, name = 'p.wsprofile') => {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [new File([text], name)] } });
  });
};

const reload = vi.fn();
const realLocation = window.location;
beforeEach(() => {
  localStorage.clear();
  resetStoreForTests();
  resetPersistenceForTests();
  resetHistoryStoreForTests();
  reload.mockClear();
  Object.defineProperty(window, 'location', { configurable: true, value: { ...realLocation, reload } });
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => Object.defineProperty(window, 'location', { configurable: true, value: realLocation }));

describe('DataSection', () => {
  it('exports a .wsprofile download', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<DataSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Export profile' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/^Saved watershed-\d{4}-\d{2}-\d{2}\.wsprofile\.$/));
    expect(click).toHaveBeenCalled();
    click.mockRestore();
  });

  it('shows what an import would do and writes nothing until it is confirmed', async () => {
    savePersistence({ ...getDefaultPersistence(), runs: { [KEY]: { bestScore: 5, bestAirTime: 0, bestTimeMs: 90_000, ghostData: 'LOCAL' } } });
    const { container } = render(<DataSection />);
    await pick(container, incoming());
    expect(await screen.findByText('In this file: 1 personal bests, 0 runs, 0 rivers.')).toBeTruthy();

    // Merge is the default: it keeps settings and adds only what is missing.
    expect(screen.getByText('Keeps yours: settings')).toBeTruthy();
    expect(screen.getByText('Adds to: bests, ghosts and progress')).toBeTruthy();
    // Nothing has been written.
    expect(getRunBest(KEY).ghostData).toBe('LOCAL');
    expect(storeGet(STORE_KEYS.settings)).toBeNull();

    // Replace says it overwrites, and warns.
    fireEvent.click(screen.getByRole('radio', { name: 'Replace' }));
    expect(await screen.findByText('Replaces: bests, ghosts and progress')).toBeTruthy();
    expect(screen.getByText(/cannot be undone/)).toBeTruthy();
    expect(getRunBest(KEY).ghostData).toBe('LOCAL');

    // Cancel leaves everything.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'Import and restart' })).toBeNull();
    expect(getRunBest(KEY).ghostData).toBe('LOCAL');
    expect(reload).not.toHaveBeenCalled();
  });

  it('writes the merge on confirm and restarts', async () => {
    savePersistence({ ...getDefaultPersistence(), runs: { [KEY]: { bestScore: 5, bestAirTime: 0, bestTimeMs: 90_000, ghostData: 'LOCAL' } } });
    const { container } = render(<DataSection />);
    await pick(container, incoming());
    fireEvent.click(await screen.findByRole('button', { name: 'Import and restart' }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(loadPersistence().runs[KEY]).toMatchObject({ bestTimeMs: 61_000, ghostData: 'G' }); // the faster PB wins
    expect(storeGet(STORE_KEYS.settings)).toBeNull(); // a merge never touches settings
  });

  it('refuses a file that is not a profile, and one from a newer game', async () => {
    const { container } = render(<DataSection />);
    await pick(container, '{nope');
    expect((await screen.findByRole('alert')).textContent).toMatch(/not a profile file the game can read/);
    await pick(container, '{"wsprofile":99,"encoding":"deflate-base64url","data":"x"}');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/newer version of the game/));
    expect(screen.queryByRole('button', { name: 'Import and restart' })).toBeNull();
  });
});
