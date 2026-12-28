/** Seasons (#660 D): a build that changes a result closes the season; nothing is ever re-ranked. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BuildRegistry } from '../src/builds/registry.ts';
import { admitBuilds, boardIsOpen } from '../src/seasons/seasons.ts';
import { answered, build, createDatabase, daily, DAY, NOW, Player, rigUp, stubSubmission, type Answer, type Rig, type TestDatabase } from './support.ts';

const BOARD = `daily_${DAY}_runner_a0_h07`;
const quiet = { info: () => undefined };
const inputsOf = (job: Parameters<Answer>[0]) => (JSON.parse((job as { record: string }).record) as { inputs: string }).inputs;

let database: TestDatabase;
let blobDir: string;
let rig: Rig;
beforeEach(async () => {
  database = await createDatabase();
  blobDir = mkdtempSync(join(tmpdir(), 'league-'));
});
afterEach(async () => {
  await rig.close();
  await database.drop();
  rmSync(blobDir, { recursive: true, force: true });
});

/** (Re)start the service on the same data with these builds, newest first, and admit them. */
async function deploy(builds: ReturnType<typeof build>[], answer: Answer, top = 5) {
  await rig?.close();
  rig = await rigUp(builds, {}, { url: database.url, blobDir });
  rig.answer = answer;
  return admitBuilds({ sql: rig.sql, blobs: rig.blobs, pool: rig.pool, registry: new BuildRegistry(builds), top, now: () => rig.clock.now, log: quiet });
}

/** `t85000` finishes in 85 s. */
const asNamed: Answer = (job) => answered(Number(inputsOf(job).slice(1)), daily());
const entries = async (season?: number) =>
  (await rig.app.inject({ url: `/v1/boards/${BOARD}${season ? `?season=${season}` : ''}` })).json();

async function place(inputs: string, name: string): Promise<{ status: unknown; player: Player; id: string }> {
  const player = await Player.join(rig.app, name);
  const { body } = await player.submit(stubSubmission(inputs));
  await rig.drain();
  const reply = await player.call('GET', `/v1/submissions/${body.id}`);
  return { status: reply.body.status, player, id: body.id };
}

const OLD = build('old', 3);
const NEW = build('new', 1);

describe('a new build', () => {
  it('that agrees with the boards joins their season', async () => {
    await deploy([OLD], asNamed);
    await place('t85000', 'Ann');
    await place('t90000', 'Bo');
    const judged: Array<[string, boolean | undefined]> = [];
    const [admission] = await deploy([NEW, OLD], (job, key) => {
      judged.push([key, (job as { acrossBuilds?: boolean }).acrossBuilds]);
      return asNamed(job, key);
    });
    expect(admission).toEqual({ build: 'new', season: 1, opened: false, checked: 2, difference: null });
    expect(judged).toEqual([
      ['new', true],
      ['new', true],
    ]);
    expect(await place('t80000', 'Cy')).toMatchObject({ status: { state: 'ranked', season: 1, rank: 1 } });
  });

  it.each([
    ['another time', () => answered(84_000, daily())],
    ['no finish', () => ({ ...answered(null, null), unranked: 'no_finish' as const })],
    ['a mismatch', () => ({ verdict: 'mismatch' as const, reasons: ['pose'] })],
    ['another board', () => answered(85_000, daily({ launchHour: 9 }))],
  ])('that changes a result (%s) closes the season and freezes its boards as they stand', async (_what, changed) => {
    await deploy([OLD], asNamed);
    await place('t85000', 'Ann');
    await place('t90000', 'Bo');
    const before = await entries();
    const [admission] = await deploy([NEW, OLD], (job, key) => (key === 'new' && inputsOf(job) === 't85000' ? changed() : asNamed(job, key)));
    expect(admission).toMatchObject({ build: 'new', season: 2, opened: true });
    expect(admission!.difference).toContain(BOARD);

    expect(await entries()).toMatchObject({ season: 2, state: 'open', total: 0, entries: [] });
    expect(await entries(1)).toEqual({ ...before, state: 'frozen' });
    // Not by the service's own hand either.
    await expect(rig.sql`update league.entries set time_ms = 1`).rejects.toThrow(/frozen/);
    await expect(
      rig.sql`insert into league.entries (board_id, device_id, time_ms, splits, digest, build_key, quality)
              select board_id, gen_random_uuid(), 1, '[]', digest, build_key, quality from league.entries limit 1`,
    ).rejects.toThrow(/frozen/);
    expect(await rig.sql`select reason from league.seasons order by id`).toEqual([{ reason: 'first' }, { reason: admission!.difference }]);
  });

  it('is only held to boards still open, and to their best', async () => {
    await deploy([OLD], asNamed);
    await place('t85000', 'Ann');
    await place('t90000', 'Bo');
    const differs: Answer = (job, key) => (key === 'new' && inputsOf(job) === 't90000' ? answered(1, daily()) : asNamed(job, key));
    expect((await deploy([NEW, OLD], differs, 1))[0]).toMatchObject({ opened: false, checked: 1 });
    expect(boardIsOpen('daily', DAY, Date.parse('2026-12-27T23:59:59Z'))).toBe(true);
    expect(boardIsOpen('daily', DAY, Date.parse('2026-12-28T00:00:00Z'))).toBe(false);
    expect(boardIsOpen('river', '2026-W52', NOW)).toBe(true);
    expect(boardIsOpen('river', '2026-W51', NOW)).toBe(false);
  });

  it('whose check could not be made is not admitted', async () => {
    await deploy([OLD], asNamed);
    await place('t85000', 'Ann');
    await expect(deploy([NEW, OLD], () => new Error('no memory'))).rejects.toThrow('no memory');
    expect(await rig.sql`select key from league.builds`).toEqual([{ key: 'old' }]);
    expect(await rig.sql`select id from league.seasons where closed_at is null`).toEqual([{ id: 1 }]);
  });
});

describe('a run made on the build before', () => {
  it('ranks when the newest build agrees with it', async () => {
    await deploy([NEW, OLD], asNamed);
    expect(await place('t85000', 'Ann')).toMatchObject({ status: { state: 'ranked', season: 1 } });
  });

  it('is told its season closed when the newest does not', async () => {
    await deploy([OLD], asNamed);
    await place('t85000', 'Ann');
    const gameChanged: Answer = (job, key) => (key === 'new' ? { verdict: 'mismatch', reasons: ['pose'] } : asNamed(job, key));
    await deploy([NEW, OLD], gameChanged);
    expect(await place('t80000', 'Bo')).toMatchObject({ status: { state: 'rejected', reason: 'season_closed' } });
    // The seasons were already apart: this run turns nothing.
    expect(await rig.sql`select id from league.seasons`).toHaveLength(2);
    expect((await entries(1)).entries).toHaveLength(1);
  });

  it('turns the season when it is the first to show the two builds differ', async () => {
    const lateDifference: Answer = (job, key) => (key === 'new' && inputsOf(job) === 't80000' ? { verdict: 'mismatch', reasons: ['pose'] } : asNamed(job, key));
    await deploy([OLD], lateDifference);
    await place('t85000', 'Ann');
    expect((await deploy([NEW, OLD], lateDifference))[0]).toMatchObject({ opened: false });
    expect(await place('t80000', 'Bo')).toMatchObject({ status: { state: 'rejected', reason: 'season_closed' } });
    expect(await entries()).toMatchObject({ season: 2, total: 0 });
    expect(await entries(1)).toMatchObject({ state: 'frozen', total: 1 });
    expect(await place('t90000', 'Cy')).toMatchObject({ status: { state: 'ranked', season: 2 } });
  });

  it('that no build reaches is a mismatch, and turns nothing', async () => {
    await deploy([NEW, OLD], () => ({ verdict: 'mismatch', reasons: ['pose'] }));
    expect(await place('t80000', 'Bo')).toMatchObject({ status: { state: 'rejected', reason: 'mismatch' } });
    expect(await rig.sql`select id from league.seasons`).toHaveLength(1);
  });

  it('past its grace is told so', async () => {
    await deploy([OLD], asNamed);
    const other = build('new', 1, 'cccccccc');
    await deploy([other], (job, key) => (key === 'new' ? { verdict: 'refused', reasons: ['map revision'] } : asNamed(job, key)));
    expect(await place('t80000', 'Bo')).toMatchObject({ status: { state: 'rejected', reason: 'season_closed' } });
  });
});

describe('two instances', () => {
  it('one left behind by a new season stops, and gives its run back', async () => {
    await deploy([OLD], asNamed);
    const left = rig;
    const ann = await Player.join(left.app, 'Ann');
    await ann.submit(stubSubmission('t85000'));
    // Another instance turned the season meanwhile.
    await left.sql.begin(async (tx) => {
      await tx`update league.seasons set closed_at = now()`;
      await tx`insert into league.seasons (reason) values ('elsewhere')`;
    });
    const row = (await left.dispatcher.take())!;
    await left.dispatcher.process(row);
    expect(left.dispatcher.superseded).toBe(true);
    expect(await left.sql`select state, attempts from league.submissions`).toEqual([{ state: 'queued', attempts: 0 }]);
  });

  it('a rollback brings the old build back through the same check', async () => {
    await deploy([OLD], asNamed);
    await place('t85000', 'Ann');
    const newer: Answer = (job, key) => (key === 'new' ? { verdict: 'mismatch', reasons: ['pose'] } : asNamed(job, key));
    await deploy([NEW, OLD], newer);
    const [back] = await deploy([OLD], newer);
    expect(back).toMatchObject({ build: 'old', season: 2, opened: false, checked: 0 });
    expect(await place('t84000', 'Bo')).toMatchObject({ status: { state: 'ranked', season: 2 } });
  });
});
