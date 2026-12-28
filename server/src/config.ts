/**
 * config.ts — the service's settings, from the environment (docs/reference/LEAGUE_SERVICE.md).
 */
import { join, resolve } from 'node:path';

const HOUR_MS = 60 * 60 * 1000;

export interface Limits {
  /** Requests a minute from one address. */
  requestsPerMinute: number;
  /** New devices an hour from one address. */
  devicesPerHour: number;
  /** Submissions an hour from one device. */
  submissionsPerHour: number;
  /** One device's submissions waiting at once. */
  queuedPerDevice: number;
  /** Everyone's submissions waiting at once; past it the service asks to be tried later. */
  queuedTotal: number;
  /** Verification CPU a day one device may use, ms. */
  cpuPerDeviceDayMs: number;
}

export interface LeagueConfig {
  databaseUrl: string;
  /** `verify-full`, `off`, or a CA certificate to verify the server with. */
  databaseSsl: { mode: 'off' } | { mode: 'verify-full' } | { mode: 'ca'; caFile: string };
  host: string;
  port: number;
  /** Origins a page may call the service from. */
  origins: string[];
  /** Addresses (or CIDRs, `loopback`, `uniquelocal`) of the proxy in front: whose `X-Forwarded-For` is believed. */
  trustProxy: string[];
  buildsDir: string;
  /** Bundles shipped with this deploy, copied into `buildsDir` at start. */
  shippedBuildsDir: string | null;
  /** How long a build stays loadable after a newer one arrives. */
  buildGraceMs: number;
  /** Entries of each open board re-verified before a new build may write to the season. */
  seasonCheckTop: number;
  workers: number | null;
  blobs: { kind: 'file'; dir: string } | { kind: 'supabase'; url: string; key: string; bucket: string };
  limits: Limits;
}

export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({
  requestsPerMinute: 120,
  devicesPerHour: 10,
  submissionsPerHour: 20,
  queuedPerDevice: 3,
  queuedTotal: 500,
  cpuPerDeviceDayMs: HOUR_MS / 2,
});

type Env = Readonly<Record<string, string | undefined>>;

function need(env: Env, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set (docs/reference/LEAGUE_SERVICE.md lists the settings)`);
  return value;
}

function count(env: Env, name: string, fallback: number, min = 0): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) throw new Error(`${name} must be a whole number of at least ${min}, not '${raw}'`);
  return value;
}

const list = (raw: string | undefined): string[] =>
  (raw ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

/** An origin exactly as a browser sends it; a path, a wildcard or a typo is an error at start, not a silent CORS failure. */
function origin(raw: string): string {
  const url = URL.canParse(raw) ? new URL(raw) : null;
  if (!url || url.origin !== raw) throw new Error(`LEAGUE_ORIGINS: '${raw}' is not an origin (like https://example.com)`);
  return raw;
}

function databaseSsl(env: Env, databaseUrl: string): LeagueConfig['databaseSsl'] {
  const caFile = env['LEAGUE_DB_CA'];
  if (caFile) return { mode: 'ca', caFile: resolve(caFile) };
  const raw = env['LEAGUE_DB_SSL'];
  if (raw === 'off' || raw === 'verify-full') return { mode: raw };
  if (raw) throw new Error(`LEAGUE_DB_SSL is 'verify-full' or 'off', not '${raw}'`);
  // Off by itself only to this machine; anywhere else the certificate is checked.
  const { hostname } = new URL(databaseUrl);
  return { mode: ['localhost', '127.0.0.1', '[::1]', ''].includes(hostname) ? 'off' : 'verify-full' };
}

function blobs(env: Env, dataDir: string): LeagueConfig['blobs'] {
  const kind = env['LEAGUE_BLOBS'] ?? 'file';
  if (kind === 'file') return { kind, dir: join(dataDir, 'blobs') };
  if (kind === 'supabase') {
    return {
      kind,
      url: need(env, 'SUPABASE_URL').replace(/\/+$/, ''),
      key: need(env, 'SUPABASE_SECRET_KEY'),
      bucket: env['LEAGUE_BUCKET'] ?? 'league',
    };
  }
  throw new Error(`LEAGUE_BLOBS is 'file' or 'supabase', not '${kind}'`);
}

export function readConfig(env: Env = process.env): LeagueConfig {
  const databaseUrl = need(env, 'DATABASE_URL');
  const dataDir = resolve(env['LEAGUE_DATA_DIR'] ?? 'data');
  return {
    databaseUrl,
    databaseSsl: databaseSsl(env, databaseUrl),
    host: env['HOST'] ?? '0.0.0.0',
    port: count(env, 'PORT', 8787),
    origins: list(env['LEAGUE_ORIGINS']).map(origin),
    trustProxy: list(env['LEAGUE_TRUST_PROXY']),
    buildsDir: resolve(env['LEAGUE_BUILDS_DIR'] ?? join(dataDir, 'builds')),
    shippedBuildsDir: env['LEAGUE_SHIPPED_BUILDS'] ? resolve(env['LEAGUE_SHIPPED_BUILDS']) : null,
    buildGraceMs: count(env, 'LEAGUE_GRACE_DAYS', 14, 1) * 24 * HOUR_MS,
    seasonCheckTop: count(env, 'LEAGUE_SEASON_CHECK_TOP', 5, 1),
    workers: env['LEAGUE_WORKERS'] ? count(env, 'LEAGUE_WORKERS', 1, 1) : null,
    blobs: blobs(env, dataDir),
    limits: {
      requestsPerMinute: count(env, 'LEAGUE_LIMIT_REQUESTS_MINUTE', DEFAULT_LIMITS.requestsPerMinute, 1),
      devicesPerHour: count(env, 'LEAGUE_LIMIT_DEVICES_HOUR', DEFAULT_LIMITS.devicesPerHour, 1),
      submissionsPerHour: count(env, 'LEAGUE_LIMIT_SUBMISSIONS_HOUR', DEFAULT_LIMITS.submissionsPerHour, 1),
      queuedPerDevice: count(env, 'LEAGUE_LIMIT_QUEUED_DEVICE', DEFAULT_LIMITS.queuedPerDevice, 1),
      queuedTotal: count(env, 'LEAGUE_LIMIT_QUEUED_TOTAL', DEFAULT_LIMITS.queuedTotal, 1),
      cpuPerDeviceDayMs: count(env, 'LEAGUE_LIMIT_CPU_DAY_SEC', DEFAULT_LIMITS.cpuPerDeviceDayMs / 1000, 1) * 1000,
    },
  };
}
