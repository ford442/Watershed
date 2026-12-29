/** The race's screens (#671): this page's room against a friend's on an in-memory line. */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const kit = vi.hoisted(() => ({ pages: null as unknown as ReturnType<typeof import('../testing/raceTestKit').twoPages> }));
vi.mock('./pageRace', async () => {
  const { useSyncExternalStore } = await import('react');
  const { twoPages } = await import('../testing/raceTestKit');
  kit.pages = twoPages();
  const race = kit.pages.a;
  return { race, useRace: () => useSyncExternalStore(race.subscribe, race.getState) };
});

import { registerEnglish } from '../i18n/i18n';
import { race as raceEnglish } from '../i18n/en/lazy/race';
import { meet } from '../testing/raceTestKit';
import { RaceHud } from './RaceHud';
import { RaceLobby } from './RaceLobby';
import { RaceResults } from './RaceResults';

registerEnglish(raceEnglish);

const lobby = (props: Partial<Parameters<typeof RaceLobby>[0]> = {}) =>
  render(<RaceLobby handedOver={false} bootReady onOpenOptions={() => {}} onClose={() => {}} {...props} />);
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const settle = () => act(() => kit.pages.line.settle());

async function together(): Promise<void> {
  await act(() => meet(kit.pages));
}

async function racing(): Promise<void> {
  await together();
  act(() => {
    kit.pages.b.setReady(true);
    kit.pages.line.settle();
    kit.pages.a.setReady(true);
    kit.pages.line.settle();
    kit.pages.a.worldReady('KEY');
    kit.pages.b.worldReady('KEY');
    kit.pages.line.settle();
  });
  expect(kit.pages.a.getState().phase).toBe('racing');
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});
afterEach(() => {
  act(() => {
    kit.pages.a.leave();
    kit.pages.b.leave();
    kit.pages.line.settle();
  });
  vi.useRealTimers();
});

describe('the lobby', () => {
  it('makes an invite as a link and a QR code, and takes the answer by hand', async () => {
    lobby();
    fireEvent.click(screen.getAllByRole('radio')[1]!);
    await act(async () => fireEvent.click(button('MAKE AN INVITE')));
    expect(screen.getByLabelText<HTMLInputElement>('Invite link').value).toMatch(/^https:\/\/game\.test\/#race=/);
    expect(screen.getByRole('img', { name: 'QR code of the invite link' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Paste a race link'), { target: { value: 'half a li' } });
    fireEvent.click(button('OPEN'));
    expect(screen.getByRole('alert')).toHaveTextContent('That link is not complete');
  });

  it('connects to nobody until JOIN is pressed', async () => {
    act(() => kit.pages.b.invite());
    await act(async () => {});
    act(() => kit.pages.a.open(kit.pages.b.getState().link!));
    lobby();
    expect(kit.pages.a.getState().phase).toBe('idle');
    await act(async () => fireEvent.click(button('JOIN THE RACE')));
    expect(kit.pages.a.getState().phase).toBe('answering');
    expect(screen.getByLabelText<HTMLInputElement>('Answer link').value).toContain('#race=');
  });

  it('says what the friend picked and when they are ready, and waits for the engine to be up', async () => {
    const { rerender } = lobby({ bootReady: false });
    await together();
    expect(screen.getByTestId('race-friend')).toHaveTextContent('Runner · not ready');
    expect(button('READY')).toBeDisabled();
    act(() => {
      kit.pages.b.setReady(true);
      kit.pages.line.settle();
    });
    expect(screen.getByTestId('race-friend')).toHaveTextContent('Runner · ready');
    rerender(<RaceLobby handedOver={false} bootReady onOpenOptions={() => {}} onClose={() => {}} />);
    fireEvent.click(button('READY'));
    settle();
    expect(kit.pages.b.getState().phase).toBe('loading');
  });

  it('shows no league box in a build with no league', async () => {
    lobby();
    await together();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('says why the room is empty again', async () => {
    lobby();
    await together();
    act(() => {
      kit.pages.b.leave();
      kit.pages.line.settle();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Your friend left the room.');
  });
});

describe('the HUD and the results', () => {
  it('shows the gap with a glyph and a word, and a lost line without stopping the run', async () => {
    await racing();
    render(<RaceHud paused={false} />);
    act(() => {
      kit.pages.a.split(1, 5_000);
      kit.pages.b.split(1, 6_250);
      kit.pages.line.settle();
      vi.advanceTimersByTime(150);
    });
    const gap = screen.getByTestId('race-gap');
    expect(gap.dataset).toMatchObject({ kind: 'split', segment: '1', gapMs: '-1250', state: 'ahead' });
    expect(gap).toHaveTextContent(/▼.*AHEAD/i);
    act(() => kit.pages.line.cut());
    expect(screen.getByTestId('race-status')).toHaveTextContent('Connection lost.');
    expect(kit.pages.a.getState().phase).toBe('racing');
  });

  it('is up when I finish, and says who won once the friend has', async () => {
    await racing();
    render(<RaceResults />);
    expect(screen.queryByTestId('race-results')).toBeNull();
    act(() => {
      kit.pages.a.split(1, 5_000);
      kit.pages.a.finished(30_000, '{}');
      kit.pages.line.settle();
    });
    expect(screen.getByTestId('race-results').dataset['gapMs']).toBe('');
    expect(button('SAVE RUN RECORD')).toBeInTheDocument();
    act(() => {
      kit.pages.b.split(1, 5_500);
      kit.pages.b.finished(31_500, '{}');
      kit.pages.line.settle();
    });
    expect(screen.getByTestId('race-results').dataset['gapMs']).toBe('-1500');
    expect(screen.getByRole('status')).toHaveTextContent('You won by 01.50');
    expect(screen.getByRole('row', { name: /^1 .*0\.50/ })).toBeInTheDocument();
  });
});
