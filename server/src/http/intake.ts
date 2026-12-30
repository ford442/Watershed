/**
 * intake.ts — a submission arrives (#660 B).
 *
 * Everything that can be refused without re-simulating is refused here, cheapest first: the shape
 * (precompiled Ajv, src/formats/run.schema.json), the clock (a run cannot have been played in less
 * time than it lasts, nor two of a device's runs at once), the device's allowance, the queue's
 * length. What is left is stored and queued; nothing here believes the claim.
 *
 * The clock checks read the client's own times, so they are a filter for the lazy, not proof: what
 * a record can prove is that its inputs produce its time (docs/reference/LEAGUE_SERVICE.md, "What
 * the league does not claim").
 */
import { createHash, randomUUID } from 'node:crypto';
import type { BlobStore } from '../blobs/blobStore.ts';
import type { BuildRegistry } from '../builds/registry.ts';
import type { Limits } from '../config.ts';
import type { Db } from '../db/database.ts';
import {
  isUtcDate,
  LEAGUE_MAX_RIVER_CHARS,
  LEAGUE_MAX_STEPS,
  type LeagueSubmission,
} from '../../../src/systems/runRecord/leagueContract.ts';
import { LeagueError } from './errors.ts';

const STEP_MS = 1000 / 60;
/** Slack for a clock that was nudged mid-run and for the steps a catch-up frame runs at once. */
const DURATION_SLACK = 0.02;
const DURATION_SLACK_MS = 2_000;
const OVERLAP_SLACK_MS = 5_000;
/** A run older than this was not waiting for a network. */
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** How early a day's river may be started: a clock a little fast, not tomorrow's river today. */
const EARLY_SLACK_MS = 5 * 60 * 1000;
const HOUR_SEC = 60 * 60;

export interface IntakeDeps {
  sql: Db;
  blobs: BlobStore;
  registry: BuildRegistry;
  limits: Limits;
  now: () => number;
}

/** When the run was played, on the service's clock: the client's times are read as ages. */
export function playedAt(body: Pick<LeagueSubmission, 'startedAt' | 'finishedAt' | 'sentAt'>, steps: number, now: number): { startedAt: number; finishedAt: number } {
  const wallMs = body.finishedAt - body.startedAt;
  const simMs = steps * STEP_MS;
  if (wallMs < simMs * (1 - DURATION_SLACK) - DURATION_SLACK_MS) throw new LeagueError(422, 'impossible_duration');
  const age = body.sentAt - body.finishedAt;
  if (age < 0) throw new LeagueError(422, 'impossible_time');
  if (age > MAX_AGE_MS) throw new LeagueError(422, 'too_old');
  return { startedAt: now - age - wallMs, finishedAt: now - age };
}

/** The run's identity: its setup and its inputs. The claim and the stamps are not part of it. */
export function runDigest({ run }: Pick<LeagueSubmission, 'run'>): Buffer {
  const { setup } = run;
  const identity = [setup.mapId, setup.vehicle, setup.launchHour, setup.seed, setup.assists, setup.river, setup.conditions.dailyKey ?? null];
  return createHash('sha256').update(JSON.stringify(identity)).update('\0').update(run.inputs).digest();
}

export interface Accepted {
  id: string;
  /** False when this very run was already here. */
  fresh: boolean;
}

export async function acceptSubmission({ sql, blobs, registry, limits, now }: IntakeDeps, deviceId: string, body: LeagueSubmission): Promise<Accepted> {
  const { run } = body;
  const { build, setup, claim } = run;
  const at = now();
  const received = new Date(at);
  if (claim.steps > LEAGUE_MAX_STEPS) throw new LeagueError(422, 'too_long');
  if ((setup.river === null) !== (body.river === null)) throw new LeagueError(422, 'river_missing');
  const levelText = body.river === null ? null : JSON.stringify(body.river);
  if (levelText !== null && levelText.length > LEAGUE_MAX_RIVER_CHARS) throw new LeagueError(413, 'river_too_large');
  const played = playedAt(body, claim.steps, at);
  const day = setup.conditions.dailyKey;
  if (day !== undefined && (!isUtcDate(day) || played.startedAt < Date.parse(`${day}T00:00:00Z`) - EARLY_SLACK_MS)) {
    throw new LeagueError(422, 'not_that_day');
  }

  const digest = runDigest(body);
  // Sent twice (the reply was lost, or the worker and the page both flushed): the same answer.
  // Copies can arrive together, and one can get in at any point after the first lookup, so it is
  // asked again before anything that copy's row could cause is refused.
  const sentAlready = async (): Promise<Accepted | null> => {
    const [row] = await sql<{ id: string; device_id: string }[]>`select id, device_id from league.submissions where digest = ${digest}`;
    if (!row) return null;
    if (row.device_id === deviceId) return { id: row.id, fresh: false };
    throw new LeagueError(409, 'already_submitted');
  };
  const before = await sentAlready();
  if (before) return before;
  // A place outlives its submission's row (maintenance.ts): the same run does not take a second one.
  const [placed] = await sql`select 1 from league.entries where digest = ${digest} limit 1`;
  if (placed) {
    const first = await sentAlready();
    if (first) return first;
    throw new LeagueError(409, 'already_submitted');
  }

  if (registry.candidates(build).length === 0) {
    const [known] = await sql`select 1 from league.builds where abi = ${build.abi} and wasm = ${build.wasm} and sim = ${build.sim} limit 1`;
    // Never seen: most likely the page was deployed a moment before the service. Ask again later.
    if (!known) throw new LeagueError(503, 'unknown_build', HOUR_SEC / 4);
  }

  const [[mine], [queue]] = await Promise.all([
    sql<{ hour: number; queued: number; cpu_ms: number; overlap: boolean }[]>`
      select count(*) filter (where received_at > ${received}::timestamptz - interval '1 hour')::int as hour,
             count(*) filter (where state in ('queued', 'running'))::int as queued,
             coalesce(sum(cpu_ms) filter (where received_at > ${received}::timestamptz - interval '1 day'), 0)::int as cpu_ms,
             coalesce(bool_or(started_at + ${OVERLAP_SLACK_MS} * interval '1 millisecond' < ${new Date(played.finishedAt)}
                          and finished_at - ${OVERLAP_SLACK_MS} * interval '1 millisecond' > ${new Date(played.startedAt)}), false) as overlap
      from league.submissions where device_id = ${deviceId}`,
    sql<{ queued: number }[]>`select count(*)::int as queued from league.submissions where state in ('queued', 'running')`,
  ]);
  const refusal = mine!.overlap
    ? new LeagueError(422, 'overlapping_run')
    : mine!.hour >= limits.submissionsPerHour
      ? new LeagueError(429, 'too_many_submissions', HOUR_SEC / 4)
      : mine!.queued >= limits.queuedPerDevice
        ? new LeagueError(429, 'too_many_waiting', 60)
        : mine!.cpu_ms >= limits.cpuPerDeviceDayMs
          ? new LeagueError(429, 'allowance_spent', HOUR_SEC)
          : queue!.queued >= limits.queuedTotal
            ? new LeagueError(503, 'busy', 5 * 60)
            : null;
  if (refusal) {
    // The counts may hold this very run, got in by another copy since the lookup.
    const first = await sentAlready();
    if (first) return first;
    throw refusal;
  }

  const id = randomUUID();
  const recordBlob = `runs/${id}.wsrun`;
  await blobs.put(recordBlob, JSON.stringify(run));
  try {
    if (setup.river !== null) await registerRiver(sql, blobs, setup.river, levelText!);
    await sql`
      insert into league.submissions (id, device_id, digest, received_at, started_at, finished_at, steps, abi, wasm, sim, quality, record_blob, river_hash)
      values (${id}, ${deviceId}, ${digest}, ${received}, ${new Date(played.startedAt)}, ${new Date(played.finishedAt)}, ${claim.steps},
              ${build.abi}, ${build.wasm}, ${build.sim}, ${setup.quality}, ${recordBlob}, ${setup.river})`;
  } catch (error) {
    await blobs.remove([recordBlob]);
    // Two copies of one request raced to the insert: the first one's row is the answer.
    if ((error as { code?: string }).code !== '23505') throw error;
    const first = await sentAlready();
    if (first) return first;
    throw new LeagueError(409, 'already_submitted');
  }
  return { id, fresh: true };
}

/** Keep the first level sent under a hash; the verifier says whether it is the river the hash names. */
async function registerRiver(sql: Db, blobs: BlobStore, hash: string, levelText: string): Promise<void> {
  const [known] = await sql`select 1 from league.rivers where hash = ${hash}`;
  if (known) return;
  const blob = `rivers/${randomUUID()}.json`;
  await blobs.put(blob, levelText);
  const rows = await sql`
    insert into league.rivers (hash, name, level_blob) values (${hash}, ${hash}, ${blob})
    on conflict (hash) do nothing returning hash`;
  if (rows.length === 0) await blobs.remove([blob]);
}
