/**
 * service.ts — the service, assembled: builds, database, pool, queue, HTTP (#660 B).
 *
 * It listens before it verifies. A deploy that brought a new build checks it against the open
 * boards first (seasons/seasons.ts), which takes as long as those runs take to re-simulate; runs
 * sent meanwhile are queued.
 */
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { openBlobStore, type BlobStore } from './blobs/blobStore.ts';
import { BuildRegistry, installShippedBuilds } from './builds/registry.ts';
import type { LeagueConfig } from './config.ts';
import { connect, migrate, type Db } from './db/database.ts';
import { buildApp } from './http/app.ts';
import { forgetOld } from './maintenance.ts';
import { admitBuilds, type Admission } from './seasons/seasons.ts';
import { Dispatcher } from './verify/dispatcher.ts';
import { VerifierPool, type PoolOptions } from './verify/pool.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Any constant will do; it only has to be the league's. */
const ADMISSION_LOCK = 6_600_643;

export interface Service {
  app: FastifyInstance;
  sql: Db;
  blobs: BlobStore;
  registry: BuildRegistry;
  /** The builds checked and the queue running; rejects when the check could not be made. */
  ready: Promise<Admission[]>;
  close(): Promise<void>;
}

export interface ServiceOptions {
  logger?: FastifyBaseLogger | boolean;
  now?: () => number;
  pool?: PoolOptions;
}

export async function startService(config: LeagueConfig, options: ServiceOptions = {}): Promise<Service> {
  const now = options.now ?? Date.now;
  if (config.shippedBuildsDir) installShippedBuilds(config.shippedBuildsDir, config.buildsDir);
  const registry = BuildRegistry.load(config.buildsDir, config.buildGraceMs, now());
  if (registry.builds.length === 0) throw new Error(`no verifier build in ${config.buildsDir}: run \`pnpm league:build\``);

  const sql = connect(config);
  const pool = new VerifierPool({ ...(config.workers !== null && { size: config.workers }), ...options.pool });
  try {
    await migrate(sql);
  } catch (error) {
    await sql.end({ timeout: 5 });
    throw error;
  }
  const blobs = openBlobStore(config.blobs);

  let started = false;
  let closing = false;
  let dispatcher: Dispatcher | null = null;
  const app = buildApp({
    sql,
    blobs,
    registry,
    config,
    now,
    onQueued: () => dispatcher?.wake(),
    state: () => (dispatcher?.superseded ? 'superseded' : started ? 'verifying' : 'starting'),
    ...(options.logger !== undefined && { logger: options.logger }),
  });
  const { log } = app;
  dispatcher = new Dispatcher({ sql, blobs, pool, registry, now, log });
  const sweep = setInterval(() => {
    forgetOld(sql, blobs).then(
      (counts) => log.info(counts, 'swept'),
      (error: unknown) => log.error({ err: error }, 'sweep failed'),
    );
  }, DAY_MS);
  sweep.unref();

  const admit = async (): Promise<Admission[]> => {
    // One instance decides at a time; a second one starting beside it finds the builds admitted.
    const lock = await sql.reserve();
    try {
      await lock`select pg_advisory_lock(${ADMISSION_LOCK})`;
      try {
        return await admitBuilds({ sql, blobs, pool, registry, top: config.seasonCheckTop, now, log });
      } finally {
        await lock`select pg_advisory_unlock(${ADMISSION_LOCK})`;
      }
    } finally {
      lock.release();
    }
  };

  try {
    await app.listen({ host: config.host, port: config.port });
  } catch (error) {
    clearInterval(sweep);
    await sql.end({ timeout: 5 });
    throw error;
  }
  const ready = admit().then((admissions) => {
    if (!closing) dispatcher.start();
    started = true;
    return admissions;
  });
  // The caller decides what a failed check means; without one it is still not an unhandled rejection.
  ready.catch(() => undefined);

  return {
    app,
    sql,
    blobs,
    registry,
    ready,
    async close() {
      closing = true;
      clearInterval(sweep);
      await app.close();
      const stopped = dispatcher.stop();
      await pool.close();
      await stopped;
      await ready.catch(() => undefined);
      await sql.end({ timeout: 5 });
    },
  };
}
