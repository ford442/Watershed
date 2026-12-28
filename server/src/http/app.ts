/**
 * app.ts — the league's HTTP surface (#660 B). docs/reference/LEAGUE_SERVICE.md lists the routes.
 *
 * A device is a random key the page made. It arrives in `Authorization` and nowhere else, is
 * looked up by its SHA-256, and is neither stored nor logged; so is the caller's address, which
 * only the in-memory limiter sees. Reading a board needs no key. Bodies are read after the caller
 * is known, so a stranger cannot make the service parse ten megabytes.
 */
import { createHash } from 'node:crypto';
import Fastify, { type FastifyBaseLogger, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import validateRun from '../../../src/formats/run.validate.ts';
import {
  isoWeekKey,
  LEAGUE_BOARD_LIMIT,
  LEAGUE_MAX_BODY_BYTES,
  leagueName,
  parseLeagueBoardKey,
  type LeagueBoardReply,
  type LeagueErrorReply,
  type LeagueHealthReply,
  type LeagueRivalReply,
  type LeagueRiversReply,
  type LeagueSubmission,
  type LeagueSubmissionReply,
} from '../../../src/systems/runRecord/leagueContract.ts';
import type { BlobStore } from '../blobs/blobStore.ts';
import type { BuildRegistry } from '../builds/registry.ts';
import type { LeagueConfig } from '../config.ts';
import type { Db } from '../db/database.ts';
import { eraseDevice } from '../maintenance.ts';
import { boardPage, rivalFor, riversOfWeek, submissionReply } from './boards.ts';
import { LeagueError } from './errors.ts';
import { acceptSubmission } from './intake.ts';
import { WindowLimiter } from './limits.ts';

export interface AppDeps {
  sql: Db;
  blobs: BlobStore;
  registry: BuildRegistry;
  config: Pick<LeagueConfig, 'origins' | 'limits' | 'trustProxy'>;
  now: () => number;
  /** A submission was queued. */
  onQueued: () => void;
  state: () => LeagueHealthReply['state'];
  logger?: FastifyBaseLogger | boolean;
}

interface Device {
  id: string;
  name: string;
}

const MINUTE_MS = 60_000;
/** 32 random bytes, base64url: what the page's device key is. */
const KEY_RE = /^Bearer ([A-Za-z0-9_-]{43})$/;
const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SMALL_BODY = 1024;

const hashKey = (key: string): Buffer => createHash('sha256').update(key).digest();

export const LOGGER_OPTIONS = {
  level: 'info',
  redact: ['req.headers.authorization'],
  // The default serializer logs the caller's address.
  serializers: { req: (req: { method: string; url: string }) => ({ method: req.method, url: req.url }) },
};

export function buildApp(deps: AppDeps): FastifyInstance {
  const { sql, blobs, registry, config, now } = deps;
  const { logger } = deps;
  const app: FastifyInstance = Fastify({
    ...(typeof logger === 'object' ? { loggerInstance: logger } : { logger: logger ? LOGGER_OPTIONS : false }),
    bodyLimit: SMALL_BODY,
    trustProxy: config.trustProxy.length > 0 ? config.trustProxy : false,
    // Long enough for the largest record on a phone's uplink; a request that trickles longer is cut.
    requestTimeout: 2 * MINUTE_MS,
  });
  const requests = new WindowLimiter(config.limits.requestsPerMinute, MINUTE_MS, now);
  const newDevices = new WindowLimiter(config.limits.devicesPerHour, 60 * MINUTE_MS, now);

  const limit = (limiter: WindowLimiter, request: FastifyRequest): void => {
    const wait = limiter.hit(request.ip);
    if (wait > 0) throw new LeagueError(429, 'too_many_requests', wait);
  };

  app.addHook('onRequest', async (request, reply) => {
    const { origin } = request.headers;
    reply.header('vary', 'Origin');
    reply.header('x-content-type-options', 'nosniff');
    if (origin !== undefined && config.origins.includes(origin)) {
      reply.header('access-control-allow-origin', origin);
      reply.header('access-control-expose-headers', 'Retry-After');
      if (request.method === 'OPTIONS') {
        reply.header('access-control-allow-methods', 'GET, POST, DELETE');
        reply.header('access-control-allow-headers', 'authorization, content-type');
        reply.header('access-control-max-age', '86400');
      }
    }
    if (request.method === 'OPTIONS') return reply.code(204).send();
    limit(requests, request);
    return undefined;
  });
  // A preflight has no route of its own; the hook above has answered it before this runs.
  app.options('/*', async (_request, reply) => reply.code(204).send());

  app.setErrorHandler((error: Error & { statusCode?: number; code?: string }, request, reply) => {
    const send = (status: number, body: LeagueErrorReply) => {
      if (body.retryAfterSec !== undefined) reply.header('retry-after', String(body.retryAfterSec));
      return reply.code(status).header('cache-control', 'no-store').send(body);
    };
    if (error instanceof LeagueError) {
      return send(error.statusCode, { error: error.code, ...(error.retryAfterSec !== undefined && { retryAfterSec: error.retryAfterSec }) });
    }
    if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') return send(413, { error: 'too_large' });
    if (error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500) return send(error.statusCode, { error: 'bad_request' });
    request.log.error({ err: error }, 'request failed');
    return send(500, { error: 'internal' });
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: 'not_found' } satisfies LeagueErrorReply));

  // --- devices -------------------------------------------------------------------------------

  const keyOf = (request: FastifyRequest): string | null => KEY_RE.exec(request.headers.authorization ?? '')?.[1] ?? null;

  const deviceOf = async (request: FastifyRequest): Promise<Device | null> => {
    const key = keyOf(request);
    if (key === null) return null;
    const [row] = await sql<Array<Device & { blocked_at: Date | null }>>`
      select id, name, blocked_at from league.devices where key_hash = ${hashKey(key)}`;
    if (row?.blocked_at) throw new LeagueError(403, 'device_blocked');
    return row ? { id: row.id, name: row.name } : null;
  };

  /** Known before the body is read (`onRequest`). */
  const callers = new WeakMap<FastifyRequest, Device>();
  const needDevice = async (request: FastifyRequest): Promise<void> => {
    const device = await deviceOf(request);
    if (!device) throw new LeagueError(401, 'unknown_device');
    callers.set(request, device);
  };

  // Joining, and changing the name: the same call.
  app.post('/v1/devices', async (request, reply) => {
    const key = keyOf(request);
    if (key === null) throw new LeagueError(401, 'unknown_device');
    const raw = (request.body as { name?: unknown } | null | undefined)?.name;
    const name = typeof raw === 'string' ? leagueName(raw) : null;
    if (name === null) throw new LeagueError(422, 'bad_name');
    if (await deviceOf(request)) {
      await sql`update league.devices set name = ${name} where key_hash = ${hashKey(key)}`;
      return { name };
    }
    limit(newDevices, request);
    await sql`
      insert into league.devices (key_hash, name) values (${hashKey(key)}, ${name})
      on conflict (key_hash) do update set name = excluded.name`;
    return reply.code(201).send({ name });
  });

  // Leaving: the device, its entries, its runs and ghosts.
  app.delete('/v1/devices/me', { onRequest: needDevice }, async (request, reply) => {
    await eraseDevice(sql, blobs, callers.get(request)!.id);
    return reply.code(204).send();
  });

  // --- submissions ---------------------------------------------------------------------------

  app.post<{ Body: LeagueSubmission }>(
    '/v1/submissions',
    {
      onRequest: needDevice,
      bodyLimit: LEAGUE_MAX_BODY_BYTES,
      schema: { body: { $id: 'run.schema.json', type: 'object' } },
      // The one validator stack: the function scripts/compile-validators.mjs made from run.schema.json.
      validatorCompiler: () => (data: unknown) => (validateRun(data) ? { value: data } : { error: new LeagueError(422, 'bad_submission') }),
    },
    async (request, reply): Promise<LeagueSubmissionReply> => {
      const device = callers.get(request)!;
      const { id, fresh } = await acceptSubmission({ sql, blobs, registry, limits: config.limits, now }, device.id, request.body);
      if (fresh) deps.onQueued();
      reply.code(fresh ? 202 : 200);
      return (await submissionReply(sql, id, device.id))!;
    },
  );

  app.get<{ Params: { id: string } }>('/v1/submissions/:id', { onRequest: needDevice }, async (request, reply) => {
    const { id } = request.params;
    const found = UUID_RE.test(id) ? await submissionReply(sql, id, callers.get(request)!.id) : null;
    if (!found) throw new LeagueError(404, 'not_found');
    reply.header('cache-control', 'no-store');
    return found;
  });

  // --- boards --------------------------------------------------------------------------------

  /** The caller, when the read came with a key; a key the service does not know reads as a stranger. */
  const reader = async (request: FastifyRequest, reply: FastifyReply): Promise<string | null> => {
    const device = await deviceOf(request);
    reply.header('vary', 'Origin, Authorization');
    reply.header('cache-control', device ? 'no-store' : 'public, max-age=15');
    return device?.id ?? null;
  };

  const boardKey = (raw: string): string => {
    if (!parseLeagueBoardKey(raw)) throw new LeagueError(404, 'not_a_board');
    return raw;
  };

  app.get<{ Params: { key: string }; Querystring: { season?: string } }>('/v1/boards/:key', async (request, reply): Promise<LeagueBoardReply> => {
    const { season } = request.query;
    if (season !== undefined && !/^\d{1,6}$/.test(season)) throw new LeagueError(404, 'no_season');
    const page = await boardPage(sql, {
      key: boardKey(request.params.key),
      season: season === undefined ? null : Number(season),
      device: await reader(request, reply),
      limit: LEAGUE_BOARD_LIMIT,
    });
    if (!page) throw new LeagueError(404, 'no_season');
    return page;
  });

  app.get<{ Params: { key: string } }>('/v1/boards/:key/rival', async (request, reply): Promise<LeagueRivalReply> => {
    return { rival: await rivalFor(sql, boardKey(request.params.key), await reader(request, reply)) };
  });

  app.get<{ Params: { id: string } }>('/v1/entries/:id/ghost', async (request, reply) => {
    const { id } = request.params;
    const [entry] = UUID_RE.test(id)
      ? await sql<{ ghost_blob: string | null }[]>`
          select e.ghost_blob from league.entries e join league.devices d on d.id = e.device_id
          where e.id = ${id} and d.blocked_at is null`
      : [];
    const ghost = entry?.ghost_blob ? await blobs.get(entry.ghost_blob) : null;
    if (ghost === null) throw new LeagueError(404, 'not_found');
    // The entry's owner may still better it.
    return reply.header('cache-control', 'public, max-age=60').type('application/json').send(ghost);
  });

  app.get('/v1/rivers', async (_request, reply): Promise<LeagueRiversReply> => {
    reply.header('cache-control', 'public, max-age=60');
    const week = isoWeekKey(now());
    return { week, rivers: await riversOfWeek(sql, week, LEAGUE_BOARD_LIMIT) };
  });

  app.get<{ Params: { hash: string } }>('/v1/rivers/:hash', async (request, reply) => {
    const { hash } = request.params;
    const [river] = /^[0-9a-f]{8}$/.test(hash)
      ? await sql<{ level_blob: string }[]>`select level_blob from league.rivers where hash = ${hash} and verified and blocked_at is null`
      : [];
    const level = river ? await blobs.get(river.level_blob) : null;
    if (level === null) throw new LeagueError(404, 'not_found');
    return reply.header('cache-control', 'public, max-age=3600').type('application/json').send(level);
  });

  app.get('/healthz', async (_request, reply): Promise<LeagueHealthReply> => {
    const [row] = await sql<{ season: number | null; queued: number }[]>`
      select (select id from league.seasons where closed_at is null) as season,
             (select count(*)::int from league.submissions where state in ('queued', 'running')) as queued`;
    const state = deps.state();
    const ok = registry.builds.length > 0 && state !== 'superseded';
    reply.code(ok ? 200 : 503).header('cache-control', 'no-store');
    return { ok, state, season: row!.season, queued: row!.queued, builds: registry.builds.map(({ key, abi, wasm, sim }) => ({ key, abi, wasm, sim })) };
  });

  return app;
}
