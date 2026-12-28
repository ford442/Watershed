/**
 * The league client's two stores and its calls (#660 C): what is sent, when, and what is kept.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config/league', () => ({ LEAGUE_URL: 'https://league.test' }));

import { LEAGUE_FORGET_MESSAGE } from '../../platform/swRoutes';
import { resetStoreForTests } from '../persistence/store';
import { finishLeaving, getLeagueDevice, isLeavingLeague, joinLeague } from './leagueDevice';
import { leaveLeague } from './leaveLeague';
import { LEAGUE_QUEUE_MAX, flushLeagueRuns, getLeagueRuns, queueLeagueRun, submissionBody } from './submitQueue';

interface Sent {
  method: string;
  path: string;
  key: string | null;
  body: unknown;
  text: string | undefined;
}
const sent: Sent[] = [];
/** Answers in order of asking; a string is an error code, null is no network. */
let answer: (request: Sent) => { status: number; body: unknown } | null;

beforeEach(() => {
  localStorage.clear();
  resetStoreForTests();
  sent.length = 0;
  answer = ({ path, body }) =>
    path === '/v1/devices' ? { status: 201, body: { name: (body as { name: string }).name } } : { status: 202, body: { id: 'sub-1', status: { state: 'queued' } } };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const text = init.body as string | undefined;
    const request = {
      method: init.method!,
      path: url.replace('https://league.test', ''),
      key: headers['authorization']?.replace('Bearer ', '') ?? null,
      body: text === undefined ? undefined : (JSON.parse(text) as unknown),
      text,
    };
    sent.push(request);
    const reply = answer(request);
    if (!reply) throw new TypeError('no network');
    return new Response(reply.status === 204 ? null : JSON.stringify(reply.body), { status: reply.status });
  });
});

const RUN = { run: '{"wsrun":1,"x":1.50}', river: null, timeMs: 61_000, startedAt: 1_000, finishedAt: 62_000 };
const settle = () => flushLeagueRuns();

describe('joining', () => {
  it('sends a name and a fresh random key, and nothing before that', async () => {
    expect(getLeagueDevice()).toBeNull();
    expect(queueLeagueRun(RUN)).toBeNull();
    await flushLeagueRuns();
    expect(sent).toEqual([]);
    expect(await joinLeague('  Ann  ')).toEqual({ ok: true, value: { name: 'Ann' } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: 'POST', path: '/v1/devices', body: { name: 'Ann' } });
    expect(sent[0]!.key).toMatch(/^[\w-]{43}$/);
    expect(getLeagueDevice()).toMatchObject({ name: 'Ann', key: sent[0]!.key });
  });

  it('keeps the key across a rename, and refuses a bad name without asking', async () => {
    await joinLeague('Ann');
    await joinLeague('Bea');
    expect(sent[1]!.key).toBe(sent[0]!.key);
    expect(getLeagueDevice()!.name).toBe('Bea');
    expect(await joinLeague('\u202e')).toEqual({ ok: false, error: 'bad_name' });
    expect(sent).toHaveLength(2);
  });

  it('is not joined when the service could not be reached', async () => {
    answer = () => null;
    expect(await joinLeague('Ann')).toEqual({ ok: false, error: 'offline' });
    expect(getLeagueDevice()).toBeNull();
  });
});

describe('the queue', () => {
  beforeEach(async () => {
    await joinLeague('Ann');
    sent.length = 0;
  });

  it('sends the record as the text it is, then keeps only the receipt', async () => {
    const id = queueLeagueRun({ ...RUN, river: '{"a":1.0}' });
    await settle();
    expect(sent[0]!.text).toContain('"run":{"wsrun":1,"x":1.50},"river":{"a":1.0}}');
    expect(sent[0]!.body).toMatchObject({ startedAt: 1_000, finishedAt: 62_000, sentAt: expect.any(Number) as number });
    expect(getLeagueRuns()).toEqual([
      { id, timeMs: 61_000, startedAt: 1_000, finishedAt: 62_000, submission: 'sub-1', status: { state: 'queued' } },
    ]);
  });

  it('keeps a run through a dead network and sends it on the next visit', async () => {
    answer = () => null;
    queueLeagueRun(RUN);
    await settle();
    expect(getLeagueRuns()[0]).toMatchObject({ run: RUN.run });
    answer = () => ({ status: 202, body: { id: 'sub-2', status: { state: 'queued' } } });
    await flushLeagueRuns();
    expect(getLeagueRuns()[0]).toMatchObject({ submission: 'sub-2' });
    expect(getLeagueRuns()[0]!.run).toBeUndefined();
  });

  it('waits as long as the service says, and stops asking when it says no', async () => {
    answer = () => ({ status: 503, body: { error: 'busy', retryAfterSec: 60 } });
    queueLeagueRun(RUN);
    await settle();
    expect(getLeagueRuns()[0]!.notBefore).toBeGreaterThan(Date.now() + 50_000);
    const asked = sent.length;
    await flushLeagueRuns();
    expect(sent).toHaveLength(asked);

    answer = () => ({ status: 422, body: { error: 'too_old' } });
    queueLeagueRun({ ...RUN, startedAt: 2 });
    await settle();
    expect(getLeagueRuns()[1]).toMatchObject({ refused: 'too_old' });
    expect(getLeagueRuns()[1]!.run).toBeUndefined();
  });

  it('asks about a sent run until it is decided', async () => {
    queueLeagueRun(RUN);
    await settle();
    answer = () => ({ status: 200, body: { id: 'sub-1', status: { state: 'ranked', board: 'b', rank: 3, timeMs: 61_000, best: true } } });
    await flushLeagueRuns();
    expect(getLeagueRuns()[0]!.status).toMatchObject({ state: 'ranked', rank: 3 });
    const asked = sent.length;
    await flushLeagueRuns();
    expect(sent).toHaveLength(asked);
  });

  it(`holds the last ${LEAGUE_QUEUE_MAX}`, async () => {
    answer = () => null;
    for (let i = 0; i < LEAGUE_QUEUE_MAX + 2; i += 1) queueLeagueRun({ ...RUN, startedAt: i });
    await settle();
    expect(getLeagueRuns().map((run) => run.startedAt)).toEqual([2, 3, 4, 5, 6]);
  });

  it('writes a body the service parses', () => {
    const body = submissionBody({ id: 'x', timeMs: 1, startedAt: 1, finishedAt: 2, run: '{}' }, 3);
    expect(JSON.parse(body)).toMatchObject({ startedAt: 1, finishedAt: 2, sentAt: 3, run: {}, river: null });
  });
});

describe('leaving', () => {
  it('drops what was waiting, tells the service worker, and asks until the erasure is confirmed', async () => {
    const postMessage = vi.fn();
    vi.stubGlobal('navigator', { serviceWorker: { controller: { postMessage } } });
    await joinLeague('Ann');
    const key = getLeagueDevice()!.key;
    answer = () => null;
    queueLeagueRun(RUN);
    await settle();
    expect(await leaveLeague()).toBe(false);
    expect(getLeagueRuns()).toEqual([]);
    expect(postMessage).toHaveBeenCalledWith({ type: LEAGUE_FORGET_MESSAGE });
    // Out from this moment, whatever the network does.
    expect(getLeagueDevice()).toBeNull();
    expect(isLeavingLeague()).toBe(true);
    expect(queueLeagueRun(RUN)).toBeNull();

    answer = () => ({ status: 204, body: null });
    expect(await finishLeaving()).toBe(true);
    expect(sent.at(-1)).toMatchObject({ method: 'DELETE', path: '/v1/devices/me', key });
    expect(isLeavingLeague()).toBe(false);
    // Joining again is somebody new.
    answer = ({ body }) => ({ status: 201, body: { name: (body as { name: string }).name } });
    await joinLeague('Ann');
    expect(getLeagueDevice()!.key).not.toBe(key);
  });
});
