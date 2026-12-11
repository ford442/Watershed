/**
 * The challenge card (#578 D.2): a `#challenge=` link or a file in, a fair race out, and a
 * plain-words refusal for anything unfair or damaged.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ChallengeCard from './ChallengeCard';
import { exportGhostToJson, type WsGhostFile } from '../systems/ghost/ghostExport';
import { constantWeatherScript } from '../systems/weather/weatherScript';
import { DEFAULT_LOADOUT_ID } from '../systems/survival';
import { getRivalGhost, resetPersistenceForTests } from '../systems/persistence/PersistenceSystem';
import { resetStoreForTests } from '../systems/persistence/store';
import { DEFAULT_RUN_CONDITIONS } from '../systems/journey/runSessionTypes';
import {
  encodeChallengeFile,
  encodeChallengePayload,
  type Challenge,
} from '../systems/challenge/challengeShare';

const conditions = { ...DEFAULT_RUN_CONDITIONS, weatherScript: constantWeatherScript({ type: 'rain', intensity: 0.6, transition: 1, rippleStrength: 0 }) };
const ghost = JSON.parse(
  exportGhostToJson('meander', 83_210, 'AAECAw', [{ segmentIndex: 0, tMs: 9_000, speed: 12 }], { launchHour: 14, hydroEventHash: 'abc123' }, { vehicle: 'runner', conditions }),
) as WsGhostFile;
const challenge: Challenge = { map: 'meander', launchHour: 14, conditions, vehicle: 'runner', name: 'Rain at two', ghost };

const originalUrl = window.location.href;
afterEach(() => window.history.replaceState({}, '', originalUrl));
beforeEach(() => {
  window.history.replaceState({}, '', '/');
  localStorage.clear();
  resetStoreForTests();
  resetPersistenceForTests();
});

describe('ChallengeCard', () => {
  it('offers only a file picker when there is no link', () => {
    render(<ChallengeCard bootReady onStart={() => {}} loadoutId={DEFAULT_LOADOUT_ID} />);
    expect(screen.getByRole('button', { name: 'Open a .wschallenge file' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'RACE THIS CHALLENGE' })).toBeNull();
  });

  it('reads the page’s #challenge= link, makes the ghost the rival and races on its hour and weather', async () => {
    window.history.replaceState({}, '', `/#challenge=${encodeChallengePayload(challenge)}`);
    const onStart = vi.fn();
    render(<ChallengeCard bootReady onStart={onStart} loadoutId={DEFAULT_LOADOUT_ID} />);
    expect(await screen.findByText('“Rain at two”')).toBeTruthy();
    expect(screen.getByText('Meander to Waterfall · H14:00 · Rain')).toBeTruthy();
    expect(screen.getByText('Their ghost: 1:23.21')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'RACE THIS CHALLENGE' }));
    // Their ghost is this map's rival now…
    expect(getRivalGhost('meander')).toMatchObject({ mapId: 'meander', timeMs: 83_210 });
    // …and the run starts on their hour and weather (a campaign map: no player river).
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onStart.mock.calls[0]![0]).toBe('meander');
    expect(onStart.mock.calls[0]![1]).toMatchObject({ launchHour: 14, vehicle: 'runner', journeyMode: 'single', conditions });
    expect(onStart.mock.calls[0]![1]).not.toHaveProperty('userRiver');
    expect(window.location.hash).toBe(''); // the fragment is spent
  });

  it('refuses an unfair link in words and offers no race', async () => {
    // Hand-built: the ghost ran at 14:00 but the link says 15:00.
    const { encodePayload } = await import('../systems/share/payloadCodec');
    const unfair = encodePayload({ map: 'meander', launchHour: 15, conditions, vehicle: 'runner', ghost });
    window.history.replaceState({}, '', `/#challenge=${unfair}`);
    render(<ChallengeCard bootReady onStart={() => {}} loadoutId={DEFAULT_LOADOUT_ID} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/different launch hour than it says/);
    expect(screen.queryByRole('button', { name: 'RACE THIS CHALLENGE' })).toBeNull();
  });

  it('refuses a damaged link', async () => {
    window.history.replaceState({}, '', '/#challenge=!!!!');
    render(<ChallengeCard bootReady onStart={() => {}} loadoutId={DEFAULT_LOADOUT_ID} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('That is not a challenge the game can read.');
  });

  it('opens a .wschallenge file', async () => {
    const { container } = render(<ChallengeCard bootReady onStart={() => {}} loadoutId={DEFAULT_LOADOUT_ID} />);
    const file = new File([encodeChallengeFile({ ...challenge, ghost: undefined })], 'x.wschallenge', { type: 'application/json' });
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } });
    });
    await waitFor(() => expect(screen.getByText('No ghost: race the river and the hour.')).toBeTruthy());
    expect(screen.queryByText(/Their ghost becomes your rival/)).toBeNull();
  });

  it('keeps RACE disabled until the world is ready', async () => {
    window.history.replaceState({}, '', `/#challenge=${encodeChallengePayload(challenge)}`);
    render(<ChallengeCard bootReady={false} onStart={() => {}} loadoutId={DEFAULT_LOADOUT_ID} />);
    expect(((await screen.findByRole('button', { name: 'RACE THIS CHALLENGE' })) as HTMLButtonElement).disabled).toBe(true);
  });
});
