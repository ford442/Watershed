/**
 * The league's screens (#660 C): off until joined, what a board offers, and what a run is started
 * with. Role / name selectors only.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config/league', () => ({ LEAGUE_URL: 'https://league.test' }));
vi.mock('../../experience/league/leagueClockChunk', () => ({ leagueClockChunk: { get: () => ({}), load: async () => ({}) } }));
const loadRival = vi.hoisted(() => vi.fn(async (_url: string, _mapId: string) => true));
vi.mock('../../systems/ghost/rivalGhostUrl', async (original) => ({ ...(await original<object>()), importRivalGhost: loadRival }));

import { dailyDateKey, dailyRiverFor } from '../../systems/daily/dailyRiver';
import { createUserRiver } from '../../systems/map/userRiverSession';
import { DEFAULT_RUN_CONDITIONS } from '../../systems/journey/runSessionTypes';
import { getLeagueDevice, joinLeague } from '../../systems/league/leagueDevice';
import { clearLeagueRuns, queueLeagueRun } from '../../systems/league/submitQueue';
import { resetStoreForTests } from '../../systems/persistence/store';
import type { LeagueBoardReply, LeagueEntry } from '../../systems/runRecord/leagueContract';
import { setLeagueRunStatus } from '../../experience/league/leagueRunStatus';
import lumber from '../../maps/lumber_flume.json';
import FriendRaceBox from './FriendRaceBox';
import LeaguePanel from './LeaguePanel';
import LeagueRunLine from './LeagueRunLine';
import LeagueSection from './LeagueSection';
import RaceButton from './RaceButton';

const river = createUserRiver('x', lumber as never);
const RIVER_BOARD = `river_${river.hash}_2026-W52_raft_a0_h14`;
const entry = (over: Partial<LeagueEntry>): LeagueEntry => ({ id: 'e1', rank: 1, name: 'Ann', timeMs: 61_234, at: 0, ghost: true, mine: false, ...over }) as LeagueEntry;
let board: Partial<LeagueBoardReply>;
let status: unknown;
const asked: string[] = [];

beforeEach(async () => {
  localStorage.clear();
  resetStoreForTests();
  clearLeagueRuns();
  asked.length = 0;
  loadRival.mockClear();
  board = { season: 2, state: 'open', total: 2, entries: [entry({}), entry({ id: 'e2', rank: 2, name: 'Bo', timeMs: 70_000, mine: true })], mine: null };
  status = { state: 'queued' };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = url.replace('https://league.test', '');
    asked.push(`${init.method} ${path}`);
    const reply = (body: unknown, code = 200) => new Response(code === 204 ? null : JSON.stringify(body), { status: code });
    if (path === '/v1/devices') return reply({ name: (JSON.parse(init.body as string) as { name: string }).name }, 201);
    if (path === '/v1/devices/me') return reply(null, 204);
    if (path.endsWith('/rival')) return reply({ rival: entry({}) });
    if (path.startsWith('/v1/boards/')) return reply({ board: path.slice(11), ...board });
    if (path === '/v1/rivers')
      return reply({ week: '2026-W52', rivers: [{ river: river.hash, name: 'Lumber Run', week: '2026-W52', entries: 1, boards: [{ board: RIVER_BOARD, entries: 1 }] }] });
    if (path.startsWith('/v1/rivers/')) return reply(lumber);
    if (path.startsWith('/v1/submissions')) return reply({ id: 's1', status });
    return reply({ error: 'not_found' }, 404);
  });
});

describe('Options: the Ghost League', () => {
  it('is off and sends nothing until the player joins; leaving asks first, then erases', async () => {
    render(<LeagueSection />);
    expect(screen.getByText(/^Off\. Join to race/)).toBeTruthy();
    expect(asked).toEqual([]);
    const join = screen.getByRole<HTMLButtonElement>('button', { name: 'Join' });
    expect(join.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Name on the boards'), { target: { value: 'Ann' } });
    fireEvent.click(join);
    expect(await screen.findByText('In the league as Ann')).toBeTruthy();
    expect(asked).toEqual(['POST /v1/devices']);

    fireEvent.click(screen.getByRole('button', { name: 'Leave the league' }));
    expect(getLeagueDevice()).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Leave and erase' }));
    expect(await screen.findByText(/^You have left\. Everything/)).toBeTruthy();
    expect(asked.at(-1)).toBe('DELETE /v1/devices/me');
  });

  it('says what is wrong with a name', async () => {
    render(<LeagueSection />);
    fireEvent.change(screen.getByLabelText('Name on the boards'), { target: { value: '!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(asked).toEqual([]);
  });
});

describe('the boards', () => {
  const open = () => {
    const onStart = vi.fn();
    const onClose = vi.fn();
    render(<LeaguePanel onClose={onClose} onStart={onStart} />);
    return { onStart, onClose };
  };

  it('are readable without joining, and offer no race', async () => {
    open();
    const table = await screen.findByRole('table');
    expect(within(table).getByText('1:01.23')).toBeTruthy();
    expect(within(table).getByText('Bo', { exact: false }).textContent).toContain('Bo');
    expect(screen.queryByRole('button', { name: /RACE THE TIME/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Race the ghost/ })).toBeNull();
  });

  it('race the time just above on today’s river, as a league run on the day’s setup', async () => {
    await joinLeague('Bo');
    const { onStart, onClose } = open();
    fireEvent.click(await screen.findByRole('button', { name: 'RACE THE TIME JUST ABOVE YOURS' }));
    await waitFor(() => expect(onStart).toHaveBeenCalled());
    const daily = dailyRiverFor(dailyDateKey(Date.now()));
    expect(loadRival).toHaveBeenCalledWith('https://league.test/v1/entries/e1/ghost', daily.mapId);
    expect(onStart).toHaveBeenCalledWith(daily.mapId, expect.objectContaining({ league: true, launchHour: daily.launchHour, conditions: daily.conditions, placedCacheIds: [] }));
    expect(onClose).toHaveBeenCalled();
  });

  it('do not race yesterday’s river', async () => {
    await joinLeague('Bo');
    open();
    fireEvent.click(screen.getByRole('radio', { name: 'Yesterday' }));
    await screen.findByRole('table');
    expect(screen.queryByRole('button', { name: /RACE THE TIME/ })).toBeNull();
  });

  it('race a player river as its board says: the level from the league, its vehicle and hour', async () => {
    await joinLeague('Bo');
    const { onStart } = open();
    fireEvent.click(screen.getByRole('radio', { name: 'Player rivers' }));
    fireEvent.click(await screen.findByRole('radio', { name: /14:00/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Race the ghost of Ann, rank 1' }));
    await waitFor(() => expect(onStart).toHaveBeenCalled());
    const [mapId, options] = onStart.mock.calls[0] as [string, { userRiver: { hash: string } }];
    expect(mapId).toBe('meander');
    expect(options).toMatchObject({ league: true, vehicle: 'raft', launchHour: 14, conditions: DEFAULT_RUN_CONDITIONS });
    expect(options.userRiver.hash).toBe(river.hash);
  });

  it('will not race a level that is not the river it was asked for', async () => {
    await joinLeague('Bo');
    const { onStart } = open();
    const honest = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) =>
      url.endsWith(`/v1/rivers/${river.hash}`)
        ? new Response(JSON.stringify({ ...lumber, segments: lumber.segments.map((s) => ({ ...s, width: 40 })) }))
        : honest(url, init),
    );
    fireEvent.click(screen.getByRole('radio', { name: 'Player rivers' }));
    fireEvent.click(await screen.findByRole('radio', { name: /14:00/ }));
    fireEvent.click(await screen.findByRole('button', { name: /RACE THE TIME/ }));
    expect((await screen.findByRole('alert')).textContent).toContain('That river could not be loaded.');
    expect(onStart).not.toHaveBeenCalled();
  });

  it('say when a season is closed, and when the league is out of reach', async () => {
    board.state = 'frozen';
    open();
    expect(await screen.findByText(/^This season is closed/)).toBeTruthy();
    vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('offline')));
    fireEvent.click(screen.getByRole('radio', { name: 'Yesterday' }));
    expect((await screen.findByRole('alert')).textContent).toBe('The league could not be reached.');
  });
});

describe('the race button', () => {
  it('is there for a joined device only', async () => {
    const onRace = vi.fn();
    const { rerender } = render(<RaceButton className="x" disabled={false} onRace={onRace} />);
    expect(screen.queryByRole('button')).toBeNull();
    await joinLeague('Ann');
    rerender(<RaceButton className="x" disabled={false} onRace={onRace} river="Drop" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Race Drop for the board' }));
    expect(onRace).toHaveBeenCalled();
  });
});

describe('the results line', () => {
  it('follows the run from the queue to its rank', async () => {
    await joinLeague('Ann');
    const id = queueLeagueRun({ run: '{}', river: null, timeMs: 1, startedAt: 1, finishedAt: 2 });
    setLeagueRunStatus({ state: 'finished', queued: id });
    render(<LeagueRunLine />);
    status = { state: 'ranked', board: 'b', rank: 3, timeMs: 1, best: true };
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/being checked|rank 3/));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('verified, rank 3'), { timeout: 6_000 });
  }, 10_000);

  it('says why a run was not sent, and nothing about an ordinary one', () => {
    setLeagueRunStatus({ state: 'void', reason: 'settings' });
    const { unmount } = render(<LeagueRunLine />);
    expect(screen.getByRole('status').textContent).toContain('graphics quality or an assist changed');
    unmount();
    setLeagueRunStatus({ state: 'none' });
    render(<LeagueRunLine />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('the box for a race with a friend (#671)', () => {
  it('is not there for a device that has not joined, and hands its tick to the room once it has', async () => {
    const onChange = vi.fn();
    const { rerender } = render(<FriendRaceBox checked={false} onChange={onChange} />);
    expect(screen.queryByRole('checkbox')).toBeNull();
    await act(async () => void (await joinLeague('Ann')));
    rerender(<FriendRaceBox checked={false} onChange={onChange} />);
    const box = screen.getByRole('checkbox');
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(true);
  });
});
