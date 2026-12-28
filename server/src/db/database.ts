/**
 * database.ts — the connection and the migrations (#660 B).
 *
 * Migrations are the numbered files in server/migrations/, applied in order, each in its own
 * transaction, under one advisory lock so two instances starting together do not race. A file that
 * was applied and has changed since is an error: edit history by adding a file.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import type { LeagueConfig } from '../config.ts';

export type Db = Sql;

const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/', import.meta.url));
/** Any constant will do; it only has to be the league's. */
const MIGRATION_LOCK = 6_600_642;

export function connect(config: Pick<LeagueConfig, 'databaseUrl' | 'databaseSsl'>, max = 10): Db {
  const { databaseSsl: ssl } = config;
  return postgres(config.databaseUrl, {
    max,
    onnotice: () => undefined,
    ssl:
      ssl.mode === 'off'
        ? false
        : ssl.mode === 'ca'
          ? { ca: readFileSync(ssl.caFile, 'utf8'), rejectUnauthorized: true }
          : 'verify-full',
    connection: { application_name: 'watershed-league' },
  });
}

export async function migrate(sql: Db, dir: string = MIGRATIONS_DIR): Promise<string[]> {
  const files = readdirSync(dir)
    .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
    .sort();
  const applied: string[] = [];
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${MIGRATION_LOCK})`;
    await tx`create schema if not exists league`;
    await tx`create table if not exists league.migrations (
      name text primary key, sha256 text not null, applied_at timestamptz not null default now())`;
    await tx`alter table league.migrations enable row level security`;
    const done = new Map((await tx<{ name: string; sha256: string }[]>`select name, sha256 from league.migrations`).map((r) => [r.name, r.sha256]));
    for (const name of files) {
      const text = readFileSync(join(dir, name), 'utf8');
      const sha256 = createHash('sha256').update(text).digest('hex');
      const before = done.get(name);
      if (before !== undefined) {
        if (before !== sha256) throw new Error(`migration ${name} was applied and has changed since: add a new one instead`);
        continue;
      }
      await tx.unsafe(text);
      await tx`insert into league.migrations (name, sha256) values (${name}, ${sha256})`;
      applied.push(name);
    }
  });
  return applied;
}
