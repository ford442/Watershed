/** The HTTP surface, the queue and the boards, on Postgres, with a pretend verifier (support.ts). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LeagueBoardReply } from '../../src/systems/runRecord/leagueContract.ts';
import { BuildRegistry } from '../src/builds/registry.ts';
import { DEFAULT_LIMITS } from '../src/config.ts';
import { connect, migrate, type Db } from '../src/db/database.ts';
import { acceptSubmission, type Accepted } from '../src/http/intake.ts';
import { eraseDevice, forgetOld, removeEntry } from '../src/maintenance.ts';
import { admitBuilds } from '../src/seasons/seasons.ts';
import { VerificationTimeout } from '../src/verify/pool.ts';
import { answered, build, createDatabase, daily, DAY, NOW, Player, rigUp, stubSubmission, type Rig } from './support.ts';

const BOARD = `daily_${DAY}_runner_a0_h07`;
const quiet = { info: () => undefined };
let rig: Rig;

const admit = (r: Rig, builds = [build('new', 1)]) =>
  admitBuilds({ sql: r.sql, blobs: r.blobs, pool: r.pool, registry: { builds } as never, top: 5, now: () => r.clock.now, log: quiet });

/** Run inputs → the time it finishes in, on the day's board. */
const timed = (r: Rig, times: Record<string, number>) => {
  r.answer = (job) => {
    if (job.kind !== 'run') return new Error('no river here');
    const { inputs } = JSON.parse(job.record) as { inputs: string };
    return times[inputs] === undefined ? { verdict: 'mismatch', reasons: ['finishStep: 1 ≠ 2'] } : answered(times[inputs], daily());
  };
};

/** Submissions of one device must not overlap: number them back in time. */
let nth = 0;
const run = (inputs: string) => {
  nth += 1;
  return stubSubmission(inputs, { startedAt: NOW - nth * 200_000, finishedAt: NOW - nth * 200_000 + 105_000 });
};

/** `sql`, with `first` run to its end before the first query whose text holds `marker`. */
const beforeQuery = (sql: Db, marker: string, first: () => Promise<void>): Db => {
  let waiting = true;
  return ((strings: TemplateStringsArray, ...values: never[]) => {
    if (!waiting || !strings.join('?').includes(marker)) return sql(strings, ...values);
    waiting = false;
    return (async () => {
      await first();
      return sql(strings, ...values);
    })();
  }) as unknown as Db;
};

beforeEach(async () => {
  nth = 0;
  rig = await rigUp([build('new', 1)]);
  await admit(rig);
});
afterEach(() => rig.close());

describe('devices', () => {
  it('joins, renames and refuses a name with nothing in it', async () => {
    const player = new Player(rig.app);
    expect(await player.call('POST', '/v1/devices', { name: ' Ann\u202E  Lee ' })).toMatchObject({ status: 201, body: { name: 'Ann Lee' } });
    expect(await player.call('POST', '/v1/devices', { name: 'Bo' })).toMatchObject({ status: 200, body: { name: 'Bo' } });
    expect(await player.call('POST', '/v1/devices', { name: '\u200b\u200b' })).toMatchObject({ status: 422, body: { error: 'bad_name' } });
    expect(await player.call('POST', '/v1/devices', {})).toMatchObject({ status: 422 });
    const rows = await rig.sql`select name, octet_length(key_hash) as bytes, encode(key_hash, 'escape') as key from league.devices`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'Bo', bytes: 32 });
    expect(rows[0]!['key']).not.toContain(player.key);
  });

  it('knows nobody without a well-formed key', async () => {
    const reply = await rig.app.inject({ method: 'POST', url: '/v1/devices', headers: { authorization: 'Bearer short' }, payload: { name: 'Ann' } });
    expect(reply.statusCode).toBe(401);
    expect(await new Player(rig.app).submit(run('a1'))).toMatchObject({ status: 401, body: { error: 'unknown_device' } });
  });

  it('limits new devices from one address, not from another', async () => {
    for (let i = 0; i < 10; i += 1) await Player.join(rig.app, `Player ${i}`, '198.51.100.1');
    const extra = await new Player(rig.app, '198.51.100.1').call('POST', '/v1/devices', { name: 'One more' });
    expect(extra).toMatchObject({ status: 429, body: { error: 'too_many_requests' } });
    expect(Number(extra.headers['retry-after'])).toBeGreaterThan(0);
    await Player.join(rig.app, 'Elsewhere', '198.51.100.2');
  });
});

describe('a submission', () => {
  it('is queued, verified and ranked by the re-simulated time, never the claim', async () => {
    timed(rig, { fast: 80_000, slow: 90_000 });
    const [ann, bo] = [await Player.join(rig.app, 'Ann'), await Player.join(rig.app, 'Bo')];
    const queued = await ann.submit(run('slow'));
    expect(queued).toMatchObject({ status: 202, body: { status: { state: 'queued' }, verified: null } });
    await bo.submit(run('fast'));
    await rig.drain();
    expect((await ann.call('GET', `/v1/submissions/${queued.body.id}`)).body).toEqual({
      id: queued.body.id,
      status: { state: 'ranked', board: BOARD, season: 1, rank: 2, timeMs: 90_000, best: true },
      verified: { steps: 6000, timeMs: 90_000, finalChecksum: 'a4da233b', build: 'new' },
    });
    // Another device's submission does not exist for you.
    expect((await bo.call('GET', `/v1/submissions/${queued.body.id}`)).status).toBe(404);

    const { body: board } = (await ann.call('GET', `/v1/boards/${BOARD}`)) as { body: LeagueBoardReply };
    expect(board).toMatchObject({ season: 1, state: 'open', total: 2, mine: null });
    expect(board.entries.map((e) => [e.rank, e.name, e.timeMs, e.ghost, e.mine])).toEqual([
      [1, 'Bo', 80_000, true, false],
      [2, 'Ann', 90_000, true, true],
    ]);
    const stranger = await rig.app.inject({ url: `/v1/boards/${BOARD}` });
    expect(stranger.json().entries.map((e: { mine: boolean }) => e.mine)).toEqual([false, false]);
    expect(stranger.headers['cache-control']).toMatch(/public/);
  });

  it('keeps a device’s best, and only that run’s record', async () => {
    timed(rig, { first: 90_000, worse: 95_000, better: 85_000 });
    const ann = await Player.join(rig.app, 'Ann');
    for (const inputs of ['first', 'worse', 'better']) {
      const { body } = await ann.submit(run(inputs));
      await rig.drain();
      const { status } = (await ann.call('GET', `/v1/submissions/${body.id}`)).body;
      expect(status).toMatchObject({ state: 'ranked', best: inputs !== 'worse' });
    }
    expect((await ann.call('GET', `/v1/boards/${BOARD}`)).body.entries).toMatchObject([{ timeMs: 85_000 }]);
    const [entry] = await rig.sql`select record_blob, ghost_blob from league.entries`;
    expect(await rig.blobs.get(entry!['record_blob'])).toContain('better');
    expect(JSON.parse((await rig.blobs.get(entry!['ghost_blob']))!)).toEqual({ ghost: 85_000 });
    const kept = await rig.sql`select record_blob from league.submissions where record_blob is not null order by received_at`;
    // `first`'s row still names a file that went with the better run; nothing reads it again.
    expect(await Promise.all(kept.map((r) => rig.blobs.get(r['record_blob'])))).toEqual([null, expect.stringContaining('better')]);
  });

  it('sent twice is one submission; another device cannot send it', async () => {
    timed(rig, { mine: 90_000 });
    const [ann, bo] = [await Player.join(rig.app, 'Ann'), await Player.join(rig.app, 'Bo')];
    const body = run('mine');
    const first = await ann.submit(body);
    const again = await Promise.all([ann.submit(body), ann.submit(body)]);
    expect(again.map((r) => [r.status, r.body.id])).toEqual([
      [200, first.body.id],
      [200, first.body.id],
    ]);
    expect(await bo.submit(body)).toMatchObject({ status: 409, body: { error: 'already_submitted' } });
  });

  it('racing itself is still one row', async () => {
    const ann = await Player.join(rig.app, 'Ann');
    const body = run('race');
    const replies = await Promise.all(Array.from({ length: 3 }, () => ann.submit(body)));
    expect(new Set(replies.map((r) => r.body.id)).size).toBe(1);
    expect(await rig.sql`select 1 from league.submissions`).toHaveLength(1);
  });

  it.each([
    ['the overlap check', {}],
    ['the hour’s count', { submissionsPerHour: 1 }],
    ['the device’s queue', { queuedPerDevice: 1 }],
  ])('a copy that gets in just before %s is the answer, not a refusal', async (_, limits) => {
    await Player.join(rig.app, 'Ann');
    const [device] = await rig.sql<{ id: string }[]>`select id from league.devices`;
    const body = run('interleaved');
    const registry = new BuildRegistry([build('new', 1)]);
    const accept = (sql: Db) =>
      acceptSubmission({ sql, blobs: rig.blobs, registry, limits: { ...DEFAULT_LIMITS, ...limits }, now: () => rig.clock.now }, device!.id, body);
    // Forced, not by luck: the second copy has found nothing under its digest when the first runs to the end.
    let first: Accepted | undefined;
    const second = await accept(
      beforeQuery(rig.sql, 'bool_or(', async () => {
        first = await accept(rig.sql);
      }),
    );
    expect(first).toMatchObject({ fresh: true });
    expect(second).toEqual({ id: first!.id, fresh: false });
    expect(await rig.sql`select 1 from league.submissions`).toHaveLength(1);
  });

  it('that does not re-simulate is rejected, and its record forgotten', async () => {
    timed(rig, {});
    const ann = await Player.join(rig.app, 'Ann');
    const { body } = await ann.submit(run('forged'));
    await rig.drain();
    expect((await ann.call('GET', `/v1/submissions/${body.id}`)).body).toEqual({
      id: body.id,
      status: { state: 'rejected', reason: 'mismatch' },
      verified: null,
    });
    const [row] = await rig.sql`select detail, record_blob from league.submissions`;
    expect(row).toEqual({ detail: 'finishStep: 1 ≠ 2', record_blob: null });
  });

  it('past its CPU allowance is too slow; a verifier that breaks is the service’s fault, tried three times', async () => {
    const ann = await Player.join(rig.app, 'Ann');
    rig.answer = () => new VerificationTimeout(20_000, 15_000);
    const slow = await ann.submit(run('slow'));
    await rig.drain();
    expect((await ann.call('GET', `/v1/submissions/${slow.body.id}`)).body.status).toEqual({ state: 'rejected', reason: 'too_slow' });
    let tries = 0;
    rig.answer = () => {
      tries += 1;
      return new Error('the disk is full');
    };
    const broken = await ann.submit(run('broken'));
    await rig.drain();
    expect(tries).toBe(3);
    expect((await ann.call('GET', `/v1/submissions/${broken.body.id}`)).body.status).toEqual({ state: 'failed' });
    expect((await rig.sql`select cpu_ms from league.submissions where id = ${slow.body.id}`)[0]).toEqual({ cpu_ms: 20_000 });
  });

  it('is refused before it is queued when it cannot be true', async () => {
    const ann = await Player.join(rig.app, 'Ann');
    const refusal = async (body: object) => {
      const reply = await ann.submit(body as never);
      return [reply.status, reply.body.error];
    };
    const ok = stubSubmission('ok');
    expect(await refusal({ ...ok, startedAt: ok.finishedAt - 50_000 })).toEqual([422, 'impossible_duration']);
    expect(await refusal({ ...ok, envelope: 2 })).toEqual([422, 'bad_submission']);
    expect(await refusal({ ...ok, extra: 1 })).toEqual([422, 'bad_submission']);
    expect(await refusal({ ...ok, run: { ...ok.run, claim: { ...ok.run.claim, steps: 110_000 } } })).toEqual([422, 'too_long']);
    expect(await refusal({ ...ok, run: { ...ok.run, setup: { ...ok.run.setup, river: '1a2b3c4d' } } })).toEqual([422, 'river_missing']);
    const tomorrow = { ...ok.run.setup, conditions: { ...ok.run.setup.conditions, dailyKey: '2026-12-26' } };
    expect(await refusal({ ...ok, run: { ...ok.run, setup: tomorrow } })).toEqual([422, 'not_that_day']);
    expect(await refusal({ ...ok, run: { ...ok.run, build: { ...ok.run.build, sim: 'deadbeef' } } })).toEqual([503, 'unknown_build']);
    expect(await rig.sql`select 1 from league.submissions`).toHaveLength(0);
    // Two runs of one device cannot have been played at once.
    expect(await refusal(ok)).toEqual([202, undefined]);
    expect(await refusal(stubSubmission('second'))).toEqual([422, 'overlapping_run']);
  });

  it('too large is refused unread, and one from an unknown device before its body', async () => {
    const ann = await Player.join(rig.app, 'Ann');
    const huge = stubSubmission('x'.repeat(10 * 1024 * 1024));
    expect(await ann.submit(huge)).toMatchObject({ status: 413, body: { error: 'too_large' } });
    expect(await new Player(rig.app).submit(huge)).toMatchObject({ status: 401 });
  });

  it('comes in at a device’s pace', async () => {
    await rig.close();
    rig = await rigUp([build('new', 1)], { queuedPerDevice: 2, submissionsPerHour: 3, cpuPerDeviceDayMs: 2500 });
    await admit(rig);
    timed(rig, { a1: 90_000, a2: 91_000, a3: 92_000, b1: 93_000 });
    const ann = await Player.join(rig.app, 'Ann');
    await ann.submit(run('a1'));
    await ann.submit(run('a2'));
    expect(await ann.submit(run('a3'))).toMatchObject({ status: 429, body: { error: 'too_many_waiting' } });
    await rig.drain();
    expect((await ann.submit(run('a3'))).status).toBe(202);
    await rig.drain();
    expect(await ann.submit(run('b1'))).toMatchObject({ status: 429, body: { error: 'too_many_submissions' } });
    await rig.sql`update league.submissions set received_at = received_at - interval '2 hours'`;
    expect(await ann.submit(run('b1'))).toMatchObject({ status: 429, body: { error: 'allowance_spent' } });
  });

  it('after the day’s board has closed is verified and unranked', async () => {
    timed(rig, { late: 80_000 });
    const ann = await Player.join(rig.app, 'Ann');
    rig.clock.now = Date.parse('2026-12-28T00:00:01Z');
    const { body } = await ann.submit(run('late'));
    await rig.drain();
    const { status, verified } = (await ann.call('GET', `/v1/submissions/${body.id}`)).body;
    expect(status).toEqual({ state: 'unranked', reason: 'board_closed' });
    expect(verified).toMatchObject({ timeMs: 80_000 });
  });
});

describe('rivals', () => {
  it('is the nearest time above yours with a ghost, or the slowest when you have none', async () => {
    rig.answer = (job) => {
      const { inputs } = JSON.parse((job as { record: string }).record) as { inputs: string };
      const timeMs = Number(inputs.slice(1));
      // The 82 s run had a respawn in it: ranked, no ghost.
      return answered(timeMs, daily(), timeMs === 82_000 ? { ghost: null } : {});
    };
    const [a, b, c, me] = [await Player.join(rig.app, 'A1'), await Player.join(rig.app, 'B1'), await Player.join(rig.app, 'C1'), await Player.join(rig.app, 'Me')];
    await a!.submit(run('t80000'));
    await b!.submit(run('t82000'));
    await c!.submit(run('t95000'));
    await rig.drain();
    const rival = async () => (await me!.call('GET', `/v1/boards/${BOARD}/rival`)).body.rival;
    expect(await rival()).toMatchObject({ name: 'C1', rank: 3 });
    await me!.submit(run('t90000'));
    await rig.drain();
    const next = await rival();
    expect(next).toMatchObject({ name: 'A1', rank: 1 });
    const ghost = await rig.app.inject({ url: `/v1/entries/${next.id}/ghost` });
    expect(ghost.json()).toEqual({ ghost: 80_000 });
    expect((await a!.call('GET', `/v1/boards/${BOARD}/rival`)).body.rival).toBeNull();
    // An entry without a ghost has none to fetch.
    const second = (await b!.call('GET', `/v1/boards/${BOARD}`)).body.entries[1];
    expect((await rig.app.inject({ url: `/v1/entries/${second.id}/ghost` })).statusCode).toBe(404);
  });
});

describe('player rivers', () => {
  const HASH = '1a2b3c4d';
  const river = { segments: [1] };
  const riverRun = (inputs: string, level: Record<string, unknown> = river) => {
    const s = run(inputs);
    return { ...s, river: level, run: { ...s.run, setup: { ...s.run.setup, river: HASH, mapId: 'meander' } } };
  };

  it('get a board once the server’s novice has finished them, and are published with it', async () => {
    let novice = 0;
    rig.answer = (job) => {
      if (job.kind === 'river') {
        novice += 1;
        return { kind: 'river', hash: HASH, name: 'Ann’s Drop', verified: true, error: null, steps: 5000 };
      }
      return answered(70_000, { ...daily(), kind: 'river', river: HASH } as never);
    };
    const [ann, bo] = [await Player.join(rig.app, 'Ann'), await Player.join(rig.app, 'Bo')];
    expect((await rig.app.inject({ url: `/v1/rivers/${HASH}` })).statusCode).toBe(404);
    await ann.submit(riverRun('r1'));
    await rig.drain();
    await bo.submit(riverRun('r2', { segments: ['someone else’s level under the same hash'] }));
    await rig.drain();
    expect(novice).toBe(1);
    expect((await rig.app.inject({ url: '/v1/rivers' })).json()).toEqual({
      week: '2026-W52',
      rivers: [
        {
          river: HASH,
          name: 'Ann’s Drop',
          week: '2026-W52',
          entries: 2,
          boards: [{ board: `river_${HASH}_2026-W52_runner_a0_h07`, entries: 2 }],
        },
      ],
    });
    // The first level under the hash is the river.
    expect((await rig.app.inject({ url: `/v1/rivers/${HASH}` })).json()).toEqual(river);
    expect((await ann.call('GET', `/v1/boards/river_${HASH}_2026-W52_runner_a0_h07`)).body.total).toBe(2);
    await rig.sql`update league.rivers set blocked_at = now()`;
    expect((await rig.app.inject({ url: '/v1/rivers' })).json().rivers).toEqual([]);
    expect((await rig.app.inject({ url: `/v1/rivers/${HASH}` })).statusCode).toBe(404);
  });

  it('the novice cannot finish stay unranked and unpublished', async () => {
    rig.answer = (job) =>
      job.kind === 'river'
        ? { kind: 'river', hash: HASH, name: 'x', verified: false, error: null, steps: 24_000 }
        : answered(70_000, { ...daily(), kind: 'river', river: HASH } as never);
    const ann = await Player.join(rig.app, 'Ann');
    const { body } = await ann.submit(riverRun('r1'));
    await rig.drain();
    expect((await ann.call('GET', `/v1/submissions/${body.id}`)).body.status).toEqual({ state: 'unranked', reason: 'river_not_verified' });
    expect((await rig.app.inject({ url: `/v1/rivers/${HASH}` })).statusCode).toBe(404);
  });
});

describe('forgetting', () => {
  const files = async () => {
    const rows = await rig.sql`select record_blob, ghost_blob from league.entries`;
    return rows.flatMap((r) => [r['record_blob'], r['ghost_blob']]) as string[];
  };

  it('erases a device: its entries, runs, ghosts and the river only it raced', async () => {
    rig.answer = (job) =>
      job.kind === 'river'
        ? { kind: 'river', hash: '1a2b3c4d', name: 'x', verified: true, error: null, steps: 1 }
        : answered(70_000, { ...daily(), kind: 'river', river: '1a2b3c4d' } as never);
    const ann = await Player.join(rig.app, 'Ann');
    const s = run('r1');
    await ann.submit({ ...s, river: { segments: [1] }, run: { ...s.run, setup: { ...s.run.setup, river: '1a2b3c4d' } } });
    await rig.drain();
    await rig.sql`update league.rivers set created_at = created_at - interval '2 hours'`;
    const [level] = await rig.sql`select level_blob from league.rivers`;
    const blobs = [...(await files()), level!['level_blob'] as string];
    expect(blobs).toHaveLength(3);
    expect((await ann.call('DELETE', '/v1/devices/me')).status).toBe(204);
    for (const table of ['devices', 'entries', 'submissions', 'boards', 'rivers']) {
      expect(await rig.sql`select 1 from ${rig.sql(`league.${table}`)}`, table).toHaveLength(0);
    }
    for (const blob of blobs) expect(await rig.blobs.get(blob), blob).toBeNull();
    expect((await ann.call('DELETE', '/v1/devices/me')).status).toBe(401);
  });

  it('a device erased while its run is being verified gets no entry', async () => {
    const ann = await Player.join(rig.app, 'Ann');
    await ann.submit(run('r1'));
    const row = (await rig.dispatcher.take())!;
    rig.answer = () => answered(70_000, daily());
    await eraseDevice(rig.sql, rig.blobs, row.device_id);
    await rig.dispatcher.process(row);
    expect(await rig.sql`select 1 from league.entries`).toHaveLength(0);
    expect(await rig.blobs.get(row.record_blob)).toBeNull();
    expect(await rig.blobs.get(`ghosts/${row.id}.wsghost`)).toBeNull();
  });

  it('sweeps month-old submissions and, once the board is long closed, the record behind an entry', async () => {
    timed(rig, { a1: 90_000 });
    const ann = await Player.join(rig.app, 'Ann');
    await ann.submit(run('a1'));
    await rig.drain();
    const [record, ghost] = await files();
    await rig.sql`update league.submissions set received_at = received_at - interval '31 days'`;
    expect(await forgetOld(rig.sql, rig.blobs)).toEqual({ submissions: 1, records: 0 });
    expect(await rig.blobs.get(record!)).not.toBeNull();
    // Its place still says the run was sent.
    expect(await ann.submit(run('a1'))).toMatchObject({ status: 409 });
    await rig.sql`update league.boards set opened_at = opened_at - interval '40 days'`;
    expect(await forgetOld(rig.sql, rig.blobs)).toEqual({ submissions: 0, records: 1 });
    expect(await rig.blobs.get(record!)).toBeNull();
    expect(await rig.blobs.get(ghost!)).not.toBeNull();
    expect((await ann.call('GET', `/v1/boards/${BOARD}`)).body.entries).toMatchObject([{ timeMs: 90_000, ghost: true }]);
  });

  it('a blocked device vanishes from the board and may not send', async () => {
    timed(rig, { a1: 80_000, b1: 90_000 });
    const [ann, bo] = [await Player.join(rig.app, 'Ann'), await Player.join(rig.app, 'Bo')];
    await ann.submit(run('a1'));
    await bo.submit(run('b1'));
    await rig.drain();
    await rig.sql`update league.devices set blocked_at = now() where name = 'Ann'`;
    expect((await bo.call('GET', `/v1/boards/${BOARD}`)).body).toMatchObject({ total: 1, entries: [{ rank: 1, name: 'Bo' }] });
    expect(await ann.submit(run('a2'))).toMatchObject({ status: 403, body: { error: 'device_blocked' } });
    const [entry] = await rig.sql`select e.id, e.ghost_blob from league.entries e join league.devices d on d.id = e.device_id where d.name = 'Bo'`;
    expect(await removeEntry(rig.sql, rig.blobs, entry!['id'])).toBe(true);
    expect(await rig.blobs.get(entry!['ghost_blob'])).toBeNull();
    expect((await bo.call('GET', `/v1/boards/${BOARD}`)).body.total).toBe(0);
  });
});

describe('the surface', () => {
  it('answers the page’s origin and no other', async () => {
    const preflight = (origin: string) =>
      rig.app.inject({ method: 'OPTIONS', url: '/v1/submissions', headers: { origin, 'access-control-request-method': 'POST' } });
    const ours = await preflight('https://play.example');
    expect(ours.statusCode).toBe(204);
    expect(ours.headers['access-control-allow-origin']).toBe('https://play.example');
    expect(ours.headers['access-control-allow-headers']).toContain('authorization');
    expect((await preflight('https://evil.example')).headers['access-control-allow-origin']).toBeUndefined();
    const refused = await rig.app.inject({ url: '/v1/submissions/x', headers: { origin: 'https://play.example' } });
    expect(refused.headers['access-control-allow-origin']).toBe('https://play.example');
  });

  it('says what it can verify', async () => {
    const health = await rig.app.inject({ url: '/healthz' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({
      ok: true,
      state: 'verifying',
      season: 1,
      queued: 0,
      builds: [{ key: 'new', abi: 20, wasm: '05bbf51d848b4f12', sim: '88bd46ad' }],
    });
  });

  it('has no page for what is not there, and says no more than that when it breaks', async () => {
    for (const url of ['/', '/v1/boards/nonsense', '/v1/entries/x/ghost', '/v1/rivers/zz', `/v1/boards/${BOARD}?season=9`, `/v1/boards/${BOARD}?season=x`]) {
      expect((await rig.app.inject({ url })).statusCode, url).toBe(404);
    }
    const bad = await rig.app.inject({ method: 'POST', url: '/v1/devices', headers: { 'content-type': 'application/json' }, payload: '{' });
    expect(bad.json()).toEqual({ error: 'bad_request' });
    await rig.sql`alter table league.seasons rename to gone`;
    const broken = await rig.app.inject({ url: `/v1/boards/${BOARD}` });
    expect([broken.statusCode, broken.json()]).toEqual([500, { error: 'internal' }]);
  });
});

describe('migrations', () => {
  it('apply once, and the schema is closed to other roles', async () => {
    const database = await createDatabase();
    const sql = connect({ databaseUrl: database.url, databaseSsl: { mode: 'off' } }, 2);
    expect(await migrate(sql)).toEqual(['0001_league.sql']);
    expect(await migrate(sql)).toEqual([]);
    const open = await sql`
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'league' and c.relkind = 'r' and not c.relrowsecurity`;
    expect(open).toEqual([]);
    await sql`update league.migrations set sha256 = 'x'`;
    await expect(migrate(sql)).rejects.toThrow(/changed since/);
    await sql.end();
    await database.drop();
  });
});
