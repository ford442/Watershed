/**
 * The expedition's screens (#684 B), by role and name: the panel starts the river that was typed,
 * the cards say what is behind each gate and which side the vehicle is on, a wipeout says what it
 * cost, and the results draw the route the run took.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../../maps/levelsSync';
import { freshRun } from '../../sim/core/runScope';
import { recordDepth } from '../../systems/expedition/expeditionLedger';
import { createRoute, prepareFork, takeChannel } from '../../systems/expedition/expeditionRoute';
import { writableExpedition } from '../../systems/expedition/expeditionRun';
import { chargeExpeditionWipeout, beginExpedition, prepareExpeditionFork } from '../../systems/expedition/expeditionRuntime';
import { expeditionRuntime } from '../../systems/expedition/expeditionSimSystem';
import { RESERVES } from '../../systems/expedition/expeditionTables';
import { resetPersistenceForTests } from '../../systems/persistence/PersistenceSystem';
import { resetStoreForTests } from '../../systems/persistence/store';
import { expeditionRunKey } from '../../utils/runContext';
import ExpeditionOverlay from './ExpeditionOverlay';
import ExpeditionPanel from './ExpeditionPanel';
import { setForkReadout } from './forkReadout';
import { parseSeed, randomSeed, SEED_MAX } from './randomSeed';
import { clockText, timeGrade, warmthGrade } from './reserveGrades';

beforeEach(() => {
  localStorage.clear();
  resetStoreForTests();
  resetPersistenceForTests();
  setForkReadout(null);
  freshRun();
});

const SEED = 7;
const text = (el: Element | null) => el?.textContent ?? '';

describe('ExpeditionPanel', () => {
  const open = async (onStart = vi.fn()) => {
    await expeditionRuntime.load();
    render(<ExpeditionPanel bootReady onStart={onStart} onClose={() => {}} />);
    return { onStart, seed: screen.getByLabelText('River') as HTMLInputElement, launch: screen.getByRole('button', { name: 'LAUNCH' }) as HTMLButtonElement };
  };

  it('launches the river typed in, and only a river', async () => {
    const { onStart, seed, launch } = await open();
    expect(parseSeed(seed.value)).not.toBeNull();
    fireEvent.change(seed, { target: { value: 'left' } });
    expect(launch.disabled).toBe(true);
    expect(seed.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(seed, { target: { value: '4021' } });
    fireEvent.click(launch);
    expect(onStart).toHaveBeenCalledExactlyOnceWith('expedition', { expedition: { seed: 4021 }, vehicle: 'runner' });
  });

  it('says how deep this device has been, on this river and on any', async () => {
    recordDepth(expeditionRunKey('runner', 12), 6);
    recordDepth(expeditionRunKey('runner', 40), 3);
    const { seed } = await open();
    fireEvent.change(seed, { target: { value: '40' } });
    expect(text(document.querySelector('.xp-panel__best'))).toBe('Your deepest is 6, on river 12. Your deepest on this one is 3.');
  });

  it('draws rivers short enough to read out', () => {
    for (let i = 0; i < 50; i += 1) {
      const seed = randomSeed();
      expect(seed).toBeGreaterThan(0);
      expect(seed).toBeLessThanOrEqual(SEED_MAX);
      expect(parseSeed(String(seed))).toBe(seed);
    }
    for (const typed of ['', ' ', '-4', '1.5', '1234567', '0x10']) expect(parseSeed(typed), typed).toBeNull();
  });
});

describe('the fork’s cards', () => {
  const cards = () => screen.queryByRole('group', { name: 'The fork ahead' });

  it('come up at the pool, one for each side, and light the one being steered into', () => {
    beginExpedition(SEED, 'runner');
    prepareExpeditionFork();
    render(<ExpeditionOverlay part="hud" />);
    act(() => setForkReadout({ metres: 900, side: 0 }));
    expect(cards()).toBeNull();
    act(() => setForkReadout({ metres: 120, side: 1 }));
    const [left, right] = writableExpedition().view.fork!.channels!;
    const card = (name: string) => within(cards()!).getByRole('region', { name });
    for (const [name, channel] of [['Left', left], ['Right', right]] as const) {
      expect(text(card(name))).toContain(`${(Math.round(channel.length / 10) * 10).toLocaleString('en')} m long`);
      expect(text(card(name))).toContain(`${Math.round(channel.drop)} m down`);
      expect(within(card(name)).queryAllByRole('listitem')).toHaveLength(4 + channel.hazards.length + (channel.cache ? 1 : 0));
    }
    expect(text(card('Right'))).toContain('You are on this side');
    expect(text(card('Left'))).not.toContain('You are on this side');
    act(() => setForkReadout({ side: 0 }));
    expect(text(card('Left'))).toContain('You are on this side');
  });

  it('are not there until the channels are drawn', () => {
    beginExpedition(SEED, 'runner');
    render(<ExpeditionOverlay part="hud" />);
    act(() => setForkReadout({ metres: 50, side: 0 }));
    expect(cards()).toBeNull();
  });
});

describe('the reserves', () => {
  it('are named, not only coloured, and shown as a clock', () => {
    beginExpedition(SEED, 'runner');
    Object.assign(writableExpedition().view, { warmth: 0.4, time: 12, caches: 2 });
    render(<ExpeditionOverlay part="hud" />);
    const hud = screen.getByRole('region', { name: 'Expedition' });
    for (const want of ['Depth 1', 'Chilled', 'Nearly gone', '0:12', '2 caches']) expect(text(hud)).toContain(want);
    expect([0.9, 0.4, 0.1].map(warmthGrade)).toEqual(['ok', 'warn', 'bad']);
    expect([300, 45, 5].map(timeGrade)).toEqual(['ok', 'warn', 'bad']);
    expect([0, 59.2, 247].map(clockText)).toEqual(['0:00', '1:00', '4:07']);
  });

  it('a wipeout says what it was paid with', () => {
    beginExpedition(SEED, 'runner');
    writableExpedition().view.caches = 1;
    chargeExpeditionWipeout();
    const { unmount } = render(<ExpeditionOverlay part="wipeout" />);
    expect(text(screen.getByRole('status'))).toContain('Your cache paid for that one.');
    unmount();
    chargeExpeditionWipeout();
    render(<ExpeditionOverlay part="wipeout" />);
    expect(text(screen.getByRole('status'))).toContain(`${RESERVES.warmth.wipeout * 100}% warmth and ${RESERVES.time.wipeout} s.`);
  });
});

describe('ExpeditionResults', () => {
  const finish = (depth: number) => {
    beginExpedition(SEED, 'runner');
    const route = createRoute(SEED);
    for (let i = 1; i < depth; i += 1) {
      prepareFork(route);
      takeChannel(route, (i % 2) as 0 | 1);
    }
    Object.assign(writableExpedition().view, { reaches: route.reaches, depth, over: 'time', wipeouts: 1 });
    return route.reaches;
  };

  it('gives the depth, why it ended, and the route with what was turned down', () => {
    const reaches = finish(4);
    render(<ExpeditionOverlay part="results" />);
    const card = screen.getByTestId('expedition-results');
    for (const want of ['Depth 4', 'Your time ran out.', 'Your deepest yet', `River ${SEED}`, '1 wipeout']) expect(text(card)).toContain(want);
    const route = within(screen.getByRole('figure', { name: 'The route you took' })).getAllByRole('listitem').map(text);
    expect(route).toHaveLength(4);
    expect(route[0]).toBe('Depth 1: The long way');
    reaches.slice(1).forEach((reach, i) => expect(reach.other && route[i + 1]).toMatch(/^Depth \d: The .+, not The .+$/));
  });

  it('is only a best when it is deeper than the one before it', () => {
    finish(4);
    setForkReadout({ best: { depth: 5, seed: 1 } });
    render(<ExpeditionOverlay part="results" />);
    expect(text(screen.getByTestId('expedition-results'))).toContain('Your deepest is 5.');
    expect(screen.queryByText('Your deepest yet')).toBeNull();
  });

  it('offers the same river, another one, and the menu', () => {
    finish(2);
    const onAgain = vi.fn();
    const onNewRiver = vi.fn();
    const onReturnToMenu = vi.fn();
    render(<ExpeditionOverlay part="results" onAgain={onAgain} onNewRiver={onNewRiver} onReturnToMenu={onReturnToMenu} />);
    for (const name of ['SAME RIVER', 'NEW RIVER', 'MENU']) fireEvent.click(screen.getByRole('button', { name }));
    expect(onAgain).toHaveBeenCalledOnce();
    expect(onReturnToMenu).toHaveBeenCalledOnce();
    expect(onNewRiver.mock.calls[0]![0]).toBeGreaterThan(0);
  });
});
