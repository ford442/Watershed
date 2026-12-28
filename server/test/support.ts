/**
 * support.ts — a service to test: a database of its own on LEAGUE_TEST_DATABASE_URL's server,
 * blobs in a temp directory, and either the real verifier pool or one that answers as told.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { FileBlobStore } from '../src/blobs/blobStore.ts';
import { BuildRegistry, type VerifierBuild } from '../src/builds/registry.ts';
import { DEFAULT_LIMITS, readConfig, type LeagueConfig, type Limits } from '../src/config.ts';
import { connect, migrate, type Db } from '../src/db/database.ts';
import { buildApp } from '../src/http/app.ts';
import type { LeagueRunResult, VerifierJob, VerifierResult } from '../src/verify/protocol.ts';
import type { JobOutcome } from '../src/verify/pool.ts';
import { Dispatcher } from '../src/verify/dispatcher.ts';
import { LEAGUE_ENVELOPE_VERSION, type LeagueBoardClaim, type LeagueSubmission } from '../../src/systems/runRecord/leagueContract.ts';
import type { WsRunFile } from '../../src/systems/runRecord/wsrunFile.ts';

const quiet = { info: () => undefined, error: () => undefined };

export function databaseUrl(): string {
  const url = process.env['LEAGUE_TEST_DATABASE_URL'];
  if (!url) throw new Error('LEAGUE_TEST_DATABASE_URL is not set: the league tests need a Postgres server they may create databases on');
  return url;
}

export interface TestDatabase {
  url: string;
  drop: () => Promise<void>;
}

export async function createDatabase(): Promise<TestDatabase> {
  const server = databaseUrl();
  const name = `league_${randomBytes(6).toString('hex')}`;
  const admin = connect({ databaseUrl: server, databaseSsl: { mode: 'off' } }, 1);
  await admin.unsafe(`create database ${name}`);
  const url = new URL(server);
  url.pathname = `/${name}`;
  return {
    url: url.href,
    async drop() {
      await admin.unsafe(`drop database if exists ${name} with (force)`);
      await admin.end();
    },
  };
}

export const NOW = Date.parse('2026-12-25T12:00:00Z');
export const DAY = '2026-12-25';

export const build = (key: string, daysAgo: number, sim = '88bd46ad'): VerifierBuild => ({
  key,
  abi: 20,
  wasm: '05bbf51d848b4f12',
  sim,
  commit: 'test',
  builtAt: NOW - daysAgo * 86_400_000,
  bundle: pathToFileURL(`/nowhere/${key}/verifier.mjs`),
});

/** What the pretend verifier finds: keyed by the record's `inputs`, optionally per build key. */
export type Answer = (job: Extract<VerifierJob, { kind: 'run' | 'river' }>, build: string) => Partial<LeagueRunResult> | VerifierResult | Error;

export function answered(timeMs: number | null, board: LeagueBoardClaim | null, extra: Partial<LeagueRunResult> = {}): Partial<LeagueRunResult> {
  const finishStep = timeMs === null ? null : Math.round((timeMs * 60) / 1000);
  return {
    verdict: 'verified',
    outcome: { steps: 6000, finishStep, timeMs, splits: [], checksums: [], finalChecksum: 'a4da233b', pose: null, wipeout: false },
    board,
    ghost: board ? JSON.stringify({ ghost: timeMs }) : null,
    ...extra,
  };
}

export const daily = (over: Partial<Extract<LeagueBoardClaim, { kind: 'daily' }>> = {}): LeagueBoardClaim => ({
  kind: 'daily',
  date: DAY,
  vehicle: 'runner',
  assists: 0,
  launchHour: 7,
  ...over,
});

export interface Rig {
  sql: Db;
  blobs: FileBlobStore;
  app: FastifyInstance;
  dispatcher: Dispatcher;
  pool: { size: number; run: (bundle: URL, job: VerifierJob) => Promise<JobOutcome> };
  /** Verify everything waiting, on this thread. */
  drain: () => Promise<void>;
  clock: { now: number };
  answer: Answer;
  close: () => Promise<void>;
}

/** The service without its real verifier: `rig.answer` says what a re-simulation finds. */
export async function rigUp(builds: VerifierBuild[], limits: Partial<Limits> = {}, onto?: { url: string; blobDir: string }): Promise<Rig> {
  const database = onto ? null : await createDatabase();
  const blobDir = onto?.blobDir ?? mkdtempSync(join(tmpdir(), 'league-'));
  const sql = connect({ databaseUrl: onto?.url ?? database!.url, databaseSsl: { mode: 'off' } }, 4);
  await migrate(sql);
  const blobs = new FileBlobStore(blobDir);
  const registry = new BuildRegistry(builds);
  const clock = { now: NOW };
  const pool: Rig['pool'] = {
    size: 2,
    run: (bundle, job) => {
      if (job.kind === 'describe') return Promise.reject(new Error('not asked here'));
      const key = bundle.pathname.split('/').at(-2)!;
      const found = rig.answer(job, key);
      if (found instanceof Error) return Promise.reject(found);
      const result =
        'kind' in found
          ? found
          : ({ kind: 'run', verdict: 'mismatch', reasons: [], outcome: null, board: null, unranked: null, ghost: null, wallMs: 1, ...found } as unknown as VerifierResult);
      return Promise.resolve({ result, cpuMs: 1000, wallMs: 1000 });
    },
  };
  const dispatcher = new Dispatcher({ sql, blobs, pool, registry, now: () => clock.now, log: quiet });
  const app = buildApp({
    sql,
    blobs,
    registry,
    config: { origins: ['https://play.example'], trustProxy: ['127.0.0.1'], limits: { ...DEFAULT_LIMITS, ...limits } },
    now: () => clock.now,
    onQueued: () => undefined,
    state: () => 'verifying',
  });
  const rig: Rig = {
    sql,
    blobs,
    app,
    dispatcher,
    pool,
    clock,
    answer: () => ({}),
    async drain() {
      for (let row = await dispatcher.take(); row; row = await dispatcher.take()) await dispatcher.process(row);
    },
    async close() {
      await app.close();
      await sql.end();
      await database?.drop();
      if (!onto) rmSync(blobDir, { recursive: true, force: true });
    },
  };
  return rig;
}

/** A device: its key, and requests signed with it. */
export class Player {
  readonly key = randomBytes(32).toString('base64url');
  private readonly app: FastifyInstance;
  private readonly ip: string;
  constructor(app: FastifyInstance, ip = '203.0.113.7') {
    this.app = app;
    this.ip = ip;
  }

  static async join(app: FastifyInstance, name: string, ip?: string): Promise<Player> {
    const player = new Player(app, ip);
    const reply = await player.call('POST', '/v1/devices', { name });
    if (reply.status !== 201) throw new Error(`join: HTTP ${reply.status} ${JSON.stringify(reply.body)}`);
    return player;
  }

  // Test code reads the replies as it likes.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async call(method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object): Promise<{ status: number; body: any; headers: Record<string, unknown> }> {
    const reply = await this.app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${this.key}`, 'x-forwarded-for': this.ip },
      ...(payload !== undefined && { payload }),
    });
    return { status: reply.statusCode, body: reply.body ? reply.json() : null, headers: reply.headers };
  }

  submit(body: LeagueSubmission) {
    return this.call('POST', '/v1/submissions', body);
  }
}

/** A well-formed submission around a record nobody will really re-simulate; `inputs` names it. */
export function stubSubmission(inputs: string = randomUUID().replaceAll('-', ''), over: { run?: Partial<WsRunFile>; river?: Record<string, unknown> | null } & Partial<LeagueSubmission> = {}): LeagueSubmission {
  const steps = 6000;
  const { run, ...envelope } = over;
  return {
    envelope: LEAGUE_ENVELOPE_VERSION,
    river: null,
    startedAt: NOW - 200_000,
    finishedAt: NOW - 95_000,
    sentAt: NOW,
    ...envelope,
    run: {
      format: 'wsrun',
      version: 1,
      build: { identity: 'test', abi: 20, wasm: '05bbf51d848b4f12', sim: '88bd46ad' },
      setup: {
        mapId: 'lumber',
        mapRevision: '00000000',
        vehicle: 'runner',
        launchHour: 7,
        seed: 1,
        quality: 'medium',
        conditions: { weatherScript: [], temperature: 0, snowpackIndex: 0.3, dailyKey: DAY },
        assists: 0,
        journeyMode: 'single',
        loadoutId: 'default',
        placedCacheIds: [],
        river: null,
      },
      clock: { stepMs: 1000 / 60, commitEvery: 1 },
      respawns: [],
      inputs,
      claim: { steps, finishStep: steps, timeMs: 100_000, splits: [], checksums: [], finalChecksum: 'a4da233b', pose: null, wipeout: false },
      recordedAt: NOW,
      ...run,
    } as WsRunFile,
  };
}

/** The settings a test service starts with. */
export function testConfig(database: string, dirs: { blobs: string; builds: string }, over: Partial<LeagueConfig> = {}): LeagueConfig {
  return {
    ...readConfig({ DATABASE_URL: database, LEAGUE_ORIGINS: 'https://play.example', HOST: '127.0.0.1', PORT: '0' }),
    buildsDir: dirs.builds,
    blobs: { kind: 'file', dir: dirs.blobs },
    ...over,
  };
}
